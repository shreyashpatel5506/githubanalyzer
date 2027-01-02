import { describe, expect, it } from 'vitest';
import { placesIn } from '@/app/lib/review/identity';
import { matchFindings, type Located, type Tracked } from '@/app/lib/review/match';
import { detectSmells } from '@/app/lib/scanner/smellDetectors';

type Files = Record<string, string>;
const PARSE = (name: string) => `export function ${name}(text: string) {\n  try {\n    return JSON.parse(text);\n  } catch (error) {}\n  return null;\n}\n`;

function locate(files: Files): Located[] {
    return Object.entries(files).flatMap(([file, content]) => {
        const place = placesIn(content, file);
        return detectSmells(content, file).smells.map(({ id, lineStart, lineEnd }) => ({ rule: id, file, line: lineStart, ...place(id, lineStart, lineEnd) }));
    });
}
const view = (files: Files, read = Object.keys(files)) => ({ read: Object.fromEntries(read.map((file) => [file, 'sha'])), all: new Set(Object.keys(files)) });
const track = (files: Files): Tracked[] => locate(files).map((one, index) => ({ ...one, id: `t${index}`, file_path: one.file, status: 'open' }));
function compare(before: Files, after: Files, { read, sameRules = true }: { read?: string[]; sameRules?: boolean } = {}) {
    return matchFindings(track(before), locate(after), view(after, read), view(before), sameRules);
}
const matched = (id: string) => ({ trackId: id, state: 'open', unclear: false });
const fresh = (state: string) => ({ trackId: null, state, unclear: false });

describe('the same problem keeps its identity', () => {
    it('when lines move and spaces change', () => {
        const before = { 'a.ts': PARSE('one') };
        expect(compare(before, { 'a.ts': `// note\n\n${PARSE('zero').replace('catch (error) {}', 'catch { return 0; }')}\n${PARSE('one').replace('  } catch', '    }  catch')}` }))
            .toEqual({ matches: [matched('t0')], missing: [] });
    });
    it('when two functions with the same mistake change places', () => {
        const before = { 'a.ts': PARSE('one') + PARSE('two') };
        expect(compare(before, { 'a.ts': PARSE('two') + PARSE('one') }).matches).toEqual([matched('t1'), matched('t0')]);
    });
    it('when the file is renamed', () => {
        expect(compare({ 'a.ts': PARSE('one') }, { 'b/a.ts': PARSE('one') })).toEqual({ matches: [matched('t0')], missing: [] });
    });
    it('but not when the file was copied', () => {
        expect(compare({ 'a.ts': PARSE('one') }, { 'a.ts': PARSE('one'), 'b.ts': PARSE('one') }).matches).toEqual([matched('t0'), fresh('new')]);
    });
});

describe('what is not proven is not claimed', () => {
    it('a renamed file with two possible targets', () => {
        const result = compare({ 'a.ts': PARSE('one') }, { 'b.ts': PARSE('one'), 'c.ts': PARSE('one') });
        expect(result.matches).toEqual([fresh('new'), fresh('new')]);
        expect(result.missing).toEqual([{ id: 't0', status: 'not_detected' }]);
    });
    it('one of several identical places was removed', () => {
        const line = '  try { run(); } catch {}\n';
        const body = (times: number) => `declare const run: () => void;\nexport function all() {\n${line.repeat(times)}}\n`;
        const result = compare({ 'a.ts': body(4) }, { 'a.ts': body(3) });
        expect(result.matches.filter(({ unclear }) => unclear).length).toBeGreaterThan(0);
        expect(result.missing.every(({ status }) => status === 'not_checked')).toBe(true);
    });
    it('a file that was not read this time, or never before', () => {
        const before = { 'a.ts': PARSE('one') };
        expect(matchFindings(track(before), [], view(before, []), view(before), true).missing).toEqual([{ id: 't0', status: 'not_checked' }]);
        expect(matchFindings([], locate(before), view(before), view(before, []), true).matches).toEqual([fresh('baseline')]);
    });
    it('a first scan, and a scan with other rules', () => {
        const files = { 'a.ts': PARSE('one') };
        expect(matchFindings([], locate(files), view(files), null, true).matches).toEqual([fresh('baseline')]);
        expect(compare({ 'a.ts': '' }, files, { sameRules: false }).matches).toEqual([fresh('baseline')]);
        expect(compare(files, { 'a.ts': '' }, { sameRules: false }).missing).toEqual([{ id: 't0', status: 'not_checked' }]);
    });
});

it('a fixed problem is gone, a new one is new, and a changed line is another problem', () => {
    const before = { 'a.ts': 'export function last(items: string[]) {\n  return items[items.length];\n}\n' };
    expect(compare(before, { 'a.ts': before['a.ts'].replace('length]', 'length - 1]') })).toEqual({ matches: [], missing: [{ id: 't0', status: 'not_detected' }] });
    expect(compare(before, { 'a.ts': before['a.ts'].replaceAll('items', 'rows') })).toEqual({ matches: [fresh('new')], missing: [{ id: 't0', status: 'not_detected' }] });
});

it('the hash of a secret line does not depend on the secret', () => {
    const at = (code: string) => placesIn(code, 'a.ts')('HARDCODED_SECRET', 1);
    expect(at("const apiKey = 'abc123xyz';")).toEqual(at("const apiKey = 'other98765';"));
});
