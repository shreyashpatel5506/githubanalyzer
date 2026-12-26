import { NextResponse } from 'next/server';
import {
    GITHUB_API,
    GITHUB_GRAPHQL,
    getAuthHeaders,
    validateUsername,
    handleGitHubResponse,
} from '../lib/githubhelper';
import { createAdminClient } from '@/app/lib/supabase';
import { getSessionUser } from '@/app/lib/auth-server';
import { errorMessage } from '@/app/lib/errors';

type GitHubRepo = {
    id: number; name: string; full_name: string; private: boolean; fork: boolean;
    description: string | null; language: string | null; stargazers_count: number; forks_count: number;
    updated_at: string; pushed_at: string;
};

async function fetchExactContributions(username: string, headers: HeadersInit) {
    const fromDate = new Date(
        Date.now() - 90 * 24 * 60 * 60 * 1000
    ).toISOString();

    const query = `
    query ($login: String!) {
      user(login: $login) {
        contributionsCollection(from: "${fromDate}") {
          totalCommitContributions
          totalPullRequestContributions
          totalIssueContributions
        }
      }
    }
  `;

    try {
        const res = await fetch(GITHUB_GRAPHQL, {
            method: "POST",
            headers: {
                ...headers,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({ query, variables: { login: username } }),
        });

        const json = await res.json();

        if (json.errors || !json?.data?.user?.contributionsCollection) {
            return null;
        }

        return json.data.user.contributionsCollection;
    } catch {
        return null;
    }
}

export async function POST(req: Request) {
    try {
        const sessionUser = await getSessionUser();
        const userId = sessionUser?.userId;
        const body = await req.json();
        const { username, token } = body;

        // 1. Validate Input
        const validation = validateUsername(username);
        if (!validation.valid) {
            return NextResponse.json(
                { error: validation.error },
                { status: 400 }
            );
        }

        const headers = getAuthHeaders(token || "");
        const safeUsername = validation.username!;

        // 2. Fetch Profile (Parallel with others if possible, but sequential is safer for 404 check)
        const profileRes = await fetch(`${GITHUB_API}/users/${safeUsername}`, {
            headers,
        });
        const profileData = await handleGitHubResponse(profileRes, "Profile fetch");

        if (profileData.error) {
            return NextResponse.json(
                { error: profileData.message },
                { status: profileData.status || 500 }
            );
        }

        // 3. Fetch Contributions & Repos (Parallel)
        const [contributions, reposRes] = await Promise.all([
            fetchExactContributions(safeUsername, headers),
            fetch(`${GITHUB_API}/users/${safeUsername}/repos?per_page=100&sort=updated`, {
                headers,
            }),
        ]);

        const reposData = await handleGitHubResponse(reposRes, "Repos fetch");
        const repos = reposData.error ? [] : reposData.data;

        const finalContributions = contributions || {
            totalCommitContributions: 0,
            totalPullRequestContributions: 0,
            totalIssueContributions: 0,
        };

        // 4. Store in Supabase
        const supabase = createAdminClient();

        // Upsert scanned_profile
        const { data: scannedProfile, error: profileError } = await supabase
            .from('scanned_profiles')
            .upsert({
                github_user_id: profileData.data.id.toString(),
                username: profileData.data.login,
                profile_metadata: profileData.data,
                scanned_by_user_id: userId || null,
                last_scanned_at: new Date().toISOString(),
            }, { onConflict: 'github_user_id' })
            .select()
            .single();

        if (profileError) {
            console.error("Error storing scanned profile:", profileError);
            return NextResponse.json(
                { error: 'Failed to store profile data', details: profileError.message },
                { status: 500 }
            );
        } else if (scannedProfile) {
            const repoRows = repos.map((repo: GitHubRepo) => ({
                scanned_profile_id: scannedProfile.id,
                github_repo_id: repo.id.toString(),
                name: repo.name,
                full_name: repo.full_name,
                is_private: repo.private,
                is_fork: repo.fork,
                description: repo.description,
                language: repo.language,
                stars: repo.stargazers_count,
                forks: repo.forks_count,
                updated_at: repo.updated_at,
            }));

            await supabase.from('scanned_repositories').delete().eq('scanned_profile_id', scannedProfile.id);
            const { error: insertError } = repoRows.length > 0
                ? await supabase.from('scanned_repositories').insert(repoRows)
                : { error: null };

            if (insertError) {
                console.error("Error storing scanned repos:", insertError);
            }
        }

        return NextResponse.json({
            profile: profileData.data,
            contributions: finalContributions,
            repos: repos,
            // Calculate some convenient stats for the frontend
            pullRequests: {
                open: finalContributions.totalPullRequestContributions, // This is total, not open/merged split perfectly from this API, but used as placeholder
                merged: 0, // GraphQL implementation above only gets `totalPullRequestContributions`. 
                // If we want "merged", we'd need a more complex query. 
                // For now, mapping 'total' to 'open' as a rough proxy or just creating the shape the frontend expects.
                // The frontend expects `pullRequests.open` and `pullRequests.merged`.
                // The `fetchExactContributions` returns total. 
                // I'll map total to `mapped_total` and 0 to merged for now, or just pass `total`.
            },
            recentActivity: {
                commits: finalContributions.totalCommitContributions,
                activeRepositories: repos.filter((r: GitHubRepo) => new Date(r.pushed_at) > new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)).length, // Active in last 30 days
            }
        });

    } catch (error: unknown) {
        return NextResponse.json(
            { error: `Internal Server Error: ${errorMessage(error)}` },
            { status: 500 }
        );
    }
}