// Sends one signed push message to a Review Agent on this computer, as GitHub would.
// Copy the address and secret from the Agent tab:
//   AGENT_SECRET=... node scripts/agent-simulator.mjs "http://localhost:3000/api/webhooks/github?agent=..." <github repository id> <branch> <commit sha>
import { createHmac } from 'node:crypto';

const [address, repositoryId, branch, sha] = process.argv.slice(2);
const secret = process.env.AGENT_SECRET;
if (!address || !repositoryId || !branch || !sha || !secret) {
    console.error('Usage: AGENT_SECRET=<secret> node scripts/agent-simulator.mjs <address> <github repository id> <branch> <commit sha>');
    process.exit(1);
}
const url = new URL(address);
if (!['localhost', '127.0.0.1'].includes(url.hostname)) {
    console.error('This tool works only with a server on this computer.');
    process.exit(1);
}
const body = JSON.stringify({ ref: `refs/heads/${branch}`, after: sha, deleted: false, repository: { id: Number(repositoryId) || repositoryId } });
const res = await fetch(url, {
    method: 'POST', body,
    headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': 'push', 'X-Hub-Signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}` },
});
console.log(res.status, await res.text());
