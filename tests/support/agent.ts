import { createHmac } from 'node:crypto';
import { vi } from 'vitest';
import { GET as agentGet, POST as agentPost } from '@/app/api/repos/[owner]/[repo]/review/agent/route';
import { POST as webhook } from '@/app/api/webhooks/github/route';
import { runAgent, webhookSecret } from '@/app/lib/review/agent';
import type { AgentState } from '@/app/api/repos/[owner]/[repo]/review/agent/route';
import { createAdminClient } from '@/app/lib/supabase';
import { at, get, json, network } from './fix-pr';
import { ALICE, post, rows } from './harness';

/** The worker is started with fetch after an answer. Tests start it themselves, so its start is ignored here. */
export const act = (action: string, extra: object = {}) => json(agentPost(post('/x', { action, ...extra }), at('shop'))) as Promise<AgentState & { status: number; code?: string; error?: string; result?: { prUrl?: string; alreadyExisted?: boolean } }>;
export const state = () => json(agentGet(get(), at('shop'))) as Promise<AgentState & { status: number }>;
export const agentRow = async (user = ALICE) => (await rows<{ id: string; status: string; status_reason: string | null }>('SELECT * FROM review_agents WHERE user_id = $1', [user]))[0];
export const jobs = () => rows<{ id: string; status: string; outcome: string | null; head_sha: string; attempts: number; decision: string | null; scan_id: string | null }>('SELECT * FROM agent_jobs ORDER BY created_at, id');
export const work = async () => runAgent(createAdminClient(), (await agentRow()).id);

export async function deliver(sha: string, { ref = 'refs/heads/main', repository = 'shop', event = 'push', secret, agentId }: { ref?: string; repository?: string; event?: string; secret?: string; agentId?: string } = {}) {
    const id = agentId ?? (await agentRow()).id;
    const body = JSON.stringify({ ref, after: sha, deleted: false, repository: { id: repository } });
    const signature = `sha256=${createHmac('sha256', secret ?? webhookSecret(id)).update(body).digest('hex')}`;
    return json(webhook(post(`/api/webhooks/github?agent=${id}`, body, { 'x-github-event': event, 'x-hub-signature-256': signature })));
}

export const LAST = "export function last(items: string[]) {\n  return items[items.length];\n}\n";
/** A push that brings one sure bug. */
export const pushBug = (file = 'src/last.ts') => network.push('fixture/shop', { [file]: LAST });

export async function activate(mode: 'review' | 'prepare' = 'prepare') {
    const answer = await act('activate', { branch: 'main', mode });
    if (answer.status !== 200) throw new Error(`The agent was not turned on: ${answer.error}`);
    await work();
    return answer;
}
export const turnOn = () => { process.env.REVIEW_AGENT_ENABLED = 'true'; vi.stubEnv('REVIEW_AGENT_ENABLED', 'true'); };
