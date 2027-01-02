import type { SupabaseClient } from '@supabase/supabase-js';
import { hasFeatureAccess } from '../billing';
import { guideFor } from './rule-guide';
import { loadPullRequests } from './pull-requests';
import { loadBaseline, loadReview } from './store';
import { changedFiles, describeFindings, findRepository, loadWorkspace } from './workspace';

export type SummaryOptions = { scans: Array<{ id: string; commitSha: string | null; scannedAt: string }> };
export type ReleaseSummary = SummaryOptions & { from: string | null; text: string; withFiles: string };

const short = (sha: string | null | undefined) => (sha ? sha.slice(0, 7) : 'unknown revision');
const day = (iso: string) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(iso));
const count = (number: number, one: string, many = `${one}s`) => `${number} ${number === 1 ? one : many}`;
function grouped(items: Array<{ rule: string; file: string; line: number }>, withFiles: boolean): string[] {
    if (withFiles) return items.map(({ rule, file, line }) => `- ${guideFor(rule).title} (${file}, line ${line})`);
    const titles = new Map<string, number>();
    for (const { rule } of items) titles.set(guideFor(rule).title, (titles.get(guideFor(rule).title) ?? 0) + 1);
    return [...titles].map(([title, number]) => `- ${title}${number > 1 ? ` (${number} places)` : ''}`);
}

/**
 * Text for a client: what was reviewed, what was settled and what nobody checked. Without file names unless the
 * person asks for them. Never contains code, and is never sent by us.
 */
export async function buildSummary(supabase: SupabaseClient, input: { userId: string; plan: string; owner: string; repo: string; branch?: string; from?: string }): Promise<ReleaseSummary | null> {
    const workspace = await loadWorkspace(supabase, input);
    const repository = await findRepository(supabase, input.owner, input.repo);
    if (!workspace?.scan || !repository) return null;
    const { userId, plan } = input;
    const branch = workspace.repo.branch;
    const now = (await loadBaseline(supabase, userId, repository.id, branch))!;

    const { data, error } = await supabase.from('repo_scans').select('id, commit_sha, completed_at, created_at')
        .eq('requested_by_user_id', userId).eq('repo_id', repository.id).eq('branch', branch).eq('status', 'completed')
        .order('created_at', { ascending: false }).limit(50);
    if (error) throw new Error(error.message);
    // One entry per revision: the newest scan of it.
    const seen = new Set<string | null>([now.commitSha]);
    const scans = data.filter(({ id, commit_sha }) => id !== now.scanId && !seen.has(commit_sha) && seen.add(commit_sha))
        .map((scan) => ({ id: scan.id as string, commitSha: scan.commit_sha as string | null, scannedAt: (scan.completed_at ?? scan.created_at) as string }));
    const from = scans.find(({ id }) => id === input.from) ?? scans[0] ?? null;
    const before = from && await loadReview(supabase, from.id);

    const canSee = (type: string) => type === 'code-smell' || hasFeatureAccess(plan, type === 'bug' ? 'bug_detection' : 'security_scan');
    const pulls = await loadPullRequests(supabase, userId, [repository.id]);
    const old = before ? describeFindings(before.findings, new Map(), pulls).filter(({ type, kind }) => canSee(type) && kind === 'problem') : [];
    const ids = old.map(({ trackId }) => trackId);
    const { data: tracked, error: trackedError } = ids.length > 0
        ? await supabase.from('tracked_findings').select('id, status, feedback').eq('user_id', userId).in('id', ids.slice(0, 500)) : { data: [], error: null };
    if (trackedError) throw new Error(trackedError.message);
    const statusOf = new Map(tracked.map(({ id, status }) => [id, status]));
    const settled = old.filter(({ trackId }) => statusOf.get(trackId) === 'not_detected');
    const unchecked = old.filter(({ trackId }) => statusOf.get(trackId) === 'not_checked');
    const verified = settled.filter(({ trackId }) => pulls.some((pull) => pull.tracked_finding_id === trackId && pull.verification === 'verified'));
    const problems = workspace.findings.filter(({ kind, feedback }) => kind === 'problem' && feedback !== 'not_an_issue');
    const open = problems.filter(({ needsContext }) => !needsContext);
    const waiting = open.filter(({ pullRequest }) => pullRequest?.state === 'open').length;
    const questions = problems.filter(({ needsContext }) => needsContext);
    const files = before && changedFiles(now, before);

    const write = (withFiles: boolean) => {
        const list = (items: Parameters<typeof grouped>[0], none: string) => (items.length > 0 ? grouped(items, withFiles) : [none]);
        return [
            `# Release review: ${input.repo}`, '',
            `Date: ${day(now.scannedAt)}`,
            before ? `Reviewed: ${short(before.commitSha)} to ${short(now.commitSha)} on ${branch}` : `Reviewed: ${short(now.commitSha)} on ${branch} (first review)`,
            ...(files ? [`Changed since then: ${files.changed.length + files.removed.length === 0 ? 'no reviewed file' : count(files.changed.length + files.removed.length, 'file')}`] : []), '',
            '## Settled', ...list(settled, before ? '- Nothing that was open before is gone.' : '- This is the first review, so there is nothing to compare with.'),
            ...(verified.length > 0 ? [`- Of these, ${verified.length} had a pull request that was merged and checked again.`] : []), '',
            '## Still open', ...list(open, '- No known problem is open.'),
            ...(waiting > 0 ? [`- Of these, ${waiting} ${waiting === 1 ? 'has' : 'have'} a pull request that is not merged yet.`] : []), '',
            '## Questions to answer', ...list(questions, '- None.'), '',
            '## Not checked',
            `- ${workspace.scan!.coverage ?? 'The scan did not record which files it read.'}`,
            ...(unchecked.length > 0 ? [`- ${count(unchecked.length, 'earlier finding')} could not be checked again.`] : []),
            ...(workspace.locked ? [`- ${count(workspace.locked.bugs + workspace.locked.security, 'other finding')} not included in this summary.`] : []),
            '- The project\'s own tests were not run by this review.',
            '- An automatic review finds some kinds of mistakes, not all. It is not a security audit.',
        ].join('\n');
    };
    return { scans, from: from?.id ?? null, text: write(false), withFiles: write(true) };
}
