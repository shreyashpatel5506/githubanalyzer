import ts from 'typescript';
import type { Smell } from './smellDetectors';

/**
 * Checks for code that runs without an error and gives a wrong answer. Each one reads the syntax tree and
 * reports only what the code itself proves. What depends on something outside the code says "needs context".
 */
type Report = Pick<Smell, 'id' | 'severity' | 'message' | 'trigger' | 'confidence' | 'suggestedFix' | 'needsContext'> & { node: ts.Node };

const { SyntaxKind } = ts;
const isBinary = (node: ts.Node, ...kinds: ts.SyntaxKind[]): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && kinds.includes(node.operatorToken.kind);
const bare = (node: ts.Expression): ts.Expression =>
  ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || ts.isAsExpression(node) ? bare(node.expression) : node;
/** A name or a path of names, such as cart.lines. Its value does not change between two reads next to each other. */
const isPath = (node: ts.Expression): boolean =>
  ts.isIdentifier(node) || node.kind === SyntaxKind.ThisKeyword || (ts.isPropertyAccessExpression(node) && isPath(node.expression));
const text = (node: ts.Node) => node.getText().replace(/\s+/g, '');

function functionAround(node: ts.Node): ts.Node {
  let at = node.parent;
  while (at.parent && !ts.isFunctionLike(at)) at = at.parent;
  return at;
}
function some(root: ts.Node, test: (node: ts.Node) => boolean): boolean {
  let found = false;
  const visit = (node: ts.Node) => { if (!found) { found = test(node); ts.forEachChild(node, visit); } };
  visit(root);
  return found;
}

// ---- if (a = b) ----

/** The parts of a condition that decide it directly. */
function conditionParts(node: ts.Expression): ts.Expression[] {
  if (ts.isParenthesizedExpression(node)) return conditionParts(node.expression);
  if (isBinary(node, SyntaxKind.AmpersandAmpersandToken, SyntaxKind.BarBarToken)) return [...conditionParts(node.left), ...conditionParts(node.right)];
  if (ts.isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken) return conditionParts(node.operand);
  return [node];
}

function assignmentInCondition(node: ts.Node): Report[] {
  const condition = ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node) ? node.expression
    : ts.isForStatement(node) || ts.isConditionalExpression(node) ? node.condition : undefined;
  if (!condition) return [];
  const isLoop = !ts.isIfStatement(node) && !ts.isConditionalExpression(node);
  return conditionParts(condition).flatMap((part) => {
    if (!isBinary(part, SyntaxKind.EqualsToken)) return [];
    const value = bare(part.right);
    const fixed = ts.isLiteralExpression(value) || [SyntaxKind.TrueKeyword, SyntaxKind.FalseKeyword, SyntaxKind.NullKeyword].includes(value.kind);
    // In published code, if (match = re.exec(s)) and while (node = node.parent) are nearly always wanted.
    const unsure = !fixed;
    if (unsure && (isLoop || !isPath(value) || ts.isParenthesizedExpression(part.parent))) return [];
    const [left, right] = [part.left.getText(), part.right.getText()];
    return [{
      node: part, id: 'ASSIGNMENT_IN_CONDITION', severity: 'high' as const, confidence: unsure ? 0.4 : 0.95, needsContext: unsure,
      message: unsure
        ? `This condition copies ${right} to ${left} and then tests it. That can be intended, or a comparison may be missing.`
        : `This condition changes ${left} to ${right} instead of comparing them.`,
      trigger: unsure ? `Every time this condition runs, ${left} gets a new value.`
        : `Every time this condition runs, ${left} becomes ${right}, and the result no longer depends on what ${left} was.`,
      suggestedFix: `Compare instead: ${left} === ${right}${unsure ? '. If the copy is intended, put it on its own line before the condition.' : ''}`,
    }];
  });
}

// ---- items[items.length] ----

/** Writing to the next free place, and reading it with a value ready for "nothing there", are both correct. */
function isSafeRead(node: ts.Expression): boolean {
  const { parent } = node;
  if (ts.isBinaryExpression(parent) && parent.left === node
    && parent.operatorToken.kind >= SyntaxKind.FirstAssignment && parent.operatorToken.kind <= SyntaxKind.LastAssignment) return true;
  if (isBinary(parent, SyntaxKind.QuestionQuestionToken, SyntaxKind.BarBarToken) && parent.left === node) return true;
  if (ts.isDeleteExpression(parent) || ts.isTypeOfExpression(parent)) return true;
  if ((ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent) || ts.isCallExpression(parent)) && parent.questionDotToken) return true;
  if (ts.isBinaryExpression(parent)) {
    const other = bare(parent.left === node ? parent.right : parent.left);
    if (other.kind === SyntaxKind.NullKeyword || (ts.isIdentifier(other) && other.text === 'undefined')) return true;
  }
  return false;
}

