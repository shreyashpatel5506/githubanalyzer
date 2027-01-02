import ts from 'typescript';
import { detectLogicMistakes, loopNeedsOrder } from './logicRules';
import { SCAN_CONFIG } from './scanConfig';
import { detectTextSmells, isHardcodedSecret, isInterpolatedSql } from './textRules';

export interface Smell {
  id: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  category: 'maintainability' | 'reliability' | 'performance' | 'security';
  lineStart: number;
  lineEnd?: number;
  message: string;
  confidence: number;
  file?: string;
  suggestedFix?: string;
  /** When it goes wrong, with an example. */
  trigger?: string;
  /** True when the code alone cannot show whether this is a mistake. */
  needsContext?: boolean;
}

export interface FileMetrics {
  totalLines: number;
  codeLines: number;
  commentLines: number;
  blankLines: number;
  functions: number;
  asyncFunctions: number;
  consoleCount: number;
  maxNestingDepth: number;
  complexity: number;
}

export interface AnalysisResult {
  path: string;
  language: string;
  metrics: FileMetrics;
  smells: Smell[];
}

interface RuleContext {
  sourceFile: ts.SourceFile;
  content: string;
  lines: string[];
  metrics: FileMetrics;
  language: string;
}

type Rule = (context: RuleContext) => Smell[];

function posToLine(sourceFile: ts.SourceFile, pos: number): number {
  return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
}

function getNodeText(node: ts.Node, sourceFile: ts.SourceFile): string {
  return sourceFile.text.slice(node.getStart(sourceFile), node.getEnd());
}

function isCodeLanguage(language: string): boolean {
  return language === 'typescript' || language === 'tsx' || language === 'javascript' || language === 'jsx';
}

function normalizeForDuplicateCheck(text: string): string {
  let out = '';
  for (const char of text) {
    const isWhitespace = char === ' ' || char === '\n' || char === '\r' || char === '\t';
    if (isWhitespace) continue;
    out += char;
  }
  return out;
}

function getLanguage(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith('.tsx')) return 'tsx';
  if (/\.[cm]?ts$/.test(lower)) return 'typescript';
  if (lower.endsWith('.jsx')) return 'jsx';
  if (/\.[cm]?js$/.test(lower)) return 'javascript';
  if (lower.endsWith('.json')) return 'json';
  if (lower.endsWith('.yml') || lower.endsWith('.yaml')) return 'yaml';
  if (lower.endsWith('.sql')) return 'sql';
  return 'unknown';
}

function analyzeMetrics(content: string, lines: string[], sourceFile: ts.SourceFile, language: string): FileMetrics {
  let codeLines = 0;
  let commentLines = 0;
  let blankLines = 0;
  let functions = 0;
  let asyncFunctions = 0;
  let consoleCount = 0;
  let complexity = 1;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) {
      blankLines++;
      continue;
    }

    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) {
      commentLines++;
      continue;
    }

    codeLines++;
    if (trimmed.includes('console.log(') || trimmed.includes('console.warn(') || trimmed.includes('console.error(')) {
      consoleCount++;
    }
  }

  if (isCodeLanguage(language)) {
    const visit = (node: ts.Node, depth: number) => {
      if (
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node)
      ) {
        functions++;
        const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
        const isAsync = modifiers?.some((m: ts.Modifier) => m.kind === ts.SyntaxKind.AsyncKeyword);
        if (isAsync) asyncFunctions++;
      }

      if (
        ts.isIfStatement(node) ||
        ts.isForStatement(node) ||
        ts.isForOfStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isWhileStatement(node) ||
        ts.isDoStatement(node) ||
        ts.isCaseClause(node) ||
        ts.isCatchClause(node) ||
        ts.isConditionalExpression(node) ||
        ts.isBinaryExpression(node) &&
          (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
            node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
      ) {
        complexity++;
      }

      let nextDepth = depth;
      if (
        ts.isIfStatement(node) ||
        ts.isForStatement(node) ||
        ts.isForOfStatement(node) ||
        ts.isForInStatement(node) ||
        ts.isWhileStatement(node) ||
        ts.isDoStatement(node) ||
        ts.isSwitchStatement(node) ||
        ts.isTryStatement(node)
      ) {
        nextDepth += 1;
      }

      maxNestingDepth = Math.max(maxNestingDepth, nextDepth);
      ts.forEachChild(node, (child) => visit(child, nextDepth));
    };

    let maxNestingDepth = 0;
    visit(sourceFile, 0);

    return {
      totalLines: lines.length,
      codeLines,
      commentLines,
      blankLines,
      functions,
      asyncFunctions,
      consoleCount,
      maxNestingDepth,
      complexity,
    };
  }

  return {
    totalLines: lines.length,
    codeLines,
    commentLines,
    blankLines,
    functions,
    asyncFunctions,
    consoleCount,
    maxNestingDepth: 0,
    complexity,
  };
}

