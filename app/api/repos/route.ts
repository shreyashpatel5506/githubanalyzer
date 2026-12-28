import { NextResponse } from 'next/server';
import { createAdminClient } from '@/app/lib/supabase';
import { getOctokitForCurrentUser } from '@/app/lib/github-server';
import { getSessionUser } from '@/app/lib/auth-server';
import { httpStatus } from '@/app/lib/errors';
import { ensureProfile } from '@/app/lib/profile-server';
import { Octokit } from 'octokit';

/** GitHub returns 100 repositories per page. */
const MAX_PAGES = 5;
const CHUNK = 100;

type RepoMethods = Octokit['rest']['repos'];
type GitHubRepo =
    | Awaited<ReturnType<RepoMethods['listForAuthenticatedUser']>>['data'][number]
    | Awaited<ReturnType<RepoMethods['listForUser']>>['data'][number];

/** Loads pages until the last one. A repository updated in between can appear twice, so keep one. */
async function loadPages(load: (page: number) => Promise<GitHubRepo[]>): Promise<GitHubRepo[]> {
    const repos = new Map<number, GitHubRepo>();
    for (let page = 1; page <= MAX_PAGES; page++) {
        const items = await load(page);
        for (const item of items) repos.set(item.id, item);
        if (items.length < 100) break;
    }
    return [...repos.values()];
}

async function resolveGithubUsername(supabase: ReturnType<typeof createAdminClient>, userId: string, email?: string) {
    const { data: identity } = await supabase
        .from('github_identities')
        .select('username')
        .eq('user_id', userId)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle();

    if (identity?.username) return identity.username;
    if (email?.includes('@')) return email.split('@')[0];
    return null;
}

