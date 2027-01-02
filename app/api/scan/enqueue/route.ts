import { NextResponse, after } from 'next/server';
import crypto from 'crypto';
import { appUrl } from '@/app/lib/app-url';
import { getSessionUser } from '@/app/lib/auth-server';
import { PlanLimitError, checkAndIncrementLimit, checkGuestLimit, giveBack } from '@/app/lib/billing';
import { resolveUserPlan } from '@/app/lib/entitlements';
import { getGitHubTokenForCurrentUser, octokitFor } from '@/app/lib/github-server';
import { isBranchName } from '@/app/lib/review/access';
import { loadBaseline } from '@/app/lib/review/store';
import { checkHead } from '@/app/lib/review/workspace';
import { RULES_VERSION } from '@/app/lib/scanner/scanConfig';
import { ensureProfile } from '@/app/lib/profile-server';
import { RepositoryLookupError, upsertRepository } from '@/app/lib/repository';
import { STALE_SCAN_MS, failScan } from '@/app/lib/scan-status';
import { workerToken } from '@/app/lib/session-token';
import { createAdminClient } from '@/app/lib/supabase';

/** Seconds. The longest run Vercel allows on the Hobby plan. It covers after(), which waits for the worker. */
export const maxDuration = 300;

function guestIdOf(req: Request): string {
    const userAgent = req.headers.get('user-agent') || 'unknown';
    const ip = req.headers.get('x-forwarded-for') || '127.0.0.1';
    return crypto.createHash('sha256').update(`${ip}-${userAgent}`).digest('hex');
}

export async function POST(req: Request) {
    try {
        const { repoFullName, branch, mode } = await req.json().catch(() => ({})) as { repoFullName?: unknown; branch?: unknown; mode?: unknown };
        if (typeof repoFullName !== 'string' || !repoFullName) {
            return NextResponse.json({ error: 'Repository name required' }, { status: 400 });
        }
        const match = repoFullName.match(/^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/);
        if (!match) {
            return NextResponse.json({ error: 'Invalid repository format. Expected owner/repo' }, { status: 400 });
        }

        if (branch !== undefined && !isBranchName(branch)) return NextResponse.json({ error: 'Invalid branch name' }, { status: 400 });

        const user = await getSessionUser();
        const userId = user?.userId ?? null;
        const supabase = createAdminClient();
        if (user) await ensureProfile(user, supabase);

        const token = userId ? (await getGitHubTokenForCurrentUser()).token : null;
        const repoId = await upsertRepository(match[1], match[2], token ?? undefined);

        // Only the same person's running scan counts, and it uses no quota.
        const findRunning = (oldestFirst: boolean) => supabase
            .from('repo_scans').select('id, status')
            .eq('repo_id', repoId).in('status', ['pending', 'processing'])
            .gte('created_at', new Date(Date.now() - STALE_SCAN_MS).toISOString())
            .eq('requested_by_user_id', userId).order('created_at', { ascending: oldestFirst }).order('id').limit(1).maybeSingle();
        const { data: existing, error: existingError } = userId
            ? await findRunning(false)
            : { data: null, error: null };
        if (existingError) throw existingError;
        const alreadyRunning = ({ id, status }: { id: string; status: string }) => NextResponse.json({
            success: true, scanId: id, status, message: 'Analysis already in progress for this repository.',
        });
        if (existing) return alreadyRunning(existing);

        // "Review changes" of a revision that was already scanned with the same rules would only repeat the result.
        if (userId && token && mode === 'changes') {
            const { data: repository } = await supabase.from('repositories').select('default_branch').eq('id', repoId).single();
            const at = branch ?? repository?.default_branch ?? 'main';
            const last = await loadBaseline(supabase, userId, repoId, at);
            if (last?.commitSha && last.rulesVersion === RULES_VERSION) {
                const head = await checkHead(octokitFor(token, userId), { owner: match[1], repo: match[2] }, at, last.commitSha);
                if (head.state === 'same') {
                    return NextResponse.json({ success: true, unchanged: true, scanId: last.scanId, status: 'completed', message: 'No code changed since the last review, so nothing was used.' });
                }
            }
        }

        if (userId) await checkAndIncrementLimit(userId, await resolveUserPlan(userId, supabase), 'repo_scans', supabase);
        else await checkGuestLimit(guestIdOf(req), supabase);

        const { data: scan, error: scanError } = await supabase
            .from('repo_scans')
            .insert({ repo_id: repoId, requested_by_user_id: userId, status: 'pending', started_at: new Date().toISOString(), branch: branch ?? null, mode: mode === 'changes' ? 'changes' : 'full' })
            .select('id').single();
        if (scanError) {
            if (userId) await giveBack(supabase, userId, 'repo_scans');
            throw scanError;
        }

        // Two requests at the same time can both find no running scan. The older one continues.
        if (userId) {
            const { data: first } = await findRunning(true);
            if (first && first.id !== scan.id) {
                const { error } = await supabase.from('repo_scans').delete().eq('id', scan.id);
                if (!error) {
                    await giveBack(supabase, userId, 'repo_scans');
                    return alreadyRunning(first);
                }
            }
        }

        // after() keeps the server alive until the worker request is really sent.
        const workerUrl = `${appUrl(req)}/api/workers/scan`;
        after(async () => {
            try {
                const res = await fetch(workerUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${workerToken()}` },
                    body: JSON.stringify({ scanId: scan.id }),
                });
                if (res.ok) return;
                throw new Error(`Worker answered ${res.status}`);
            } catch (error) {
                console.error('[SCAN ENQUEUE] Worker failed:', error);
                await failScan(supabase, scan.id, 'The scan could not be completed. Please try again.')
                    .catch((cause) => console.error('[SCAN ENQUEUE] Could not close the scan:', cause));
            }
        });

        return NextResponse.json({
            success: true,
            scanId: scan.id,
            message: 'Repository queued for deep analysis. This may take 30-60 seconds.',
            status: 'pending',
        });
    } catch (error) {
        if (error instanceof PlanLimitError) {
            return NextResponse.json(
                { error: error.message, isGuestLimit: error.message.startsWith('Guest') }, { status: error.status }
            );
        }
        if (error instanceof RepositoryLookupError) {
            return NextResponse.json({ error: error.message }, { status: error.status });
        }
        console.error('[SCAN ENQUEUE ERROR]:', error);
        return NextResponse.json({ error: 'Failed to queue analysis. Please try again.' }, { status: 500 });
    }
}
