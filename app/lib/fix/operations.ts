import { createHash } from 'crypto';
import type { Octokit } from 'octokit';
import type { SupabaseClient } from '@supabase/supabase-js';
import { runAI } from '../ai-client';
import { checkAndIncrementLimit, giveBack } from '../billing';
import { httpStatus } from '../errors';
import { withTimeLimit } from '../time-limit';
import { FixError } from './errors';
import type { FindingType } from '../finding-types';
import { loadTarget, operationId } from './findings';
import { applyEdit, buildFixPrompt, checkRepair, diffLines, readEdit, type DiffLine, type Edit, type FixTarget } from './patch';
import { isFinished } from '../review/pull-requests';

/**
 * One row of pull_request_suggestions is one operation. Its ID is made from the user, scan and finding, so a
 * second click, tab or request finds the same row:
 *   preparing -> draft (the change can be reviewed) -> publishing -> published
 * created_at is the time of the last claim. A claim older than LEASE_MS belongs to a server that was stopped.
 */
type Operation = { id: string; status: string; created_at: string; diff_patch: string; branch_name: string; summary: string; github_pr_url: string | null };
type Repo = { owner: string; repo: string };
type Patch = { file: string; fileSha: string; baseBranch: string; commitSha?: string | null; edit: Edit; lines: DiffLine[] };

/** Longer than the routes may run (maxDuration), so a claim is never taken from a running request. */
const LEASE_MS = 150_000;
const AI_LIMIT_MS = 60_000;
/** A failed write is checked and retried by us. Repeating it blindly could create something twice. */
const ONCE = { request: { retries: 0 } };

const COLUMNS = 'id, status, created_at, diff_patch, branch_name, summary, github_pr_url';
const inProgress = () => new FixError(409, 'IN_PROGRESS', 'This is already being worked on. Please wait a moment, then try again.');
const isStale = (operation: Operation) => Date.now() - new Date(operation.created_at).getTime() > LEASE_MS;
const previewId = (operation: Pick<Operation, 'diff_patch'>) => createHash('sha256').update(operation.diff_patch).digest('hex').slice(0, 16);

async function readOperation(supabase: SupabaseClient, id: string): Promise<Operation | null> {
    const { data, error } = await supabase.from('pull_request_suggestions')
        .select(COLUMNS).eq('id', id).maybeSingle();
    if (error) throw new Error(error.message);
    return data;
}

/** Changes the operation only if nobody changed it since it was read. */
async function change(supabase: SupabaseClient, from: Pick<Operation, 'id' | 'status' | 'created_at'>, values: Partial<Operation> & { pr_state?: string; published_at?: string }): Promise<Operation | null> {
    const { data, error } = await supabase.from('pull_request_suggestions').update(values)
        .eq('id', from.id).eq('status', from.status).eq('created_at', from.created_at)
        .select(COLUMNS).maybeSingle();
    if (error) throw new Error(error.message);
    return data;
}

/** Creates the operation. Null when it exists already. */
async function create(supabase: SupabaseClient, repoId: string, operation: Pick<Operation, 'id' | 'status' | 'diff_patch' | 'branch_name' | 'summary'> & { user_id: string; tracked_finding_id?: string | null }) {
    const { data, error } = await supabase.from('pull_request_suggestions').insert({ ...operation, repo_id: repoId })
        .select(COLUMNS).single();
    if (error?.code === '23505') return null;
    if (error) throw new Error(error.message);
    return data as Operation;
}

/** Text and Git ID of a file, or null when it does not exist. */
async function readFile(octokit: Octokit, { owner, repo }: Repo, path: string, ref: string) {
    try {
        const { data } = await octokit.rest.repos.getContent({ owner, repo, path, ref });
        if (Array.isArray(data) || !('content' in data) || data.encoding !== 'base64') {
            throw new FixError(422, 'UNREADABLE_FILE', `${path} cannot be changed here. Please change it by hand.`);
        }
        const bytes = Buffer.from(data.content, 'base64');
        const text = bytes.toString('utf8');
        // Saving other encodings as UTF-8 would change every special character.
        if (!Buffer.from(text, 'utf8').equals(bytes)) throw new FixError(422, 'UNREADABLE_FILE', `${path} is not a UTF-8 text file. Please change it by hand.`);
        return { text, sha: data.sha };
    } catch (error) {
        if (httpStatus(error) === 404 && !(error instanceof FixError)) return null;
        throw error;
    }
}

