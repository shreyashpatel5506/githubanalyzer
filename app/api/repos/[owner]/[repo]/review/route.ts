import { NextResponse } from 'next/server';
import { getOctokitForCurrentUser } from '@/app/lib/github-server';
import { branchFrom, requirePerson, reviewError } from '@/app/lib/review/access';
import { refreshPullRequests } from '@/app/lib/review/pull-requests';
import { checkHead, findRepository, loadWorkspace, type HeadCheck } from '@/app/lib/review/workspace';
import { failStaleScans } from '@/app/lib/scan-status';

/** Everything the review page of one repository shows. With ?live=1 it also asks GitHub for news. */
export async function GET(req: Request, { params }: { params: Promise<{ owner: string; repo: string }> }) {
    try {
        const { userId, plan, supabase } = await requirePerson();
        const at = await params;
        const branch = branchFrom(req);
        await failStaleScans(supabase, userId).catch((error) => console.error('[REVIEW] Stale scans:', error.message));

        let head: HeadCheck | null = null;
        if (new URL(req.url).searchParams.get('live') === '1') {
            const github = await getOctokitForCurrentUser();
            const repository = await findRepository(supabase, at.owner, at.repo);
            if (!github.ok) head = { state: 'denied', sha: null };
            else if (repository) {
                const before = await loadWorkspace(supabase, { userId, plan, ...at, branch });
                if (before?.scan) head = await checkHead(github.octokit, at, before.repo.branch, before.scan.commitSha);
                if (head?.state === 'same' || head?.state === 'changed') {
                    await refreshPullRequests(supabase, github.octokit, { userId, repoId: repository.id, ...at })
                        .catch((error) => console.error('[REVIEW] Pull requests could not be checked:', error instanceof Error ? error.message : 'unknown'));
                }
            }
        }
        const workspace = await loadWorkspace(supabase, { userId, plan, ...at, branch });
        return NextResponse.json({ workspace, head, plan });
    } catch (error) {
        return reviewError(error, 'REVIEW');
    }
}
