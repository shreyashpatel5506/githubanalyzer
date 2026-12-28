import type { Octokit } from 'octokit';

type PullRequestCounts = { open: number; closed: number; merged: number };
type Answer = { repository: Record<keyof PullRequestCounts, { totalCount: number }> | null };

/** Counts every pull request of a repository. Falls back to the ones already loaded. */
export async function countPullRequests(
  octokit: Octokit, owner: string, repo: string, loaded: Array<{ state: string; merged_at: string | null }>
): Promise<PullRequestCounts> {
  try {
    const { repository } = await octokit.graphql<Answer>(
      `query ($owner: String!, $repo: String!) {
        repository(owner: $owner, name: $repo) {
          open: pullRequests(states: OPEN) { totalCount }
          closed: pullRequests(states: CLOSED) { totalCount }
          merged: pullRequests(states: MERGED) { totalCount }
        }
      }`,
      { owner, repo }
    );
    if (repository) {
      return { open: repository.open.totalCount, closed: repository.closed.totalCount, merged: repository.merged.totalCount };
    }
  } catch (error) {
    console.warn('[DETAILS API] Pull requests could not be counted:', error instanceof Error ? error.message : error);
  }
  return {
    open: loaded.filter(({ state }) => state === 'open').length,
    closed: loaded.filter(({ state, merged_at }) => state === 'closed' && !merged_at).length,
    merged: loaded.filter(({ merged_at }) => merged_at).length,
  };
}
