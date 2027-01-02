import { NextResponse } from 'next/server';
import type { Octokit } from 'octokit';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSessionUser } from '../auth-server';
import { PlanLimitError, hasFeatureAccess } from '../billing';
import { resolveUserPlan } from '../entitlements';
import { httpStatus } from '../errors';
import { getOctokitForCurrentUser } from '../github-server';
import { createAdminClient } from '../supabase';
import { FixError } from './errors';
import { isFindingType } from './findings';
import type { Selection } from './operations';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const signIn = () => new FixError(401, 'GITHUB_SIGN_IN', 'Please sign in with GitHub again to create a pull request.');

/** Checks the person and the plan. Used before every pull request step. */
export async function authorize(): Promise<{ userId: string; plan: string; supabase: SupabaseClient }> {
    const userId = (await getSessionUser())?.userId;
    if (!userId) throw new FixError(401, 'SIGN_IN', 'Unauthorized');
    const supabase = createAdminClient();
    const plan = await resolveUserPlan(userId, supabase);
    if (!hasFeatureAccess(plan, 'pr_publish')) throw new FixError(403, 'PLAN_REQUIRED', 'Upgrade to PRO to create pull requests');
    return { userId, plan, supabase };
}

export async function requireGitHub(): Promise<Octokit> {
    const github = await getOctokitForCurrentUser();
    if (!github.ok || !github.octokit) throw signIn();
    return github.octokit;
}

/** Reads which finding was selected. File, line and text from the browser are ignored on purpose. */
export function readSelection(body: Record<string, unknown>, at: { owner: string; repo: string }, userId: string): Selection {
    const { type, issueId, scanId } = body;
    if (!isFindingType(type) || typeof issueId !== 'string' || !UUID.test(issueId) || typeof scanId !== 'string' || !UUID.test(scanId)) {
        throw new FixError(400, 'NO_FINDING', 'Please select one finding. If the page was open for a long time, reload it first.');
    }
    return { ...at, userId, type, issueId, scanId };
}

export function errorResponse(error: unknown): NextResponse {
    let known = error instanceof FixError ? error : null;
    if (error instanceof PlanLimitError) known = new FixError(403, 'PLAN_REQUIRED', error.message);
    if (!known) {
        const status = httpStatus(error);
        console.error('[FIX] Failed:', status ?? '', error instanceof Error ? error.message : 'unknown');
        known = status === 401 ? signIn()
            : status === 403 || status === 404 ? new FixError(502, 'NO_WRITE_ACCESS', 'GitHub did not allow this. You need write access to the repository.')
                : new FixError(502, 'FAILED', 'The pull request could not be created. You can try again safely: a second try never opens a second pull request.');
    }
    return NextResponse.json({ error: known.message, code: known.code }, { status: known.status });
}
