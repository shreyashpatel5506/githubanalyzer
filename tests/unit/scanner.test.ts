import { describe, expect, it } from 'vitest';
import { analyzeDatabaseArtifacts } from '@/app/lib/scanner/databaseAnalyzer';
import { detectSmells } from '@/app/lib/scanner/smellDetectors';

const ids = (code: string, file = 'a.ts') => detectSmells(code, file).smells.map(({ id }) => id);

describe('scanner', () => {
    it('a clean file has no findings', () => {
        expect(ids("import { readFile } from 'node:fs/promises';\nexport async function load(path: string) {\n  const text = await readFile(path, 'utf8');\n  return JSON.parse(text);\n}\n")).toEqual([]);
        expect(ids('# Hello\n\nThis is a simple demo.\n', 'README.md')).toEqual([]);
        expect(ids('{"name": "demo"}', 'package.json')).toEqual([]);
    });
    it('finds an empty catch, but not one that is explained', () => {
        expect(ids('try { a(); } catch {}')).toEqual(['EMPTY_CATCH']);
        expect(ids('try { a(); } catch (error) {\n\n}')).toEqual(['EMPTY_CATCH']);
        expect(ids('try { a(); } catch {\n  // Offline: tried again later.\n}')).toEqual([]);
    });
    it('finds unused names on their own line', () => {
        const { smells } = detectSmells("import { a, b } from './x';\nconst unused = 5;\nexport const y = a;\n", 'a.ts');
        expect(smells.map(({ message, lineStart }) => [message.split("'")[1], lineStart])).toEqual([['b', 1], ['unused', 2]]);
        expect(ids('var shared = 1;', 'script.js')).toEqual([]);
        expect(ids("import Card from './Card';\nexport const View = () => <Card />;", 'a.tsx')).toEqual([]);
    });
    it('finds secrets, but not labels and placeholders', () => {
        for (const [code, file] of [
            ["export const c = { apiKey: 'abc123xyz' };", 'a.ts'], ["export const apiToken = 'ghp_12345678';", 'a.mjs'],
            ['API_KEY=abc123def', '.env'], ["password = 'hunter2'", 'app.py'], ['$secret = "a1b2c3d4";', 'a.php'],
        ]) expect(ids(code, file), code).toEqual(['HARDCODED_SECRET']);
        for (const [code, file] of [
            ["export const sessionToken = 'cc_session';", 'a.ts'], ["export const l = { password: 'Password' };", 'a.ts'],
            ['API_KEY=your-key-1', '.env'], ['API_KEY=', '.env'], ["export const c = { apiKey: process.env.KEY };", 'a.ts'],
        ]) expect(ids(code, file), code).toEqual([]);
    });
    it('finds eval in every form', () => {
        expect(ids("export const f = new Function('return 1');")).toEqual(['NEW_FUNCTION_USAGE']);
        expect(ids('x = eval(data)', 'a.py')).toEqual(['EVAL_USAGE']);
        expect(ids('model.eval()', 'a.py')).toEqual([]);
    });
    it('finds SQL injection once, and not in sentences', () => {
        const sql = 'export const q = (id: string) => run(`SELECT * FROM users WHERE id = ${id}`);';
        expect(ids(sql)).toEqual(['SQL_INJECTION_RISK']);
        expect(analyzeDatabaseArtifacts([{ path: 'a.ts', content: sql }]).filter((f) => f.category === 'security')).toEqual([]);
        for (const text of ['Please select ${n} items', 'Select ${n} items from the list', 'update ${n} rows']) {
            const code = `export const t = (n: number) => \`${text}\`;`;
            expect(ids(code), text).toEqual([]);
            expect(analyzeDatabaseArtifacts([{ path: 'a.ts', content: code }]), text).toEqual([]);
        }
        expect(ids('export const q = (id: string) => sql`SELECT a FROM b WHERE c = ${id}`;')).toEqual([]);
    });
    it('checks promise chains as a whole', () => {
        expect(ids('declare const p: Promise<void>;\np.then(() => 1);')).toEqual(['PROMISE_WITHOUT_CATCH']);
        expect(ids('declare const p: Promise<void>;\np.then(() => 1).finally(() => 2).catch(() => 3);')).toEqual([]);
        expect(ids('declare const p: Promise<void>;\nexport const f = () => p.then(() => 1);')).toEqual([]);
    });
});