/** "items.length", or the name of a constant that holds it. Returns the text of the list. */
function lengthOf(node: ts.Expression): string | null {
  const value = bare(node);
  if (ts.isPropertyAccessExpression(value) && value.name.text === 'length' && isPath(value.expression)) return text(value.expression);
  if (!ts.isIdentifier(value)) return null;
  let list: string | null = null;
  let known = 0;
  const scope = functionAround(value);
  some(scope, (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === value.text) {
      known++;
      const from = node.initializer && bare(node.initializer);
      const constant = (ts.getCombinedNodeFlags(node) & ts.NodeFlags.Const) !== 0;
      if (constant && from && ts.isPropertyAccessExpression(from) && from.name.text === 'length' && isPath(from.expression)) list = text(from.expression);
    }
    return false;
  });
  if (known !== 1 || !list) return null;
  // The list may have grown since its length was stored.
  const grows = some(scope, (node) => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
    && /^(push|unshift|splice)$/.test(node.expression.name.text) && text(node.expression.expression) === list);
  return grows ? null : list;
}

function indexPastEnd(node: ts.Node): Report[] {
  const report = (at: ts.Node, list: string, trigger: string, suggestedFix: string): Report[] => [{
    node: at, id: 'INDEX_PAST_END', severity: 'high', confidence: 0.95, trigger, suggestedFix,
    message: `This reads one place after the last item of ${list}, where there is nothing.`,
  }];

  if (ts.isElementAccessExpression(node) && isPath(node.expression) && lengthOf(node.argumentExpression) === text(node.expression) && !isSafeRead(node)) {
    const list = node.expression.getText();
    return report(node, list, `With any ${list}, even a full one, the result is undefined. A list of 3 has places 0, 1 and 2, and this reads place 3.`, `Read the last item: ${list}[${list}.length - 1]`);
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'at'
    && node.arguments.length === 1 && isPath(node.expression.expression) && lengthOf(node.arguments[0]) === text(node.expression.expression) && !isSafeRead(node)) {
    const list = node.expression.expression.getText();
    return report(node, list, `With any ${list}, the result is undefined.`, `Read the last item: ${list}.at(-1)`);
  }

  // for (let i = 0; i <= items.length; i++) ... items[i]
  if (!ts.isForStatement(node) || !node.condition) return [];
  const condition = bare(node.condition);
  if (!isBinary(condition, SyntaxKind.LessThanEqualsToken) || !ts.isIdentifier(condition.left)) return [];
  const counter = condition.left.text;
  const list = lengthOf(condition.right);
  if (!list) return [];
  // The body looks at the end itself, so the extra round is wanted.
  const handled = some(node.statement, (inner) => ts.isBinaryExpression(inner) && inner.operatorToken.kind !== SyntaxKind.MinusToken
    && [inner.left, inner.right].some((side) => text(side) === counter) && [inner.left, inner.right].some((side) => lengthOf(side) === list));
  if (handled) return [];
  let read: ts.ElementAccessExpression | undefined;
  some(node.statement, (inner) => {
    if (ts.isElementAccessExpression(inner) && text(inner.expression) === list && text(inner.argumentExpression) === counter && !isSafeRead(inner)) read = inner;
    return !!read;
  });
  if (!read) return [];
  return report(condition, read.expression.getText(),
    `In the last round ${counter} equals ${list}.length, so ${read.getText()} is undefined. This happens with every list, also an empty one.`,
    `Stop one round earlier: ${counter} < ${condition.right.getText()}`);
}

// ---- pages ----

const PAGE = /^(page|pageNumber|pageNo|pageNum|currentPage)$/i;
const PAGE_COUNT = /^(get|count|calc|calculate)?_?(total|num|number_?of|max)?_?(pages?|page_?count|pages_?count|last_?page)(_?(count|total))?$/i;
const SIZE = /(size|limit|per_?page|page_?length)$/i;
const nameOf = (node: ts.Expression) => (ts.isIdentifier(node) ? node.text : ts.isPropertyAccessExpression(node) ? node.name.text : '');

/** Does this function itself say that its first page is 1? */
function startsAtOne(scope: ts.Node, page: string): boolean | null {
  let first: boolean | null = null;
  some(scope, (node) => {
    if (ts.isParameter(node) && ts.isIdentifier(node.name) && node.name.text === page && node.initializer && ts.isNumericLiteral(node.initializer)) {
      first = node.initializer.text === '1' ? true : node.initializer.text === '0' ? false : first;
    }
    // page < 1 means that 1 is the lowest allowed page. page < 0 means that 0 is.
    if (isBinary(node, SyntaxKind.LessThanToken) && text(node.left) === page && ts.isNumericLiteral(node.right)) first = node.right.text === '1' ? true : node.right.text === '0' ? false : first;
    if (ts.isCallExpression(node) && text(node.expression) === 'Math.max' && node.arguments.some((argument) => text(argument) === page)) {
      if (node.arguments.some((argument) => text(argument) === '1')) first = true;
      if (node.arguments.some((argument) => text(argument) === '0')) first = false;
    }
    return false;
  });
  return first;
}

