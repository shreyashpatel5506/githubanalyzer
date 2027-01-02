import { NextResponse } from 'next/server';
import { agentEnabled, loadAgent, receiveDelivery, validSignature } from '@/app/lib/review/agent';
import { startAgent } from '@/app/lib/review/start-agent';
import { createAdminClient } from '@/app/lib/supabase';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_BYTES = 5_000_000;
const refused = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

/** Messages from GitHub for one Review Agent. Saves the push, answers at once, and keeps nothing else of the message. */
export async function POST(req: Request) {
    if (!agentEnabled()) return NextResponse.json({ error: 'Not available' }, { status: 404 });
    const id = new URL(req.url).searchParams.get('agent') ?? '';
    const body = await req.text();
    // Checked before the database is asked, so unsigned requests cost nothing.
    if (!UUID.test(id) || body.length > MAX_BYTES || !validSignature(id, body, req.headers.get('x-hub-signature-256'))) return refused();
    try {
        const supabase = createAdminClient();
        const agent = await loadAgent(supabase, { id });
        if (!agent || agent.status === 'disconnected') return NextResponse.json({ error: 'This agent is disconnected' }, { status: 410 });
        let payload;
        try { payload = JSON.parse(body); } catch { return NextResponse.json({ error: 'Send JSON' }, { status: 400 }); }
        const work = await receiveDelivery(supabase, agent, req.headers.get('x-github-event') ?? '', payload ?? {});
        if (work) startAgent(req, agent.id);
        return NextResponse.json({ queued: work }, { status: 202 });
    } catch (error) {
        // GitHub shows a failed delivery, and a person can send it again there.
        console.error('[GITHUB WEBHOOK]', error instanceof Error ? error.message : 'unknown');
        return NextResponse.json({ error: 'Not saved' }, { status: 500 });
    }
}
