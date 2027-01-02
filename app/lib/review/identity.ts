import { createHash } from 'crypto';
import ts from 'typescript';

/** Rules about a whole file or function. Their text changes with every edit, so only their place identifies them. */
const PLACE_RULES = new Set(['LARGE_FILE', 'DEEP_NESTING', 'EXCESSIVE_CONSOLE_USAGE', 'LONG_FUNCTION', 'LARGE_CLASS', 'DUPLICATE_LOGIC']);

export type Place = {
    /** The same problem has the same value after other lines moved. */
    identity: string;
    /** Changes when the lines directly around the problem change. */
    context: string;
};

const hash = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
const squeeze = (line: string) => line.replace(/\s+/g, ' ').trim();
/** A hash of a line with a password could be used to guess the password. */
const withoutStrings = (line: string) => line.replace(/(["'`])(?:(?!\1).)*\1/g, '$1$1').replace(/=\s*[^"'`\s].*$/, '=');

type Scope = { name: string; from: number; to: number };

function namedScopes(content: string, file: string): Scope[] {
    if (!/\.[cm]?[jt]sx?$/i.test(file)) return [];
    const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
    const line = (position: number) => source.getLineAndCharacterOfPosition(position).line + 1;
    const scopes: Scope[] = [];
    const visit = (node: ts.Node, path: string) => {
        let inside = path;
        if (ts.isFunctionLike(node) || ts.isClassLike(node)) {
            const { parent } = node;
            const own = (node as { name?: ts.Node }).name?.getText(source)
                ?? (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent) || ts.isPropertyDeclaration(parent) ? parent.name.getText(source)
                    : ts.isCallExpression(parent) ? `${squeeze(parent.expression.getText(source)).slice(-40)}()` : '');
            inside = `${path}/${own}`;
            scopes.push({ name: inside, from: line(node.getStart(source)), to: line(node.getEnd()) });
        }
        ts.forEachChild(node, (child) => visit(child, inside));
    };
    visit(source, '');
    return scopes;
}

/** Finds places in one file. Parses the file once, and only when it has findings. */
export function placesIn(content: string, file: string) {
    let scopes: Scope[] | null = null;
    const lines = content.split(/\r?\n/);
    return (rule: string, lineStart: number, lineEnd = lineStart): Place => {
        scopes ??= namedScopes(content, file);
        // Inner functions come later in the list, so the last match is the closest one.
        const scope = scopes.filter(({ from, to }) => from <= lineStart && to >= lineStart).at(-1)?.name ?? '';
        const clean = rule === 'HARDCODED_SECRET' ? withoutStrings : (line: string) => line;
        const read = (from: number, to: number) => lines.slice(Math.max(0, from), to).map((line) => squeeze(clean(line))).filter(Boolean);
        const own = PLACE_RULES.has(rule) ? [] : read(lineStart - 1, Math.min(lineEnd, lineStart + 5));
        const near = (step: 1 | -1) => {
            const found: string[] = [];
            for (let at = lineStart - 1 + step; at >= 0 && at < lines.length && found.length < 2; at += step) {
                const text = squeeze(clean(lines[at]));
                if (text) found.push(text);
            }
            return found;
        };
        return { identity: hash(rule, scope, ...own), context: PLACE_RULES.has(rule) ? '' : hash(...near(-1), '|', ...near(1)) };
    };
}
