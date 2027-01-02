import { after } from 'next/server';
import { appUrl } from '../app-url';
import { workerToken } from '../session-token';

/** Starts the worker after the answer was sent. If this is lost, the job stays saved and the next visit or push picks it up. */
export function startAgent(req: Request, agentId: string): void {
    const url = `${appUrl(req)}/api/workers/agent`;
    after(async () => {
        try {
            const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${workerToken()}` }, body: JSON.stringify({ agentId }) });
            if (!res.ok) throw new Error(`Worker answered ${res.status}`);
        } catch (error) {
            console.error('[AGENT] Worker could not be started:', error instanceof Error ? error.message : 'unknown');
        }
    });
}