const fileChanged = () => new FixError(409, 'FILE_CHANGED', 'This file changed after the scan. Please run a new scan.');

async function requireWriteAccess(octokit: Octokit, { owner, repo }: Repo) {
    const { data } = await octokit.rest.repos.get({ owner, repo });
    if (data.archived) throw new FixError(403, 'NO_WRITE_ACCESS', 'This repository is archived on GitHub, so it cannot get a pull request.');
    if (data.permissions && !data.permissions.push) {
        throw new FixError(403, 'NO_WRITE_ACCESS', 'GitHub did not allow this. You need write access to the repository.');
    }
    return data.default_branch;
}

/** The saved change of an operation, for showing it again. Null when it is gone or was never finished. */
export async function readPreview(supabase: SupabaseClient, userId: string, id: string): Promise<Prepared | null> {
    const { data, error } = await supabase.from('pull_request_suggestions').select(COLUMNS).eq('id', id).eq('user_id', userId).maybeSingle();
    if (error) throw new Error(error.message);
    return data && data.status !== 'preparing' ? describe(data) : null;
}

export type Selection = Repo & { userId: string; type: FindingType; scanId: string; issueId: string };
export type Preview = { id: string; file: string; baseBranch: string; lines: DiffLine[] };
export type Prepared = { status: 'preview'; preview: Preview } | { status: 'published'; prUrl: string };

function describe(operation: Operation): Prepared {
    if (operation.status === 'published' && operation.github_pr_url) return { status: 'published', prUrl: operation.github_pr_url };
    const { file, baseBranch, lines } = JSON.parse(operation.diff_patch) as Patch;
    return { status: 'preview', preview: { id: previewId(operation), file, baseBranch, lines } };
}

/**
 * The operation for one problem. A pull request stays with its problem from scan to scan, so a later scan
 * finds it again. Another one is possible only after GitHub closed it, or a scan proved that it did not help.
 */
async function findOperation(supabase: SupabaseClient, { userId, scanId, type, issueId }: Selection, target: FixTarget, trackId: string | null): Promise<{ id: string; existing: Operation | null }> {
    if (!trackId) {
        const id = operationId(userId, scanId, type, issueId);
        return { id, existing: await readOperation(supabase, id) };
    }
    const { data, error } = await supabase.from('pull_request_suggestions').select(`${COLUMNS}, pr_state, verification`)
        .eq('user_id', userId).eq('tracked_finding_id', trackId).order('created_at', { ascending: true });
    if (error) throw new Error(error.message);
    const all = data as Array<Operation & Parameters<typeof isFinished>[0]>;
    const finished = all.filter(isFinished);
    const id = operationId(userId, type, trackId, target.fileSha, String(finished.length));
    // A pull request that exists, or may exist because the answer was lost, comes before a new one.
    const existing = all.find((one) => !isFinished(one) && ['publishing', 'published'].includes(one.status)) ?? all.find((one) => one.id === id) ?? null;
    return { id, existing };
}

