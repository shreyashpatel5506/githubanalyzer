import { execFile } from 'node:child_process';
import dgram from 'node:dgram';
import dns from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { GUARD_LOG } from '../support/network-guard.mjs';

// .invalid and 192.0.2.x are reserved and lead nowhere, so a hole in the guard still reaches nobody.
const HOST = 'guard-check.invalid';
const IP = '192.0.2.1';

it('blocks fetch, https, raw sockets, DNS and UDP, and records the attempts', async () => {
    await expect(fetch(`https://${HOST}/`)).rejects.toMatchObject({ cause: { code: 'ENETBLOCKED' } });
    await expect(fetch(`http://${IP}/`)).rejects.toMatchObject({ cause: { code: 'ENETBLOCKED' } });
    await expect(new Promise((resolve, reject) => https.get(`https://${HOST}/`, resolve).on('error', reject))).rejects.toMatchObject({ code: 'ENETBLOCKED' });
    await expect(new Promise((resolve, reject) => net.connect(443, IP, () => resolve(0)).on('error', reject))).rejects.toMatchObject({ code: 'ENETBLOCKED' });
    await expect(dns.lookup(HOST)).rejects.toMatchObject({ code: 'ENETBLOCKED' });
    const socket = dgram.createSocket('udp4');
    expect(() => socket.send('x', 53, IP)).toThrow('Blocked in tests');
    socket.close();
    expect(readFileSync(GUARD_LOG, 'utf8')).toContain(HOST);
});

it('also protects Node programs started by a test', async () => {
    const code = `fetch('https://${HOST}/').then(() => console.log('REACHED'), (e) => console.log(e.cause.code))`;
    expect((await promisify(execFile)(process.execPath, ['-e', code])).stdout.trim()).toBe('ENETBLOCKED');
});

it('still lets a test reach a server on this computer', async () => {
    const server = createServer((_, res) => res.end('local')).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address() as net.AddressInfo;
    expect(await (await fetch(`http://127.0.0.1:${port}`)).text()).toBe('local');
    server.close();
});
