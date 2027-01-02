import { NextResponse } from 'next/server';
import { runAgent } from '@/app/lib/review/agent';
import { safeEqual, workerToken } from '@/app/lib/session-token';
import { createAdminClient } from '@/app/lib/supabase';

/** Seconds. The longest run Vercel allows on the Hobby plan. Must stay below the lease in review/agent.ts. */
export const maxDuration = 300;

export async function POST(req: Request) {
    if (!safeEqual(req.headers.get('authorization') || '', `Bearer ${workerToken()}`)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const { agentId } = await req.json().catch(() => ({}));
    if (typeof agentId !== 'string') return NextResponse.json({ error: 'Agent ID required' }, { status: 400 });
    return NextResponse.json({ reviews: await runAgent(createAdminClient(), agentId) });
}
