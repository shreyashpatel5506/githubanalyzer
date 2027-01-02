import { NextResponse } from 'next/server';
import { requirePerson, reviewError } from '@/app/lib/review/access';
import { loadAccount } from '@/app/lib/review/account';

/** Plan, exact dates and what happened in the paid period. */
export async function GET() {
    try {
        const { userId, supabase } = await requirePerson();
        return NextResponse.json(await loadAccount(supabase, userId), { headers: { 'Cache-Control': 'no-store' } });
    } catch (error) {
        return reviewError(error, 'ACCOUNT');
    }
}
