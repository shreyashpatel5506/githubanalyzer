import { cookies } from 'next/headers';
import { createClient } from '@/lib/supabase/server';
import { SESSION_COOKIE, verifySession, type SessionUser } from './session-token';

export type { SessionUser };

/**
 * Returns the signed-in user from a verified source only: our signed session
 * cookie, or the Supabase session (which keeps users signed in who logged in
 * before signed cookies existed). Request headers are never an identity.
 */
export async function getSessionUser(): Promise<SessionUser | null> {
    const cookieStore = await cookies();
    const session = verifySession(cookieStore.get(SESSION_COOKIE)?.value);
    if (session) return session;

    const hasSupabaseSession = cookieStore.getAll().some(({ name }) => /^sb-.+-auth-token/.test(name));
    if (!hasSupabaseSession) return null;

    try {
        const supabase = await createClient();
        const { data, error } = await supabase.auth.getUser();
        if (error || !data.user) return null;
        const { id, email, user_metadata: meta } = data.user;
        return {
            userId: id,
            email: email || undefined,
            fullName: meta?.full_name || meta?.user_name || undefined,
            avatarUrl: meta?.avatar_url || undefined,
        };
    } catch {
        return null;
    }
}
