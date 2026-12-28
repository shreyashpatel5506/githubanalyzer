import { NextResponse } from "next/server";
import { getGitHubTokenForCurrentUser } from "@/app/lib/github-server";

/* ================== CONSTANTS ================== */
const GITHUB_API = "https://api.github.com";
const GITHUB_GRAPHQL = "https://api.github.com/graphql";
const GITHUB_API_VERSION = "2022-11-28";
const REPOS_PER_PAGE = 100;
const MAX_REPOS_TO_FETCH = 100;

/** The fields of GitHub's REST answers that are used here. */
type GitHubRepo = {
    id: number; name: string; description: string | null; language: string | null; topics?: string[];
    stargazers_count: number; forks_count: number; fork: boolean; archived: boolean; disabled: boolean;
    pushed_at: string; updated_at: string;
};
type GitHubProfile = {
    id: number; login: string; name: string | null; bio: string | null; avatar_url: string; html_url: string;
    followers: number; following: number; public_repos: number; created_at: string; location: string | null; blog: string | null;
};

/* ================== HEADERS ================== */

const publicHeaders = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": GITHUB_API_VERSION,
    "User-Agent": "claritycode",
};

// ✅ AUTH (OPTIONAL)
function getAuthHeaders(token: string | null) {
    if (!token) return publicHeaders;
    return {
        ...publicHeaders,
        Authorization: `Bearer ${token}`,
    };
}

/* ================== HELPERS ================== */

function validateUsername(username: unknown) {
    if (!username || typeof username !== "string") {
        return { valid: false, error: "Username is required" };
    }

    const sanitized = username.trim().toLowerCase();

    if (sanitized.length === 0 || sanitized.length > 39) {
        return { valid: false, error: "Invalid username format" };
    }

    if (!/^[a-z0-9-]+$/.test(sanitized)) {
        return { valid: false, error: "Username contains invalid characters" };
    }

    return { valid: true, username: sanitized };
}

async function handleGitHubResponse(res: Response, context: string) {
    if (res.status === 404) {
        return { error: true, status: 404, message: "User not found" };
    }

    if (res.status === 403 || res.status === 429) {
        return {
            error: true,
            status: 429,
            message: "GitHub is limiting requests right now. Sign in with GitHub or try again in a few minutes.",
        };
    }

    if (!res.ok) {
        console.error(`[GITHUB] ${context}: ${res.status}`);
        return { error: true, status: 502, message: "GitHub could not be reached. Please try again." };
    }

    const data = await res.json();
    return { error: false, data };
}

/* ================== GRAPHQL (AUTH ONLY) ================== */

