import { NextResponse } from 'next/server';
import { requirePerson, reviewError } from '@/app/lib/review/access';

/** Is a GitHub access key saved for this person? */
export async function GET() {
    try {
        const { userId, supabase } = await requirePerson();
        const { data, error } = await supabase.from('github_identities').select('username, scope').eq('user_id', userId).order('created_at', { ascending: false }).limit(1).maybeSingle();
        if (error) throw new Error(error.message);
        return NextResponse.json({ connected: !!data, username: data?.username ?? null, scope: data?.scope ?? null });
    } catch (error) {
        return reviewError(error, 'GITHUB');
    }
}

/** Deletes the saved key and stops background work, so ClarityCode can no longer read or write on GitHub. */
export async function DELETE() {
    try {
        const { userId, supabase } = await requirePerson();
        const { error: agentError } = await supabase.from('review_agents').update({ status: 'disconnected', status_reason: 'github_disconnected' }).eq('user_id', userId).neq('status', 'disconnected');
        if (agentError) throw new Error(agentError.message);
        const { error } = await supabase.from('github_identities').delete().eq('user_id', userId);
        if (error) throw new Error(error.message);
        return NextResponse.json({ connected: false });
    } catch (error) {
        return reviewError(error, 'GITHUB');
    }
}