/** Imports, variables and functions that nothing outside this file can use. */
function findDeclarations(sourceFile: ts.SourceFile): Array<{ name: string; node: ts.Node }> {
  if (sourceFile.fileName.endsWith('.d.ts')) return [];
  const isModule = ts.isExternalModule(sourceFile);
  const found: Array<{ name: string; node: ts.Node }> = [];
  const add = (name: ts.Identifier) => {
    // The JSX transform may need React without naming it.
    if (!name.text.startsWith('_') && name.text !== 'React') found.push({ name: name.text, node: name });
  };
  const exported = (node: ts.Node) =>
    ts.canHaveModifiers(node) && !!ts.getModifiers(node)?.some((modifier) =>
      modifier.kind === ts.SyntaxKind.ExportKeyword || modifier.kind === ts.SyntaxKind.DeclareKeyword);

  const visit = (node: ts.Node, local: boolean) => {
    if (ts.isImportClause(node) && node.name) add(node.name);
    if (ts.isImportSpecifier(node) || ts.isNamespaceImport(node)) add(node.name);
    // Top-level names of a plain script are global, so other files may use them.
    if (local || isModule) {
      if (ts.isVariableStatement(node) && !exported(node)) {
        for (const { name } of node.declarationList.declarations) if (ts.isIdentifier(name)) add(name);
      }
      if (ts.isFunctionDeclaration(node) && node.name && node.body && !exported(node)) add(node.name);
    }
    const inner = local || ts.isFunctionLike(node);
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(sourceFile, false);
  return found;
}

/** The whole promise chain a call belongs to, for example a().then(b).catch(c). */
function promiseChain(node: ts.Node): ts.Node {
  let chain = node;
  while (chain.parent && (
    (ts.isPropertyAccessExpression(chain.parent) && chain.parent.expression === chain) ||
    (ts.isCallExpression(chain.parent) && chain.parent.expression === chain)
  )) chain = chain.parent;
  return chain;
}

/** Does the function look at the length of the same list anywhere? */
function checksLength(node: ts.ElementAccessExpression, sourceFile: ts.SourceFile): boolean {
  let scope: ts.Node = node;
  while (scope.parent && !ts.isFunctionLike(scope)) scope = scope.parent;
  return getNodeText(scope, sourceFile).includes(`${getNodeText(node.expression, sourceFile)}.length`);
}

const maintainabilityRules: Rule[] = [
  ({ metrics, sourceFile }) => {
    const findings: Smell[] = [];
    if (metrics.totalLines > SCAN_CONFIG.THRESHOLDS.LARGE_FILE_LOC) {
      findings.push({
        id: 'LARGE_FILE',
        severity: 'medium',
        category: 'maintainability',
        lineStart: 1,
        lineEnd: metrics.totalLines,
        message: `File has ${metrics.totalLines} lines, which reduces readability and maintainability.`,
        confidence: 0.95,
        suggestedFix: 'Split this file into smaller modules organized by responsibility.',
      });
    }

    if (metrics.maxNestingDepth > SCAN_CONFIG.THRESHOLDS.MAX_NESTING_DEPTH) {
      findings.push({
        id: 'DEEP_NESTING',
        severity: 'medium',
        category: 'maintainability',
        lineStart: 1,
        lineEnd: metrics.totalLines,
        message: `Nesting depth reached ${metrics.maxNestingDepth}, above recommended threshold.`,
        confidence: 0.89,
        suggestedFix: 'Use guard clauses and extract nested blocks into dedicated helpers.',
      });
    }

    if (metrics.consoleCount > SCAN_CONFIG.THRESHOLDS.MAX_CONSOLE_LOGS) {
      findings.push({
        id: 'EXCESSIVE_CONSOLE_USAGE',
        severity: 'low',
        category: 'maintainability',
        lineStart: 1,
        lineEnd: metrics.totalLines,
        message: `Detected ${metrics.consoleCount} console calls.`,
        confidence: 0.8,
        suggestedFix: 'Replace ad-hoc logging with a centralized logger and log levels.',
      });
    }

    const functionBodies = new Map<string, number[]>();
    const identifierUsage = new Map<string, number>();

    const visit = (node: ts.Node) => {
      if (
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node)
      ) {
        const body = (node as ts.FunctionLikeDeclarationBase).body;
        if (body) {
          const startLine = posToLine(sourceFile, body.getStart(sourceFile));
          const endLine = posToLine(sourceFile, body.getEnd());
          const bodyLength = Math.max(1, endLine - startLine + 1);
          if (bodyLength > SCAN_CONFIG.THRESHOLDS.LARGE_FUNCTION_LOC) {
            findings.push({
              id: 'LONG_FUNCTION',
              severity: 'low',
              category: 'maintainability',
              lineStart: startLine,
              lineEnd: endLine,
              message: `Function body spans ${bodyLength} lines.`,
              confidence: 0.9,
              suggestedFix: 'Split this function into smaller composable units and keep one responsibility per function.',
            });
          }

          const normalized = normalizeForDuplicateCheck(getNodeText(body, sourceFile));
          const arr = functionBodies.get(normalized) || [];
          arr.push(startLine);
          functionBodies.set(normalized, arr);
        }
      }

      if (ts.isClassDeclaration(node) && node.members.length > 15) {
        findings.push({
          id: 'LARGE_CLASS',
          severity: 'low',
          category: 'maintainability',
          lineStart: posToLine(sourceFile, node.getStart(sourceFile)),
          lineEnd: posToLine(sourceFile, node.getEnd()),
          message: `Class contains ${node.members.length} members and may violate single responsibility.`,
          confidence: 0.88,
          suggestedFix: 'Split class responsibilities into smaller services/components.',
        });
      }

      if (ts.isIdentifier(node)) {
        identifierUsage.set(node.text, (identifierUsage.get(node.text) || 0) + 1);
      }

      ts.forEachChild(node, visit);
    };

    visit(sourceFile);

    for (const [normalizedBody, lines] of functionBodies.entries()) {
      if (normalizedBody.length < 60) continue;
      if (lines.length > 1) {
        findings.push({
          id: 'DUPLICATE_LOGIC',
          severity: 'medium',
          category: 'maintainability',
          lineStart: lines[0],
          message: `Potential duplicate function logic found in ${lines.length} places.`,
          confidence: 0.78,
          suggestedFix: 'Extract shared logic into a common utility or helper function.',
        });
      }
    }

    for (const { name, node } of findDeclarations(sourceFile)) {
      if (identifierUsage.get(name) !== 1) continue;
      findings.push({
        id: 'POSSIBLE_DEAD_CODE',
        severity: 'low',
        category: 'maintainability',
        lineStart: posToLine(sourceFile, node.getStart(sourceFile)),
        message: `'${name}' is declared but never used in this file.`,
        confidence: 0.8,
        suggestedFix: 'Remove the unused declaration, or use it where it was intended.',
      });
    }

    return findings;
  },
];