async function fetchExactContributions(username: string, headers: HeadersInit) {
    const fromDate = new Date(
        Date.now() - 90 * 24 * 60 * 60 * 1000,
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

/* ================== FETCH REPOS ================== */

async function fetchAllRepos({ username, headers }: { username: string; headers: HeadersInit }) {
    const repos: GitHubRepo[] = [];
    let page = 1;

    const baseUrl = `${GITHUB_API}/users/${username}/repos?visibility=public`;

    while (repos.length < MAX_REPOS_TO_FETCH) {
        const res = await fetch(
            `${baseUrl}&per_page=${REPOS_PER_PAGE}&page=${page}&sort=updated`,
            { headers },
        );

        const result = await handleGitHubResponse(res, "Failed to fetch repos");
        if (result.error || !Array.isArray(result.data) || result.data.length === 0) break;

        repos.push(...result.data);
        page++;

        // Safety break if less than per_page returned
        if (result.data.length < REPOS_PER_PAGE) break;
    }

    return repos.slice(0, MAX_REPOS_TO_FETCH);
}

/** Total items of a per_page=1 list: the last page number, or the items on the only page. */
async function countItems(url: string, headers: HeadersInit): Promise<number> {
    const res = await fetch(url, { headers });
    if (!res.ok) return 0;
    const lastPage = res.headers.get("link")?.match(/[?&]page=(\d+)[^>]*>; rel="last"/);
    if (lastPage) return parseInt(lastPage[1], 10);
    const items = await res.json();
    return Array.isArray(items) ? items.length : 0;
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** Commits of the last 90 days, the same period signed-in users get. */
async function estimateCommits(username: string, repos: GitHubRepo[], headers: HeadersInit) {
    const since = new Date(Date.now() - ACTIVE_DAYS_THRESHOLD * 86400000).toISOString();
    return sum(await Promise.all(repos.slice(0, 10).map((repo) =>
        countItems(`${GITHUB_API}/repos/${username}/${repo.name}/commits?author=${username}&since=${since}&per_page=1`, headers))));
}

async function estimatePRBreakdown(username: string, repos: GitHubRepo[], headers: HeadersInit) {
    const top = repos.slice(0, 10);
    const [open, merged] = await Promise.all([
        Promise.all(top.map((repo) =>
            countItems(`${GITHUB_API}/repos/${username}/${repo.name}/pulls?state=open&per_page=1`, headers))),
        Promise.all(top.map(async (repo) => {
            const res = await fetch(`${GITHUB_API}/repos/${username}/${repo.name}/pulls?state=closed&per_page=30`, { headers });
            const pulls = res.ok ? await res.json() : [];
            return Array.isArray(pulls) ? pulls.filter((pull) => pull.merged_at).length : 0;
        })),
    ]);
    return { open: sum(open), merged: sum(merged), total: sum(open) + sum(merged) };
}

/* ================== NORMALIZERS ================== */

const ACTIVE_DAYS_THRESHOLD = 90;

function isRepoActive(repo: GitHubRepo) {
    if (repo.archived || repo.disabled) return false;
    const lastPush = new Date(repo.pushed_at).getTime();
    const cutoff = Date.now() - ACTIVE_DAYS_THRESHOLD * 86400000;
    return lastPush >= cutoff;
}

function normalizeProfile(p: GitHubProfile) {
    return {
        id: p.id,
        username: p.login,
        name: p.name,
        bio: p.bio,
        avatarUrl: p.avatar_url,
        followers: p.followers,
        following: p.following,
        publicRepos: p.public_repos,
        profileUrl: p.html_url,
        createdAt: p.created_at,
        location: p.location,
        blog: p.blog,
    };
}

function normalizeRepos(repos: GitHubRepo[]) {
    return repos
        .filter((r) => !r.fork)
        .map((r) => ({
            id: r.id,
            name: r.name,
            description: r.description,
            stars: r.stargazers_count,
            forks: r.forks_count,
            language: r.language,
            topics: r.topics || [],
            archived: r.archived,
            pushedAt: r.pushed_at,
            updatedAt: r.updated_at,
            isActive: isRepoActive(r),
        }));
}

/* ================== API HANDLER ================== */

export async function POST(req: Request) {
    try {
        const { username, accessToken } = await req.json();

        const validation = validateUsername(username);
        if (!validation.valid) {
            return NextResponse.json({ error: validation.error }, { status: 400 });
        }

        const cleanUsername = validation.username!;

        // "session" means: use the GitHub token of the signed-in user. Guests can
        // share an optional server token, which raises GitHub's hourly limit.
        let token = accessToken === "session" ? (await getGitHubTokenForCurrentUser()).token : null;
        token ||= process.env.GITHUB_TOKEN || null;

        const fetchProfile = () =>
            fetch(`${GITHUB_API}/users/${cleanUsername}`, { headers: getAuthHeaders(token) });
        let profileRes = await fetchProfile();
        if (profileRes.status === 401 && token) {
            // The saved token was revoked. Public data still works without it.
            token = null;
            profileRes = await fetchProfile();
        }

        const profileResult = await handleGitHubResponse(
            profileRes,
            "Profile fetch failed",
        );

        if (profileResult.error) {
            return NextResponse.json(
                { error: profileResult.message },
                { status: profileResult.status as number },
            );
        }

        const authHeaders = getAuthHeaders(token);
        const repos = await fetchAllRepos({
            username: cleanUsername,
            headers: authHeaders,
        });
        const normalizedRepos = normalizeRepos(repos);

        let totalPR = 0;
        let openPR = 0;
        let mergedPR = 0;
        let graphStats;

        if (token) {
            const [totalPRRes, mergedPRRes, openPRRes, graphStatsRaw] =
                await Promise.all([
                    fetch(
                        `${GITHUB_API}/search/issues?q=author:${cleanUsername}+type:pr&per_page=1`,
                        { headers: authHeaders },
                    ),
                    fetch(
                        `${GITHUB_API}/search/issues?q=author:${cleanUsername}+type:pr+is:merged&per_page=1`,
                        { headers: authHeaders },
                    ),
                    fetch(
                        `${GITHUB_API}/search/issues?q=author:${cleanUsername}+type:pr+is:open&per_page=1`,
                        { headers: authHeaders },
                    ),
                    fetchExactContributions(cleanUsername, authHeaders),
                ]);

            totalPR = totalPRRes.ok ? (await totalPRRes.json()).total_count : 0;
            mergedPR = mergedPRRes.ok ? (await mergedPRRes.json()).total_count : 0;
            openPR = openPRRes.ok ? (await openPRRes.json()).total_count : 0;

            graphStats = graphStatsRaw ?? {
                totalCommitContributions: 0,
                totalPullRequestContributions: 0,
                totalIssueContributions: 0,
            };
        } else {
            const prEstimate = await estimatePRBreakdown(cleanUsername, repos, authHeaders);
            const commitEstimate = await estimateCommits(cleanUsername, repos, authHeaders);

            totalPR = prEstimate.total;
            openPR = prEstimate.open;
            mergedPR = prEstimate.merged;

            graphStats = {
                totalCommitContributions: commitEstimate,
                totalPullRequestContributions: totalPR,
                totalIssueContributions: 0,
            };
        }

        return NextResponse.json({
            profile: normalizeProfile(profileResult.data),
            repos: normalizedRepos,
            pullRequests: {
                total: totalPR,
                open: openPR,
                merged: mergedPR,
                closed: Math.max(0, totalPR - openPR - mergedPR),
            },
            recentActivity: {
                commits: graphStats.totalCommitContributions,
                pullRequests: graphStats.totalPullRequestContributions || totalPR, // Fallback if 0
                issues: graphStats.totalIssueContributions,
                activeRepositories: normalizedRepos.filter((r) => r.isActive).length,
            },
            authMode: token ? "authenticated" : "guest",
        });
    } catch (err) {
        console.error(err);
        return NextResponse.json(
            { error: "Internal server error" },
            { status: 500 },
        );
    }
}
