import type { Octokit } from 'octokit';
import type { SupabaseClient } from '@supabase/supabase-js';
import { hasFeatureAccess } from '../billing';
import { httpStatus } from '../errors';
import { needsManualFix } from '../fix/patch';
import { describePullRequest, type PullRequestState } from '../fix/findings';
import { FINDING_TYPES, type FindingType } from '../finding-types';
import { guideFor } from './rule-guide';
import { describeCoverage } from '../scanner/coverage';
import { RULES_VERSION } from '../scanner/scanConfig';
import type { FindingState } from './match';
import { loadPullRequests, type FixPullRequest } from './pull-requests';
import { loadBaseline, loadReview, type Review, type StoredFinding } from './store';

export type WorkspaceFinding = {
    trackId: string; findingId: string; type: FindingType; rule: string; title: string;
    file: string; line: number; severity: StoredFinding['severity'];
    explanation: string; trigger: string | null; consequence: string; nextStep: string; verify: string;
    needsContext: boolean; kind: 'problem' | 'maintainability';
    state: FindingState; unclear: boolean; priority: boolean; feedback: 'useful' | 'not_an_issue' | null;
    /** Why there is no automatic fix, or null when one can be prepared. */
    manualFix: string | null;
    pullRequest: PullRequestState | null;
};
/** A problem from an earlier scan that this scan does not list. */
export type EarlierFinding = Pick<WorkspaceFinding, 'trackId' | 'type' | 'rule' | 'title' | 'file' | 'line' | 'pullRequest'> & { status: 'not_detected' | 'not_checked' };
export type Workspace = {
    repo: { fullName: string; branch: string; isPrivate: boolean };
    scan: null | {
        id: string; commitSha: string | null; scannedAt: string; coverage: string | null; partial: boolean; source: string;
        previous: null | { commitSha: string | null; scannedAt: string; sameCode: boolean; changedFiles: string[]; removedFiles: string[]; sameRules: boolean };
        /** False when the scan is older than this view and has to be repeated once. */
        current: boolean;
    };
    running: null | { id: string };
    lastFailure: null | { message: string; at: string };
    findings: WorkspaceFinding[];
    earlier: EarlierFinding[];
    /** Findings the plan does not show. Only their number leaves the server, and an ID to come back to. */
    locked: null | { bugs: number; security: number; first: string | null };
    canFix: boolean;
    openPullRequests: number;
};

const typeOf = (category: StoredFinding['category']): FindingType => (category === 'security' ? 'security' : category === 'reliability' ? 'bug' : 'code-smell');
const canSee = (plan: string, type: FindingType) => !FINDING_TYPES[type].paid || hasFeatureAccess(plan, type === 'bug' ? 'bug_detection' : 'security_scan');
const RANK = { critical: 0, high: 1, medium: 2, low: 3 };
/** At most this many are put first. Fewer when there are fewer that deserve it. */
const PRIORITIES = 3;

/** What breaks for users comes first, then what needs a look, then what only makes work harder. */
function order(a: WorkspaceFinding, b: WorkspaceFinding): number {
    const group = (finding: WorkspaceFinding) => (finding.feedback === 'not_an_issue' ? 3 : finding.kind === 'maintainability' ? 2 : finding.needsContext ? 1 : 0);
    return group(a) - group(b) || RANK[a.severity] - RANK[b.severity] || Number(b.state === 'new') - Number(a.state === 'new') || a.file.localeCompare(b.file) || a.line - b.line;
}

export function describeFindings(findings: StoredFinding[], feedback: Map<string, WorkspaceFinding['feedback']>, pulls: FixPullRequest[]): WorkspaceFinding[] {
    const list = findings.filter((finding) => finding.trackId).map((finding): WorkspaceFinding => {
        const type = typeOf(finding.category);
        const guide = guideFor(finding.id);
        return {
            trackId: finding.trackId!, findingId: finding.findingId, type, rule: finding.id, title: guide.title, file: finding.fileName, line: finding.line, severity: finding.severity,
            explanation: finding.explanation, trigger: finding.trigger ?? null, consequence: guide.consequence, nextStep: finding.suggestedFix ?? '', verify: guide.verify,
            needsContext: Boolean(finding.needsContext), kind: type === 'code-smell' ? 'maintainability' : 'problem',
            state: finding.state ?? 'baseline', unclear: Boolean(finding.unclear), priority: false, feedback: feedback.get(finding.trackId!) ?? null,
            manualFix: needsManualFix(finding.id) ? 'This needs a decision about more than one small change, so please change it by hand.' : !finding.fileSha ? 'This scan did not save the exact file. Run a new scan first.' : null,
            pullRequest: describePullRequest(pulls.findLast((pull) => pull.tracked_finding_id === finding.trackId)),
        };
    }).sort(order);
    let left = PRIORITIES;
    for (const finding of list) finding.priority = finding.kind === 'problem' && !finding.needsContext && finding.feedback !== 'not_an_issue' && RANK[finding.severity] <= 2 && left-- > 0;
    return list;
}