/** Writes the change for one finding and saves it for review. Nothing is written to GitHub. */
export async function prepareFix(supabase: SupabaseClient, octokit: Octokit, selection: Selection): Promise<Prepared> {
    const { scan, target, trackId } = await loadTarget(supabase, selection);
    const { id, existing } = await findOperation(supabase, selection, target, trackId);
    const summary = `Fix ${target.rule.toLowerCase().replaceAll('_', ' ')} in ${target.file} (line ${target.line})`;

    if (existing && ['published', 'draft'].includes(existing.status)) return describe(existing);
    if (existing && !isStale(existing)) throw inProgress();
    if (existing?.status === 'publishing') return describe(existing);
    const claim = existing
        ? await change(supabase, existing, { created_at: new Date().toISOString() })
        : await create(supabase, scan.repoId, {
            id, user_id: selection.userId, tracked_finding_id: trackId, status: 'preparing', summary, diff_patch: '{}', branch_name: `claritycode/${selection.type}-fix-${id.slice(0, 13)}`,
        });
    if (!claim) throw inProgress();

    try {
        await requireWriteAccess(octokit, selection);
        const file = await readFile(octokit, selection, target.file, scan.branch);
        if (file?.sha !== target.fileSha) throw fileChanged();

        let answer: string;
        try {
            answer = await withTimeLimit(runAI(buildFixPrompt(`${selection.owner}/${selection.repo}`, target, file.text), { complete: true }), AI_LIMIT_MS);
        } catch (error) {
            console.warn('[FIX] AI failed:', error instanceof Error ? error.name : 'unknown');
            throw new FixError(502, 'AI_UNAVAILABLE', 'The AI could not prepare a fix right now. Nothing was changed. Please try again.');
        }
        const edit = readEdit(answer, target, file.text);
        checkRepair(file.text, applyEdit(file.text, edit), target);

        const patch: Patch = { file: target.file, fileSha: target.fileSha, baseBranch: scan.branch, commitSha: scan.commitSha, edit, lines: diffLines(file.text, edit) };
        const draft = await change(supabase, claim, { status: 'draft', diff_patch: JSON.stringify(patch) });
        if (!draft) throw inProgress();
        return describe(draft);
    } catch (error) {
        // Without the row, the next try starts from the beginning.
        const { error: cleanup } = await supabase.from('pull_request_suggestions').delete()
            .eq('id', claim.id).eq('status', 'preparing').eq('created_at', claim.created_at);
        if (cleanup) console.error('[FIX] Claim could not be released:', cleanup.message);
        throw error;
    }
}

type PullRequest = { baseBranch: string; path: string; expectedSha?: string; title: string; body: string; content: (current: string) => string };

/** Every step first looks for the result of an earlier, interrupted try. */
async function openPullRequest(octokit: Octokit, { owner, repo }: Repo, branch: string, pull: PullRequest): Promise<string> {
    const find = async () => (await octokit.rest.pulls.list({ owner, repo, head: `${owner}:${branch}`, state: 'all', per_page: 1, request: { retries: 1 } })).data[0]?.html_url;
    const earlier = await find();
    if (earlier) return earlier;

    const { data: base } = await octokit.rest.git.getRef({ owner, repo, ref: `heads/${pull.baseBranch}` });
    const current = await readFile(octokit, { owner, repo }, pull.path, base.object.sha);
    if (pull.expectedSha && current?.sha !== pull.expectedSha) throw fileChanged();
    const content = pull.content(current?.text ?? '');
    if (content === current?.text) throw new FixError(422, 'NO_CHANGE', `${pull.path} on GitHub already has this content, so there is nothing to change.`);

    let onBranch = current;
    try {
        await octokit.rest.git.createRef({ owner, repo, ref: `refs/heads/${branch}`, sha: base.object.sha, ...ONCE });
    } catch (error) {
        if (httpStatus(error) !== 422) throw error;
        onBranch = await readFile(octokit, { owner, repo }, pull.path, branch);
    }
    if (onBranch?.text !== content) {
        if (onBranch?.sha !== current?.sha) throw new FixError(409, 'BRANCH_CHANGED', `The branch ${branch} has other changes. Delete it on GitHub, then try again.`);
        await octokit.rest.repos.createOrUpdateFileContents({
            owner, repo, path: pull.path, branch, message: pull.title, sha: onBranch?.sha,
            content: Buffer.from(content, 'utf8').toString('base64'), ...ONCE,
        });
    }
    try {
        const { data } = await octokit.rest.pulls.create({ owner, repo, title: pull.title, head: branch, base: pull.baseBranch, body: pull.body, ...ONCE });
        return data.html_url;
    } catch (error) {
        // GitHub may have created it although the answer was lost.
        const created = await find().catch(() => undefined);
        if (created) return created;
        throw error;
    }
}

type Published = { prUrl: string; alreadyExisted: boolean };

