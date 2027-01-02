import { NextResponse } from 'next/server';
import { createAdminClient } from '@/app/lib/supabase';

/** Adds one to today's number of finished samples. Off unless MEASURE_ENABLED=true. Stores no address, cookie or account. */
export async function POST(req: Request) {
    const { name } = await req.json().catch(() => ({}));
    if (process.env.MEASURE_ENABLED !== 'true' || name !== 'sample_finished') return new NextResponse(null, { status: 204 });
    const { error } = await createAdminClient().rpc('count_today', { p_name: name });
    if (error) console.error('[MEASURE]', error.message);
    return new NextResponse(null, { status: 204 });
}
