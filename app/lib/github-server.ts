import { Octokit } from 'octokit';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createAdminClient } from '@/app/lib/supabase';
import { getSessionUser } from '@/app/lib/auth-server';
import { decryptToken } from '@/app/lib/token-crypto';
import { createClient } from '@/lib/supabase/server';

/** The saved GitHub token of one person. Also used by background work, which has no session. */
export async function readGitHubToken(supabase: SupabaseClient, userId: string): Promise<string | null> {
  const { data: identity } = await supabase
    .from('github_identities')
    .select('access_token')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return decryptToken(identity?.access_token);
}

export async function getGitHubTokenForCurrentUser() {
  const sessionUser = await getSessionUser();
  const userId = sessionUser?.userId || null;

  if (!userId) {
    return { userId: null, token: null, error: 'Unauthorized' as const };
  }

  const admin = createAdminClient();

  let token = await readGitHubToken(admin, userId);

  if (!token) {
    try {
      const supabase = await createClient();
      const { data: sessionData } = await supabase.auth.getSession();
      token = sessionData.session?.provider_token || null;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      console.warn(`[GitHub] Failed to get session token: ${message}`);
      token = null;
    }
  }

  if (!token) {
    return {
      userId,
      token: null,
      error: 'GitHub account not connected. Please sign in with GitHub OAuth.' as const,
    };
  }

  return { userId, token, error: null as null };
}

/**
 * GitHub limits each user. Octokit would otherwise put the writes of all users of this server into one queue,
 * with up to three seconds between two of them.
 */
export function octokitFor(auth: string, userId: string) {
  const retryOnce = (_seconds: number, _options: object, _octokit: unknown, retryCount: number) => retryCount === 0;
  return new Octokit({ auth, throttle: { id: userId, onRateLimit: retryOnce, onSecondaryRateLimit: retryOnce } });
}

export async function getOctokitForCurrentUser() {
  const tokenResult = await getGitHubTokenForCurrentUser();

  if (!tokenResult.userId) {
    return {
      ok: false as const,
      status: 401,
      error: tokenResult.error || 'Unauthorized',
      userId: null,
      octokit: null,
      token: null,
    };
  }

  if (!tokenResult.token) {
    return {
      ok: false as const,
      // Not 403: the pages read 403 as "upgrade your plan".
      status: 401,
      error: tokenResult.error || 'GitHub token unavailable',
      userId: tokenResult.userId,
      octokit: null,
      token: null,
    };
  }

  return {
    ok: true as const,
    status: 200,
    error: null,
    userId: tokenResult.userId,
    token: tokenResult.token,
    octokit: octokitFor(tokenResult.token, tokenResult.userId),
  };
}
