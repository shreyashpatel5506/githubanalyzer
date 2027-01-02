import './network-guard.mjs';
import { vi } from 'vitest';
import { jar } from './cookies';

/** Route handlers read cookies through Next.js, which has no request here. */
vi.mock('next/headers', () => ({
    cookies: async () => ({
        get: (name: string) => (jar.has(name) ? { name, value: jar.get(name)! } : undefined),
        getAll: () => [...jar].map(([name, value]) => ({ name, value })),
        set: (name: string, value: string) => void jar.set(name, value),
    }),
    headers: async () => new Headers(),
}));
