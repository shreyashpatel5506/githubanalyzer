import { createHash } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FINDING_TYPES, type FindingType } from '../finding-types';
import { getLatestScan } from '../latest-scan';
import { isFinished, loadPullRequests, type FixPullRequest } from '../review/pull-requests';
import type { StoredFinding } from '../review/store';
import type { NormalizedFinding } from '../repo-analysis';
import { FixError } from './errors';
import { needsManualFix, type FixTarget } from './patch';

export const isFindingType = (value: unknown): value is FindingType => typeof value === 'string' && Object.hasOwn(FINDING_TYPES, value);

type Scan = NonNullable<Awaited<ReturnType<typeof getLatestScan>>>;
const storedFindings = (scan: Scan, key: string): StoredFinding[] => {
    const list = (scan.metrics?.findings as Record<string, unknown> | undefined)?.[key];
    return Array.isArray(list) ? list : [];
};

/** The same user, scan and finding always give the same ID, so the database accepts only one operation for them. */
export function operationId(...parts: string[]): string {
    const hex = createHash('sha256').update(JSON.stringify(['pull-request', ...parts])).digest('hex');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20, 32)].join('-');
}

/** Loads the selected finding from the saved scan. Nothing the browser says about its file or line is used. */
export async function loadTarget(supabase: SupabaseClient, input: {
    userId: string; owner: string; repo: string; type: FindingType; scanId: string; issueId: string;
}): Promise<{ scan: Scan; target: FixTarget; trackId: string | null }> {
    const scan = await getLatestScan(supabase, input.userId, input.owner, input.repo, input.scanId);
    if (!scan || scan.scanId !== input.scanId) {
        throw new FixError(409, 'STALE_SCAN', 'This result is not from your latest scan of this repository. Reload the page and select the finding again.');
    }

    const { table, key } = FINDING_TYPES[input.type];
    const found = storedFindings(scan, key).filter(({ findingId }) => findingId === input.issueId);
    const { data: row, error } = await supabase.from(table).select('id').eq('repo_scan_id', scan.scanId).eq('id', input.issueId).maybeSingle();
    if (error) throw new Error(error.message);
    if (!row) throw new FixError(404, 'FINDING_NOT_FOUND', 'This finding is not part of your latest scan. Reload the page and select it again.');
    const [finding] = found;
    if (found.length !== 1 || !finding.fileSha) {
        throw new FixError(409, 'OLD_SCAN', 'This scan was made before fixes could be checked. Please run a new scan first.');
    }
    if (needsManualFix(finding.id)) {
        throw new FixError(422, 'MANUAL_FIX', 'This finding needs a change across the whole file, so it has no automatic fix.');
    }

    const inFile = Object.values(FINDING_TYPES).flatMap((type) => storedFindings(scan, type.key)).filter(({ fileName }) => fileName === finding.fileName);
    return {
        scan,
        trackId: finding.trackId ?? null,
        target: {
            rule: finding.id, file: finding.fileName, fileSha: finding.fileSha, line: finding.line, lineEnd: Math.max(finding.line, finding.lineEnd ?? 0),
            severity: finding.severity, explanation: finding.explanation, suggestedFix: finding.suggestedFix || '',
            otherLines: inFile.filter((other) => other.findingId !== finding.findingId && !needsManualFix(other.id)).map(({ line }) => line),
            secretLines: inFile.filter(({ id }) => id === 'HARDCODED_SECRET').map(({ line }) => line),
        },
    };
}

export type PullRequestState = { url: string; state: 'open' | 'merged' | 'closed'; verification: FixPullRequest['verification'] };
export type FindingWithFix = NormalizedFinding & { manualFix: string | null; prUrl: string | null; pullRequest: PullRequestState | null };

export function describePullRequest(pull: FixPullRequest | undefined): PullRequestState | null {
    return pull?.github_pr_url ? { url: pull.github_pr_url, state: pull.pr_state ?? 'open', verification: pull.verification } : null;
}

/** Adds to each finding whether it can be repaired here, and the newest pull request for the same problem, also from an earlier scan. */
export async function withFixState(supabase: SupabaseClient, userId: string, scan: Scan, type: FindingType, findings: NormalizedFinding[]): Promise<FindingWithFix[]> {
    // The results are still useful without the links, and the server never opens a second pull request.
    const pulls = await loadPullRequests(supabase, userId, scan.repoIds).catch((error) => {
        console.error('[FIX] Saved pull requests could not be read:', error.message);
        return [] as FixPullRequest[];
    });
    const trackOf = new Map(storedFindings(scan, FINDING_TYPES[type].key).map(({ findingId, trackId }) => [findingId, trackId]));
    return findings.map((finding) => {
        const trackId = trackOf.get(finding.id);
        const pull = trackId ? pulls.findLast((one) => one.tracked_finding_id === trackId) : undefined;
        return {
            ...finding,
            manualFix: !finding.traceable ? 'Run a new scan to use fix pull requests for this finding.'
                : needsManualFix(finding.rule) ? 'No automatic fix: this needs a change across the whole file.' : null,
            pullRequest: describePullRequest(pull),
            prUrl: pull && !isFinished(pull) ? pull.github_pr_url : null,
        };
    });
}