export async function GET() {
    try {
        const github = await getOctokitForCurrentUser();
        if (!github.ok || !github.userId || !github.octokit) {
            return NextResponse.json({ error: github.error }, { status: github.status });
        }

        const { userId, octokit } = github;
        const user = await getSessionUser();

        const supabase = createAdminClient();
        let githubRepos: GitHubRepo[] = [];
        let authMode: 'authenticated' | 'public-fallback' = 'authenticated';

        try {
            githubRepos = await loadPages(async (page) => (await octokit.rest.repos.listForAuthenticatedUser({
                sort: 'updated',
                per_page: 100,
                page,
                affiliation: 'owner,collaborator,organization_member',
            })).data);
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : '';
            const status = httpStatus(error);
            const isBadCredentials = status === 401 || /bad credentials/i.test(message);

            if (!isBadCredentials) {
                throw error;
            }

            const githubUsername = await resolveGithubUsername(supabase, userId, user?.email);
            if (!githubUsername) {
                return NextResponse.json(
                    {
                        error: 'GitHub token expired. Please reconnect your GitHub account.',
                        repos: [],
                        requireReconnect: true,
                    },
                    { status: 401 }
                );
            }

            const publicOctokit = new Octokit();
            githubRepos = await loadPages(async (page) => (await publicOctokit.rest.repos.listForUser({
                username: githubUsername,
                sort: 'updated',
                per_page: 100,
                page,
                type: 'owner',
            })).data);
            authMode = 'public-fallback';
        }

        // Ensure profile exists for FK consistency (do not overwrite plan)
        if (user) await ensureProfile(user, supabase);

        const upsertPayload = githubRepos.map((repo) => ({
            owner_username: repo.owner.login,
            name: repo.name,
            full_name: repo.full_name,
            owner_user_id: userId,
            github_repo_id: String(repo.id),
            is_private: repo.private,
            language: repo.language || 'Unknown',
        }));

        const dbRepos: Array<{ id: string; full_name: string }> = [];
        for (let start = 0; start < upsertPayload.length; start += CHUNK) {
            const chunk = upsertPayload.slice(start, start + CHUNK);
            const { error: upsertError } = await supabase
                .from('repositories')
                .upsert(chunk, { onConflict: 'github_repo_id' });
            if (upsertError) console.error('[REPOS API] Upsert warning:', upsertError);

            const { data, error: reposError } = await supabase
                .from('repositories')
                .select('id, full_name')
                .eq('owner_user_id', userId)
                .in('full_name', chunk.map((repo) => repo.full_name))
                .order('id', { ascending: false });
            if (reposError) throw new Error(reposError.message);
            dbRepos.push(...data);
        }

        const { data: scans, error: scansError } = await supabase
            .from('repo_scans')
            .select('id, repo_id, status, created_at')
            .eq('requested_by_user_id', userId)
            .order('created_at', { ascending: false })
            .limit(1000);
        if (scansError) throw new Error(scansError.message);

        const dbRepoByFullName = new Map(dbRepos.map((r) => [r.full_name, r]));

        const reposWithStats = await Promise.all(
            githubRepos.map(async (ghRepo) => {
                const dbRepo = dbRepoByFullName.get(ghRepo.full_name);

                if (!dbRepo) {
                    return {
                        id: `gh-${ghRepo.id}`,
                        github_repo_id: String(ghRepo.id),
                        owner_username: ghRepo.owner.login,
                        name: ghRepo.name,
                        full_name: ghRepo.full_name,
                        is_private: ghRepo.private,
                        language: ghRepo.language || 'Unknown',
                        stars: ghRepo.stargazers_count,
                        forks: ghRepo.forks_count,
                        watchers: ghRepo.watchers_count,
                        open_issues: ghRepo.open_issues_count,
                        description: ghRepo.description,
                        default_branch: ghRepo.default_branch,
                        last_pushed_at: ghRepo.pushed_at,
                        scanned: false,
                        lastScanDate: null,
                        stats: null,
                    };
                }

                const repoScans = scans.filter((scan) => scan.repo_id === dbRepo.id);
                // Only a completed scan has results to show.
                const latestScan = repoScans.find((scan) => scan.status === 'completed');

                if (!latestScan) {
                    return {
                        id: dbRepo.id,
                        github_repo_id: String(ghRepo.id),
                        owner_username: ghRepo.owner.login,
                        name: ghRepo.name,
                        full_name: ghRepo.full_name,
                        is_private: ghRepo.private,
                        language: ghRepo.language || 'Unknown',
                        stars: ghRepo.stargazers_count,
                        forks: ghRepo.forks_count,
                        watchers: ghRepo.watchers_count,
                        open_issues: ghRepo.open_issues_count,
                        description: ghRepo.description,
                        default_branch: ghRepo.default_branch,
                        last_pushed_at: ghRepo.pushed_at,
                        scanned: false,
                        lastScanDate: null,
                        scanStatus: repoScans[0]?.status,
                        stats: null,
                    };
                }

                // Get stats for this scan
                const [codeSmells, bugs, security, readme, snapshot] = await Promise.all([
                    supabase.from('code_smells').select('*', { count: 'exact', head: true }).eq('repo_scan_id', latestScan.id),
                    supabase.from('bugs').select('*', { count: 'exact', head: true }).eq('repo_scan_id', latestScan.id),
                    supabase.from('security_issues').select('*', { count: 'exact', head: true }).eq('repo_scan_id', latestScan.id),
                    supabase.from('readme_generations').select('id').eq('repo_id', dbRepo.id).limit(1).maybeSingle(),
                    supabase.from('scan_snapshots').select('metrics').eq('repo_scan_id', latestScan.id).order('created_at', { ascending: false }).limit(1).maybeSingle(),
                ]);

                const snapshotSmells = Array.isArray(snapshot.data?.metrics?.findings?.code_smells)
                    ? snapshot.data.metrics.findings.code_smells.length
                    : 0;
                const snapshotBugs = Array.isArray(snapshot.data?.metrics?.findings?.bugs)
                    ? snapshot.data.metrics.findings.bugs.length
                    : 0;
                const snapshotSecurity = Array.isArray(snapshot.data?.metrics?.findings?.security_issues)
                    ? snapshot.data.metrics.findings.security_issues.length
                    : 0;

                const smellCount = (codeSmells.count || 0) > 0 ? (codeSmells.count || 0) : snapshotSmells;
                const bugCount = (bugs.count || 0) > 0 ? (bugs.count || 0) : snapshotBugs;
                const securityCount = (security.count || 0) > 0 ? (security.count || 0) : snapshotSecurity;

                return {
                    id: dbRepo.id,
                    github_repo_id: String(ghRepo.id),
                    owner_username: ghRepo.owner.login,
                    name: ghRepo.name,
                    full_name: ghRepo.full_name,
                    is_private: ghRepo.private,
                    language: ghRepo.language || 'Unknown',
                    stars: ghRepo.stargazers_count,
                    forks: ghRepo.forks_count,
                    watchers: ghRepo.watchers_count,
                    open_issues: ghRepo.open_issues_count,
                    description: ghRepo.description,
                    default_branch: ghRepo.default_branch,
                    last_pushed_at: ghRepo.pushed_at,
                    scanned: true,
                    lastScanDate: latestScan.created_at,
                    scanStatus: repoScans[0].status,
                    stats: {
                        code_smells: smellCount,
                        bugs: bugCount,
                        security_issues: securityCount,
                        has_readme: !!readme.data,
                    },
                };
            })
        );

        return NextResponse.json({ repos: reposWithStats, authMode });
    } catch (error: unknown) {
        console.error('[REPOS API] Unexpected error:', error);
        return NextResponse.json({
            error: 'We could not load your repositories. Please try again.',
            repos: []
        }, { status: 500 });
    }
}
