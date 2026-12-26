import type { SupabaseClient } from '@supabase/supabase-js';
import type { SessionUser } from './session-token';

const UNIQUE_VIOLATION = '23505';

export type ProfileRow = {
    id: string;
    email: string | null;
    full_name: string | null;
    avatar_url: string | null;
    subscription_plan: string | null;
};

/**
 * Returns the user's profile and creates it when missing. Plans, payments and
 * GitHub tokens all reference this row, so failures throw and are never ignored.
 */
export async function ensureProfile(user: SessionUser, supabase: SupabaseClient): Promise<ProfileRow> {
    const read = async () => {
        const { data, error } = await supabase.from('profiles').select('*').eq('id', user.userId).maybeSingle();
        if (error) throw new Error(`Profile read failed: ${error.message}`);
        return data as ProfileRow | null;
    };

    const existing = await read();
    if (existing) return existing;

    const placeholder = `${user.userId}@placeholder.local`;
    const row = {
        id: user.userId,
        email: user.email || placeholder,
        full_name: user.fullName || user.email?.split('@')[0] || 'User',
        avatar_url: user.avatarUrl || null,
        last_login_at: new Date().toISOString(),
        subscription_plan: 'free',
    };

    let { error } = await supabase.from('profiles').insert(row);
    if (error?.code === UNIQUE_VIOLATION) {
        // Either a parallel request created it, or an older account holds this email.
        const concurrent = await read();
        if (concurrent) return concurrent;
        ({ error } = await supabase.from('profiles').insert({ ...row, email: placeholder }));
    }
    if (error && error.code !== UNIQUE_VIOLATION) {
        throw new Error(`Profile creation failed: ${error.message}`);
    }

    const created = await read();
    if (!created) throw new Error('Profile creation failed');
    return created;
}
