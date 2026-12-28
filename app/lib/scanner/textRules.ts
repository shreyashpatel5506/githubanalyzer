import { SCAN_CONFIG } from './scanConfig';
import type { Smell } from './smellDetectors';

const SENSITIVE_NAME = /(?:password|passwd|secret|token|api_?key|access_?key|private_?key)$/i;
const PLACEHOLDER = /^(?:your|my|xxx|test|example|sample|dummy|changeme|change_me|placeholder|todo|none|null|undefined|<|\$\{|\{\{|process\.env)/i;

/** True for a value that looks like a real credential, not a label, key name or placeholder. */
export function isHardcodedSecret(name: string, value: string): boolean {
  if (!SENSITIVE_NAME.test(name)) return false;
  if (value.length < 6 || /\s/.test(value) || PLACEHOLDER.test(value)) return false;
  // Paths and addresses, such as tokenUrl-like values, are not credentials.
  if (/^(?:https?:|\/|\.)/i.test(value)) return false;
  if (/password|passwd/i.test(name)) return !/^pass(?:word|wd)$/i.test(value) && !/^[a-z]+(?:[-_.][a-z]+)+$/i.test(value);
  return /\d/.test(value) || value.length >= 24;
}

const SQL_SHAPE = /^\s*(?:select\s[\s\S]+?\sfrom\s|insert\s+into\s|update\s+\S+\s+set\s|delete\s+from\s)/i;
const SQL_CLAUSE = /\b(?:where|join|limit|values|set|order\s+by|group\s+by)\b/i;

/** True for query text with ${...} values in it. Ordinary sentences do not match. */
export function isInterpolatedSql(text: string): boolean {
  if (!text.includes('${') || !SQL_SHAPE.test(text)) return false;
  return SQL_CLAUSE.test(text) || /^\s*(?:SELECT|INSERT|UPDATE|DELETE)\b/.test(text);
}

const COMMENT = /^\s*(?:#|\/\/|\*|\/\*)/;
const ASSIGNMENT = /([A-Za-z_][\w-]*)["']?\s*(?::=|=>|=|:)\s*(["'])([^"']+)\2/;

type LineRule = { extensions: string[]; pattern: RegExp } & Omit<Smell, 'lineStart' | 'lineEnd' | 'file'>;

const LINE_RULES: LineRule[] = [
  {
    extensions: ['py', 'php', 'rb'], pattern: /(?:^|[^\w.>:$])eval\s*\(/,
    id: 'EVAL_USAGE', severity: 'critical', category: 'security', confidence: 0.9,
    message: 'eval() can run any code that reaches it (OWASP A03: Injection).',
    suggestedFix: 'Replace eval with safe parsing or an allowlist.',
  },
  {
    extensions: ['py'], pattern: /\bos\.system\s*\(|\bshell\s*=\s*True\b/,
    id: 'SHELL_COMMAND', severity: 'high', category: 'security', confidence: 0.8,
    message: 'A command runs through the shell, which allows command injection if input reaches it.',
    suggestedFix: 'Use subprocess.run with a list of arguments and without shell=True.',
  },
  {
    extensions: ['py'], pattern: /^\s*except\s*:/,
    id: 'BARE_EXCEPT', severity: 'medium', category: 'reliability', confidence: 0.9,
    message: 'A bare except also hides system exits and programming errors.',
    suggestedFix: 'Catch the specific exceptions you expect.',
  },
  {
    extensions: ['java', 'cs', 'kt', 'php'], pattern: /\bcatch\s*\([^)]*\)\s*\{\s*\}/,
    id: 'EMPTY_CATCH', severity: 'high', category: 'reliability', confidence: 0.95,
    message: 'Empty catch block suppresses errors and hides failures.',
    suggestedFix: 'Log, wrap, or rethrow the error with meaningful context.',
  },
];

const OTHER_LANGUAGES = ['py', 'java', 'go', 'php', 'rb', 'cs', 'kt'];

/** Line-based checks for files the TypeScript parser cannot read. */
export function detectTextSmells(filePath: string, lines: string[]): Smell[] {
  const extension = filePath.toLowerCase().split('.').pop() || '';
  const isEnv = extension === 'env';
  if (!isEnv && !OTHER_LANGUAGES.includes(extension)) return [];
  const findings: Smell[] = [];

  if (!isEnv && lines.length > SCAN_CONFIG.THRESHOLDS.LARGE_FILE_LOC) {
    findings.push({
      id: 'LARGE_FILE', severity: 'medium', category: 'maintainability', lineStart: 1, lineEnd: lines.length, confidence: 0.95,
      message: `File has ${lines.length} lines, which reduces readability and maintainability.`,
      suggestedFix: 'Split this file into smaller modules organized by responsibility.',
    });
  }

  lines.forEach((line, index) => {
    if (COMMENT.test(line)) return;
    const [, name, value] = isEnv
      ? line.match(/^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*["']?([^"'\s#]+)/) || []
      : (line.match(ASSIGNMENT) || []).filter((_, group) => group !== 2);
    if (name && value && isHardcodedSecret(name, value)) {
      findings.push({
        id: 'HARDCODED_SECRET', severity: 'critical', category: 'security', lineStart: index + 1, confidence: 0.85,
        message: isEnv
          ? `The secret ${name} is committed to the repository in an environment file.`
          : 'Potential hardcoded credential detected (OWASP A02: Cryptographic Failures).',
        suggestedFix: 'Replace this secret with a new one, and load it from the environment or a secret manager.',
      });
    }
    for (const { extensions, pattern, ...finding } of LINE_RULES) {
      if (extensions.includes(extension) && pattern.test(line)) findings.push({ ...finding, lineStart: index + 1 });
    }
  });

  return findings;
}
