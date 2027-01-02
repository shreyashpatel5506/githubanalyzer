import './tests/support/network-guard.mjs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
    resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]$/, '') } },
    test: {
        setupFiles: ['tests/support/setup.ts'],
        include: ['tests/{unit,integration}/**/*.test.ts'],
        testTimeout: 20_000,
        hookTimeout: 60_000,
    },
});
