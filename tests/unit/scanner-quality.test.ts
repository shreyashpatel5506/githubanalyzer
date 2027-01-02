import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import type { Smell } from '@/app/lib/scanner/smellDetectors';
import { CASES, type Case } from '../fixtures/scanner-cases';

/** SCANNER_DIR measures another copy of the scanner, such as an earlier version, on the same cases. */
const folder = process.env.SCANNER_DIR || resolve('app/lib/scanner');
const { detectSmells } = await import(/* @vite-ignore */ pathToFileURL(resolve(folder, 'smellDetectors.ts')).href) as typeof import('@/app/lib/scanner/smellDetectors');

type Found = Smell & { needsContext?: boolean };
const reported = ({ rule, code, file = 'a.ts' }: Case) => (detectSmells(code, file).smells as Found[]).filter(({ id }) => id === rule);

export function measure(cases: Case[]) {
    const wrong: string[] = [];
    let found = 0, missed = 0, alarms = 0;
    for (const one of cases) {
        const hits = reported(one);
        const sure = hits.filter(({ needsContext }) => !needsContext);
        if (one.kind === 'bug' || one.kind === 'hard') {
            if (sure.some(({ lineStart }) => lineStart === one.line)) found++;
            else { missed++; wrong.push(`missed: ${one.name}`); }
        } else if (one.kind === 'lookalike' ? hits.length : sure.length) { alarms++; wrong.push(`false alarm: ${one.name}`); }
    }
    return { cases: cases.length, found, missed, alarms, precision: found / Math.max(1, found + alarms), recall: found / Math.max(1, found + missed), wrong };
}

it('finds the labelled logic mistakes without reporting correct code', () => {
    const all = measure(CASES);
    const unseen = measure(CASES.filter((one) => one.unseen));
    console.log(JSON.stringify({ all, unseen }, null, 1));
    if (process.env.SCANNER_DIR) return;
    expect(all.wrong.filter((text) => text.startsWith('false alarm'))).toEqual([]);
    // These stay missed. Listing them keeps the report honest. The first one is shown as "Needs context", because
    // published code also copies a value inside a condition on purpose.
    expect(all.wrong).toEqual(['two variables mixed up', ...CASES.filter(({ kind }) => kind === 'hard').map(({ name }) => name)].map((name) => `missed: ${name}`));
});