/** Which files differ between two scans. Uses Git's own IDs of the content. */
export function changedFiles(now: Review, before: Review) {
    const changed = Object.keys(now.files).filter((file) => now.files[file].sha !== before.files[file]?.sha && (file in before.files || !before.paths?.includes(file)));
    const removed = now.paths ? Object.keys(before.files).filter((file) => !now.paths!.includes(file)) : [];
    return { changed, removed };
}

export async function findRepository(supabase: SupabaseClient, owner: string, repo: string) {
    const { data, error } = await supabase.from('repositories').select('id, github_repo_id, full_name, default_branch, is_private')
        .eq('owner_username', owner).eq('name', repo).order('updated_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw new Error(error.message);
    return data as { id: string; github_repo_id: string; full_name: string; default_branch: string | null; is_private: boolean } | null;
}

export async function loadWorkspace(supabase: SupabaseClient, { userId, plan, owner, repo, branch }: { userId: string; plan: string; owner: string; repo: string; branch?: string }): Promise<Workspace | null> {
    const repository = await findRepository(supabase, owner, repo);
    if (!repository) return null;
    const at = branch ?? repository.default_branch ?? 'main';
    const [review, pulls, { data: tracked, error }, { data: latest, error: latestError }] = await Promise.all([
        loadBaseline(supabase, userId, repository.id, at),
        loadPullRequests(supabase, userId, [repository.id]),
        supabase.from('tracked_findings').select('id, type, rule, file_path, line, status, feedback, updated_at')
            .eq('user_id', userId).eq('repo_id', repository.id).eq('branch', at).order('updated_at', { ascending: false }).limit(5000),
        supabase.from('repo_scans').select('id, status, branch, error_message, created_at')
            .eq('requested_by_user_id', userId).eq('repo_id', repository.id).order('created_at', { ascending: false }).limit(20),
    ]);
    if (error || latestError) throw new Error((error ?? latestError)!.message);

    const mine = latest.filter((scan) => (scan.branch ?? repository.default_branch ?? 'main') === at);
    const running = mine.find(({ status }) => ['pending', 'processing'].includes(status));
    const failure = mine[0]?.status === 'failed' ? mine[0] : null;
    const all = review ? describeFindings(review.findings, new Map(tracked.map(({ id, feedback }) => [id, feedback])), pulls) : [];
    const hidden = all.filter(({ type }) => !canSee(plan, type));
    const before = review?.baseScanId ? await loadReview(supabase, review.baseScanId) : null;
    const files = review && before ? changedFiles(review, before) : null;
    const coverage = review?.coverage;

    return {
        repo: { fullName: repository.full_name, branch: at, isPrivate: repository.is_private },
        scan: review && {
            id: review.scanId, commitSha: review.commitSha, scannedAt: review.scannedAt, source: review.source,
            coverage: coverage ? describeCoverage(coverage) : null,
            partial: !!coverage && (coverage.unreadable > 0 || coverage.overLimit > 0 || coverage.tooLarge > 0 || coverage.listCut),
            previous: before && files && {
                commitSha: before.commitSha, scannedAt: before.scannedAt, sameCode: before.commitSha === review.commitSha,
                changedFiles: files.changed, removedFiles: files.removed, sameRules: before.rulesVersion === review.rulesVersion,
            },
            current: review.rulesVersion === RULES_VERSION,
        },
        running: running ? { id: running.id } : null,
        lastFailure: failure && { message: failure.error_message || 'The scan could not be completed.', at: failure.created_at },
        findings: all.filter(({ type }) => canSee(plan, type)),
        earlier: tracked.filter(({ status, type }) => status !== 'open' && canSee(plan, type)).slice(0, 20).map((one): EarlierFinding => ({
            trackId: one.id, type: one.type, rule: one.rule, title: guideFor(one.rule).title, file: one.file_path, line: one.line ?? 1, status: one.status,
            pullRequest: describePullRequest(pulls.findLast((pull) => pull.tracked_finding_id === one.id)),
        })),
        locked: hidden.length > 0 ? { bugs: hidden.filter(({ type }) => type === 'bug').length, security: hidden.filter(({ type }) => type === 'security').length, first: hidden[0].trackId } : null,
        canFix: hasFeatureAccess(plan, 'pr_publish'),
        openPullRequests: pulls.filter(({ pr_state, tracked_finding_id }) => tracked_finding_id && (pr_state ?? 'open') === 'open').length,
    };
}

export type HeadCheck = { state: 'same' | 'changed' | 'denied' | 'unavailable'; sha: string | null };

/** Is there newer code on GitHub than the last scan read? */
export async function checkHead(octokit: Octokit, at: { owner: string; repo: string }, branch: string, scanned: string | null): Promise<HeadCheck> {
    try {
        const { data } = await octokit.rest.git.getRef({ ...at, ref: `heads/${branch}`, request: { retries: 0, signal: AbortSignal.timeout(6000) } });
        return { state: data.object.sha === scanned ? 'same' : 'changed', sha: data.object.sha };
    } catch (error) {
        return { state: [401, 403, 404].includes(httpStatus(error) ?? 0) ? 'denied' : 'unavailable', sha: null };
    }
}