/** The value a name was given once, inside the same function. */
function resolveOnce(node: ts.Expression): ts.Expression {
  const value = bare(node);
  if (!ts.isIdentifier(value)) return value;
  const found: ts.Expression[] = [];
  some(functionAround(value), (inner) => {
    if (ts.isVariableDeclaration(inner) && ts.isIdentifier(inner.name) && inner.name.text === value.text && inner.initializer) found.push(bare(inner.initializer));
    return false;
  });
  return found.length === 1 ? found[0] : value;
}

function pageMistakes(node: ts.Node): Report[] {
  // Math.floor(total / size), used as the number of pages
  if (ts.isCallExpression(node) && /^Math\.(floor|round|trunc)$/.test(text(node.expression)) && node.arguments.length === 1) {
    const division = bare(node.arguments[0]);
    if (!isBinary(division, SyntaxKind.SlashToken) || !SIZE.test(nameOf(bare(division.right))) || !isPath(bare(division.left))) return [];
    const { parent } = node;
    const owner = ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name) ? parent.name.text
      : ts.isPropertyAssignment(parent) && ts.isIdentifier(parent.name) ? parent.name.text
        : ts.isReturnStatement(parent) || ts.isArrowFunction(parent) ? functionName(functionAround(node)) : '';
    if (!PAGE_COUNT.test(owner)) return [];
    const size = division.right.getText();
    return [{
      node, id: 'PAGINATION_GAP', severity: 'high', confidence: 0.9,
      message: 'This page count leaves out the last page when that page is not full.',
      trigger: `With 21 items and ${size} = 10, ${node.getText()} gives 2. The 21st item is on page 3, which nobody can open.`,
      suggestedFix: `Round up: Math.ceil(${division.getText()})`,
    }];
  }

  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'slice' || node.arguments.length !== 2) return [];
  const [from, to] = node.arguments;
  const start = resolveOnce(from);

  // slice(start, start + size - 1)
  const end = bare(to);
  if (isBinary(end, SyntaxKind.MinusToken) && text(end.right) === '1') {
    const sum = bare(end.left);
    if (isBinary(sum, SyntaxKind.PlusToken) && text(sum.left) === text(from) && SIZE.test(nameOf(bare(sum.right)))) {
      return [{
        node, id: 'PAGINATION_GAP', severity: 'high', confidence: 0.9,
        message: 'Every full page loses its last item.',
        trigger: `slice() already leaves out the item at its end position. With ${sum.right.getText()} = 10, each page shows 9 items and the 10th is on no page.`,
        suggestedFix: `End at ${sum.getText()}`,
      }];
    }
  }

  // page * size, although the first page is 1
  if (!isBinary(start, SyntaxKind.AsteriskToken)) return [];
  const sides = [bare(start.left), bare(start.right)];
  const page = sides.find((side) => PAGE.test(nameOf(side)));
  const size = sides.find((side) => SIZE.test(nameOf(side)));
  if (!page || !size) return [];
  const first = startsAtOne(functionAround(node), text(page));
  if (first === false) return [];
  return [{
    node: start, id: 'PAGINATION_GAP', severity: 'high', confidence: first ? 0.9 : 0.4, needsContext: !first,
    message: first ? 'The first page is skipped, because the start position is one page too far.' : 'This is right when the first page is 0, and skips a whole page when the first page is 1.',
    trigger: first ? `Here the first page is 1. With ${size.getText()} = 10, page 1 starts at item 11, so the first 10 items are never shown.` : `If callers start at ${page.getText()} = 1, the first ${size.getText()} items are never shown.`,
    suggestedFix: first ? `Start at (${page.getText()} - 1) * ${size.getText()}` : 'Check which number the callers use for the first page.',
  }];
}

function functionName(node: ts.Node): string {
  if ((ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isFunctionExpression(node)) && node.name) return node.name.getText();
  if (ts.isVariableDeclaration(node.parent) && ts.isIdentifier(node.parent.name)) return node.parent.name.text;
  return ts.isPropertyAssignment(node.parent) ? node.parent.name.getText() : '';
}

export function detectLogicMistakes(sourceFile: ts.SourceFile): Smell[] {
  const findings: Smell[] = [];
  const line = (position: number) => sourceFile.getLineAndCharacterOfPosition(position).line + 1;
  const visit = (node: ts.Node) => {
    for (const { node: at, ...finding } of [...assignmentInCondition(node), ...indexPastEnd(node), ...pageMistakes(node)]) {
      findings.push({ ...finding, category: 'reliability', lineStart: line(at.getStart(sourceFile)), lineEnd: line(at.getEnd()) });
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return findings;
}

// ---- await in a loop ----

/** True when the loop has to wait: it can stop early, or a round uses a result of the round before. */
export function loopNeedsOrder(loop: ts.IterationStatement): boolean {
  const condition = ts.isWhileStatement(loop) || ts.isDoStatement(loop);
  if (condition || (ts.isForOfStatement(loop) && loop.awaitModifier)) return true;
  const stops = (node: ts.Node): boolean => {
    if (ts.isFunctionLike(node)) return false;
    if (ts.isReturnStatement(node) || ts.isBreakStatement(node)) return true;
    return !!ts.forEachChild(node, (child) => stops(child) || undefined);
  };
  return stops(loop.statement);
}