const reliabilityRules: Rule[] = [
  ({ sourceFile }) => detectLogicMistakes(sourceFile),
  ({ sourceFile }) => {
    const findings: Smell[] = [];

    const visit = (node: ts.Node) => {
      // A comment in the block says that the author ignores the error on purpose.
      if (ts.isCatchClause(node) && /^\{\s*\}$/.test(getNodeText(node.block, sourceFile))) {
        findings.push({
          id: 'EMPTY_CATCH',
          severity: 'high',
          category: 'reliability',
          lineStart: posToLine(sourceFile, node.getStart(sourceFile)),
          lineEnd: posToLine(sourceFile, node.getEnd()),
          message: 'Empty catch block suppresses errors and hides failures.',
          confidence: 0.95,
          suggestedFix: 'Log, wrap, or rethrow the error with meaningful context.',
        });
      }

      if (ts.isAwaitExpression(node)) {
        let parent = node.parent;
        // A function inside the loop runs on its own, so the loop does not wait for it here.
        while (parent && !ts.isFunctionLike(parent)) {
          if (ts.isIterationStatement(parent, false)) {
            if (!loopNeedsOrder(parent)) {
              findings.push({
                id: 'AWAIT_IN_LOOP',
                severity: 'low',
                category: 'reliability',
                lineStart: posToLine(sourceFile, node.getStart(sourceFile)),
                message: 'Each round of this loop waits for the one before it.',
                trigger: 'With many items the waiting times add up, and the request can run out of time. If the steps must keep their order, this is correct.',
                confidence: 0.4,
                needsContext: true,
                suggestedFix: 'If the steps do not depend on each other, run them together with Promise.all. If the order matters, keep it.',
              });
            }
            break;
          }
          parent = parent.parent;
        }
      }

      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const memberName = node.expression.name.text;
        if (memberName === 'then' && node.arguments.length < 2) {
          const chain = promiseChain(node);
          // A returned or awaited promise is handled by its caller.
          const isStatement = ts.isExpressionStatement(chain.parent) || ts.isVoidExpression(chain.parent);
          if (isStatement && !/\.catch\s*\(/.test(getNodeText(chain, sourceFile))) {
            findings.push({
              id: 'PROMISE_WITHOUT_CATCH',
              severity: 'high',
              category: 'reliability',
              lineStart: posToLine(sourceFile, node.getStart(sourceFile)),
              message: 'Promise chain uses .then without explicit error handling.',
              confidence: 0.86,
              suggestedFix: 'Append .catch() or use async/await with try/catch.',
            });
          }
        }
      }

      if (ts.isElementAccessExpression(node) && ts.isNumericLiteral(node.argumentExpression) && node.argumentExpression.text === '0' &&
        !ts.isPropertyAccessChain(node.parent) && ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node
        && !checksLength(node, sourceFile)) {
        findings.push({
          id: 'UNGUARDED_ARRAY_ACCESS',
          severity: 'low',
          category: 'reliability',
          lineStart: posToLine(sourceFile, node.getStart(sourceFile)),
          message: 'This reads the first item without a visible check that there is one.',
          trigger: 'When the list is empty, this line throws an error.',
          confidence: 0.5,
          needsContext: true,
          suggestedFix: 'Guard with array length checks before accessing fixed indexes.',
        });
      }

      ts.forEachChild(node, visit);
    };

    visit(sourceFile);
    return findings;
  },
];

