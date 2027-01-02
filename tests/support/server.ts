/** Test database and fake PayPal for the browser tests. Started by playwright.config.ts. */
import { createServer } from 'node:http';
import { recordBlocked, SINK_PORT } from './network-guard.mjs';
import { createDatabase, startDatabaseServer } from './database';
import { FakeNetwork } from './github';
import { FakePayPal } from './paypal';
import { DATABASE_URL, NETWORK_URL, PAYPAL_URL } from './ports';

await startDatabaseServer(await createDatabase(), Number(new URL(DATABASE_URL).port));
await new FakePayPal().start(Number(new URL(PAYPAL_URL).port));
await new FakeNetwork().start(Number(new URL(NETWORK_URL).port));
// Anything that is not Node and wants to leave this computer ends here.
const sink = createServer((req, res) => { recordBlocked('proxy', req.url); res.writeHead(403).end(); });
sink.on('connect', (req, socket) => { recordBlocked('proxy', req.url); socket.end('HTTP/1.1 403 Blocked in tests\r\n\r\n'); });
sink.listen(SINK_PORT, '127.0.0.1');
console.log('Test backend is ready');