/** Claims the operation, so only one request writes to GitHub. One use is counted for one published pull request. */
async function publish(supabase: SupabaseClient, octokit: Octokit, user: { userId: string; plan: string }, at: Repo, operation: Operation, pull: PullRequest): Promise<Published> {
    if (operation.status === 'published' && operation.github_pr_url) return { prUrl: operation.github_pr_url, alreadyExisted: true };
    const interrupted = operation.status === 'publishing';
    if (interrupted && !isStale(operation)) throw inProgress();
    const claim = await change(supabase, operation, { status: 'publishing', created_at: new Date().toISOString() });
    if (!claim) {
        const now = await readOperation(supabase, operation.id);
        if (now?.status === 'published' && now.github_pr_url) return { prUrl: now.github_pr_url, alreadyExisted: true };
        throw inProgress();
    }

    let prUrl: string;
    // The interrupted try has already counted its use.
    let counted = interrupted;
    try {
        if (!interrupted) await checkAndIncrementLimit(user.userId, user.plan, 'pr_suggestion', supabase);
        counted = true;
        prUrl = await openPullRequest(octokit, at, claim.branch_name, pull);
    } catch (error) {
        await change(supabase, claim, { status: 'draft' }).catch((cause) => console.error('[FIX] Claim could not be released:', cause));
        if (counted) await giveBack(supabase, user.userId, 'pr_creations').catch((cause) => console.error('[FIX] Use could not be given back:', cause));
        throw error;
    }
    // If saving fails, the pull request still exists. The next try finds it on GitHub by its branch.
    await change(supabase, claim, { status: 'published', github_pr_url: prUrl, pr_state: 'open', published_at: new Date().toISOString() })
        .catch((error) => console.error('[FIX] The pull request exists but could not be saved:', error));
    return { prUrl, alreadyExisted: false };
}

/** Publishes the change the user reviewed. */
export async function publishFix(supabase: SupabaseClient, octokit: Octokit, selection: Selection, plan: string, reviewed: string): Promise<Published> {
    const { target, trackId } = await loadTarget(supabase, selection);
    const { existing: operation } = await findOperation(supabase, selection, target, trackId);
    if (operation?.status === 'published' && operation.github_pr_url) return { prUrl: operation.github_pr_url, alreadyExisted: true };
    if (!operation || operation.status === 'preparing' || previewId(operation) !== reviewed) {
        throw new FixError(409, 'REVIEW_FIRST', 'Please look at the suggested change again before you create the pull request.');
    }
    const patch = JSON.parse(operation.diff_patch) as Patch;
    return publish(supabase, octokit, { userId: selection.userId, plan }, selection, operation, {
        baseBranch: patch.baseBranch, path: patch.file, expectedSha: patch.fileSha, title: operation.summary,
        content: (current) => applyEdit(current, patch.edit),
        body: [
            'This pull request changes one finding from a ClarityCode scan. The change was written by AI and reviewed by the person who opened it.', '',
            `- File: ${target.file}`, `- Line: ${target.line}`, `- Severity: ${target.severity}`, `- Rule: ${target.rule}`, '',
            '### Problem', target.explanation, '', '### Suggested fix', target.suggestedFix, '',
            'The scan rule no longer reports this finding after the change. Your tests were not run, so please run them before you merge.',
            ...(target.rule === 'HARDCODED_SECRET' ? ['', '**The old secret is still in the Git history. Replace it with a new one.**'] : []),
        ].join('\n'),
    });
}

/** README pull requests have no finding. The same text is published once. */
export async function publishReadme(supabase: SupabaseClient, octokit: Octokit, user: { userId: string; plan: string }, at: Repo, repoId: string, content: string): Promise<Published> {
    const baseBranch = await requireWriteAccess(octokit, at);
    const id = operationId(user.userId, repoId, 'readme', createHash('sha256').update(content).digest('hex'));
    const summary = 'ClarityCode: Add/Update README.md';
    const operation = await create(supabase, repoId, { id, user_id: user.userId, status: 'draft', summary, diff_patch: content, branch_name: `claritycode/readme-${id.slice(0, 13)}` })
        ?? await readOperation(supabase, id);
    if (!operation) throw inProgress();
    return publish(supabase, octokit, user, at, operation, {
        baseBranch, path: 'README.md', title: summary, content: () => content,
        body: `README update from ClarityCode, written by AI.\n\n### Summary\n${summary}`,
    });
}