const securityRules: Rule[] = [
  ({ sourceFile }) => {
    const findings: Smell[] = [];

    const visit = (node: ts.Node) => {
      if (ts.isCallExpression(node)) {
        if (ts.isIdentifier(node.expression) && node.expression.text === 'eval') {
          findings.push({
            id: 'EVAL_USAGE',
            severity: 'critical',
            category: 'security',
            lineStart: posToLine(sourceFile, node.getStart(sourceFile)),
            message: 'eval() usage introduces arbitrary code execution risk (OWASP A03: Injection).',
            confidence: 0.99,
            suggestedFix: 'Replace eval with safe parsing or strict allowlisted behavior.',
          });
        }

      }

      if ((ts.isCallExpression(node) || ts.isNewExpression(node)) &&
        ts.isIdentifier(node.expression) && node.expression.text === 'Function') {
        findings.push({
          id: 'NEW_FUNCTION_USAGE',
          severity: 'critical',
          category: 'security',
          lineStart: posToLine(sourceFile, node.getStart(sourceFile)),
          message: 'Function constructor behaves like eval and is unsafe.',
          confidence: 0.97,
          suggestedFix: 'Avoid dynamic code generation and use explicit function maps.',
        });
      }

      if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        if (ts.isPropertyAccessExpression(node.left) && node.left.name.text === 'innerHTML') {
          findings.push({
            id: 'INNER_HTML_ASSIGNMENT',
            severity: 'high',
            category: 'security',
            lineStart: posToLine(sourceFile, node.getStart(sourceFile)),
            message: 'Direct innerHTML assignment can create XSS risk (OWASP A03).',
            confidence: 0.93,
            suggestedFix: 'Sanitize content and prefer textContent or safe rendering abstractions.',
          });
        }
      }

      if ((ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) || ts.isPropertyDeclaration(node)) &&
        (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) && node.initializer) {
        if (ts.isStringLiteralLike(node.initializer) && isHardcodedSecret(node.name.text, node.initializer.text)) {
          findings.push({
            id: 'HARDCODED_SECRET',
            severity: 'critical',
            category: 'security',
            lineStart: posToLine(sourceFile, node.getStart(sourceFile)),
            message: 'Potential hardcoded credential detected (OWASP A02: Cryptographic Failures).',
            confidence: 0.9,
            suggestedFix: 'Move secrets to environment variables or secret manager integrations.',
          });
        }
      }

      // sql`...` tags send the values as parameters.
      if (ts.isTemplateExpression(node) && !ts.isTaggedTemplateExpression(node.parent)) {
        if (isInterpolatedSql(getNodeText(node, sourceFile).slice(1, -1))) {
          findings.push({
            id: 'SQL_INJECTION_RISK',
            severity: 'high',
            category: 'security',
            lineStart: posToLine(sourceFile, node.getStart(sourceFile)),
            message: 'SQL string interpolation detected; this can allow injection (OWASP A03).',
            confidence: 0.9,
            suggestedFix: 'Use parameterized SQL statements or ORM bindings.',
          });
        }
      }

      ts.forEachChild(node, visit);
    };

    visit(sourceFile);
    return findings;
  },
];

