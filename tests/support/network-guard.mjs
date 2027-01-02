/**
 * Refuses every connection that leaves this computer, and writes down each attempt.
 * Importing this file protects the current process and every Node process it starts.
 * It works below fetch, node:https and every library, at the socket and DNS level.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import dgram from 'node:dgram';
import dns from 'node:dns';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const GUARD_LOG = process.env.NETWORK_GUARD_LOG || resolve('node_modules/.cache/network-guard.log');
// Paths start at the project folder, because Playwright loads this file as CommonJS, which has no import.meta.
const SELF = pathToFileURL(resolve('tests/support/network-guard.mjs')).href;
/** Programs that are not Node (such as the Next.js compiler) are sent to this local address, which refuses them. */
export const SINK_PORT = 54393;

const isLocal = (host) => !host || /^(localhost|127(\.\d+){3}|\[?::1\]?|\[?::ffff:127(\.\d+){3}\]?|0\.0\.0\.0|\[?::\]?)$/i.test(String(host));

export function recordBlocked(kind, host) {
    mkdirSync(dirname(GUARD_LOG), { recursive: true });
    appendFileSync(GUARD_LOG, `${new Date().toISOString()} ${process.pid} ${kind} ${host}\n`);
}
function refusal(kind, host) {
    recordBlocked(kind, host);
    return Object.assign(new Error(`Blocked in tests: ${host}`), { code: 'ENETBLOCKED' });
}

const installed = Symbol.for('claritycode.network-guard');
if (!globalThis[installed]) {
    globalThis[installed] = true;

    const connect = net.Socket.prototype.connect;
    net.Socket.prototype.connect = function guarded(...args) {
        const first = Array.isArray(args[0]) ? args[0][0] : args[0];
        const isPipe = typeof first === 'string' ? Number.isNaN(Number(first)) : Boolean(first?.path && !first.port);
        const host = first && typeof first === 'object' ? first.host : typeof args[1] === 'string' ? args[1] : undefined;
        if (!isPipe && !isLocal(host)) {
            const error = refusal('tcp', host);
            process.nextTick(() => this.destroy(error));
            return this;
        }
        return connect.apply(this, args);
    };

    const guardCallback = (owner, name) => {
        const original = owner[name];
        owner[name] = function guarded(host, ...rest) {
            if (isLocal(host)) return original.call(this, host, ...rest);
            const error = refusal(`dns.${name}`, host);
            process.nextTick(rest.at(-1), error);
        };
    };
    const guardPromise = (owner, name) => {
        const original = owner[name];
        owner[name] = function guarded(host, ...rest) {
            return isLocal(host) ? original.call(this, host, ...rest) : Promise.reject(refusal(`dns.${name}`, host));
        };
    };
    for (const name of ['lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveTxt', 'resolveMx', 'resolveSrv', 'resolveCname']) {
        guardCallback(dns, name);
        guardPromise(dns.promises, name);
    }

    const send = dgram.Socket.prototype.send;
    dgram.Socket.prototype.send = function guarded(...args) {
        const host = args.slice(1).find((value) => typeof value === 'string');
        if (!isLocal(host)) throw refusal('udp', host);
        return send.apply(this, args);
    };
    syncBuiltinESMExports();

    const flag = `--import ${SELF}`;
    if (!process.env.NODE_OPTIONS?.includes('network-guard.mjs')) process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ''} ${flag}`.trim();
    const sink = `http://127.0.0.1:${SINK_PORT}`;
    Object.assign(process.env, {
        HTTP_PROXY: sink, HTTPS_PROXY: sink, http_proxy: sink, https_proxy: sink,
        NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: 'localhost,127.0.0.1,::1', NEXT_TELEMETRY_DISABLED: '1',
    });
}
