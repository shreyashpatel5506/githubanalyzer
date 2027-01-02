/**
 * Loaded before the test server: sends GitHub and AI calls to the local fakes, and blocks every other outside address.
 * Libraries use either fetch or node:https, so both are covered.
 */
import './network-guard.mjs';
import https from 'node:https';
import { syncBuiltinESMExports } from 'node:module';

const target = process.env.FAKE_NETWORK_URL;
const real = globalThis.fetch;
if (target) {
    const refuse = (host) => new Error(`Blocked in tests: ${host}`);
    // Only real services use https here, the fakes use http.
    https.request = https.get = (options) => { throw refuse(options?.hostname || options?.host || String(options)); };
    syncBuiltinESMExports();
    globalThis.fetch = (input, init) => {
        const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
        if (['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return real(input, init);
        if (url.hostname !== 'api.github.com') return Promise.reject(refuse(url.hostname));
        const next = `${target}/github${url.pathname}${url.search}`;
        return real(typeof input === 'string' || input instanceof URL ? next : new Request(next, input), init);
    };
}