const configRules: Rule[] = [
  ({ language, lines }) => {
    if (language !== 'json' && language !== 'yaml') return [];
    const findings: Smell[] = [];

    for (let i = 0; i < lines.length; i++) {
      const lower = lines[i].toLowerCase();
      if (lower.includes('cors') && lower.includes('*')) {
        findings.push({
          id: 'OPEN_CORS_CONFIGURATION',
          severity: 'high',
          category: 'security',
          lineStart: i + 1,
          message: 'Open CORS wildcard detected in config.',
          confidence: 0.86,
          suggestedFix: 'Restrict allowed origins to trusted domains.',
        });
      }
    }

    return findings;
  },
];

function runRules(rules: Rule[], context: RuleContext): Smell[] {
  const output: Smell[] = [];
  for (const rule of rules) {
    try {
      output.push(...rule(context));
    } catch {
      // keep scanner resilient per-rule
    }
  }
  return output;
}

export function detectSmells(content: string, filePath: string): AnalysisResult {
  if (!content || typeof content !== 'string') {
    return {
      path: filePath,
      language: 'unknown',
      metrics: {
        totalLines: 0,
        codeLines: 0,
        commentLines: 0,
        blankLines: 0,
        functions: 0,
        asyncFunctions: 0,
        consoleCount: 0,
        maxNestingDepth: 0,
        complexity: 0,
      },
      smells: [],
    };
  }

  const language = getLanguage(filePath);
  const lines = content.split('\n');

  const scriptKind =
    language === 'tsx'
      ? ts.ScriptKind.TSX
      : language === 'typescript'
        ? ts.ScriptKind.TS
        : language === 'jsx'
          ? ts.ScriptKind.JSX
          : ts.ScriptKind.JS;

  const sourceFile = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true, scriptKind);
  const metrics = analyzeMetrics(content, lines, sourceFile, language);

  const context: RuleContext = {
    sourceFile,
    content,
    lines,
    metrics,
    language,
  };

  // The first two groups read JavaScript syntax. Other files get text rules instead.
  const smells = isCodeLanguage(language)
    ? [...runRules(maintainabilityRules, context), ...runRules(reliabilityRules, context), ...runRules(securityRules, context)]
    : [...runRules(configRules, context), ...detectTextSmells(filePath, lines)];

  const order: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };
  smells.sort((a, b) => {
    const sa = order[a.severity] ?? 99;
    const sb = order[b.severity] ?? 99;
    return sa - sb || a.lineStart - b.lineStart;
  });

  return { path: filePath, language, metrics, smells };
}
