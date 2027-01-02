import 'server-only';
import vm from 'node:vm';
import ts from 'typescript';
import { applyEdit, checkRepair, diffLines, type DiffLine, type Edit, type FixTarget } from '../fix/patch';
import { guideFor } from '../review/rule-guide';
import { detectSmells } from '../scanner/smellDetectors';

/**
 * The sample review. The shop is made up and its code is ours, so we may run it here. Everything the page shows is
 * worked out from these files by the same scanner and the same repair checks that a real review uses.
 */
const FILE = 'src/orders.ts';
const BEFORE = `type Order = { id: string; total: number };

/** The order shown in the "Thank you" email. Orders are sorted by date. */
export function latestOrder(orders: Order[]): Order | undefined {
  return orders[orders.length - 1];
}

export function orderTotal(orders: Order[]): number {
  return orders.reduce((sum, order) => sum + order.total, 0);
}
`;
const AFTER = BEFORE.replace('/** The order shown', '/** Used by the new receipt page too. The order shown').replace('orders[orders.length - 1]', 'orders[orders.length]');
const EXAMPLES = [
    { input: [{ id: 'A-1001', total: 40 }], expected: 'A-1001' },
    { input: [{ id: 'A-1001', total: 40 }, { id: 'A-1002', total: 15 }], expected: 'A-1002' },
];

export type Check = { input: string; expected: string; actual: string; pass: boolean };

/** Runs the sample function for real. Only ever used with the constant above. */
function runChecks(code: string): Check[] {
    const { outputText } = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
    return EXAMPLES.map(({ input, expected }) => {
        const exported: { latestOrder?: (orders: unknown) => { id: string } | undefined } = {};
        vm.runInNewContext(outputText, { exports: exported }, { timeout: 1000 });
        const actual = exported.latestOrder?.(input)?.id ?? 'undefined';
        return { input: input.map(({ id }) => id).join(', '), expected, actual, pass: actual === expected };
    });
}

export type Sample = {
    file: string; line: number; title: string; trigger: string; consequence: string; explanation: string; nextStep: string; verify: string;
    baseline: Check[]; broken: Check[]; repaired: Check[]; findingsBefore: number; findingsAfterFix: number; change: DiffLine[]; patch: DiffLine[];
};

export function buildSample(): Sample {
    const found = detectSmells(AFTER, FILE).smells;
    const [finding] = found;
    if (found.length !== 1) throw new Error('The sample must have exactly one finding.');
    const lines = AFTER.split('\n');
    const at = finding.lineStart;
    const broken = lines[at - 1];
    const edit: Edit = { start: at, removed: [broken], added: [broken.replace('orders.length]', 'orders.length - 1]')] };
    const fixed = applyEdit(AFTER, edit);
    const target: FixTarget = {
        rule: finding.id, file: FILE, fileSha: '', line: at, lineEnd: finding.lineEnd ?? at, severity: finding.severity,
        explanation: finding.message, suggestedFix: finding.suggestedFix ?? '', otherLines: [], secretLines: [],
    };
    // Throws when the repair would not pass the checks a real one has to pass.
    checkRepair(AFTER, fixed, target);
    const old = BEFORE.split('\n');
    const first = old.findIndex((line, index) => line !== lines[index]);
    return {
        file: FILE, line: at, title: guideFor(finding.id).title, trigger: finding.trigger ?? '', consequence: guideFor(finding.id).consequence,
        explanation: finding.message, nextStep: finding.suggestedFix ?? '', verify: guideFor(finding.id).verify,
        baseline: runChecks(BEFORE), broken: runChecks(AFTER), repaired: runChecks(fixed),
        findingsBefore: detectSmells(BEFORE, FILE).smells.length, findingsAfterFix: detectSmells(fixed, FILE).smells.length,
        change: diffLines(BEFORE, { start: first + 1, removed: old.slice(first, at), added: lines.slice(first, at) }), patch: diffLines(AFTER, edit),
    };
}
