export type NormalizedFinding = {
  id: string;
  /** Name of the scan rule. Empty for results of older scans. */
  rule: string;
  /** True when the scan saved which exact place this finding belongs to. */
  traceable: boolean;
  fileName: string;
  line: number;
  severity: 'critical' | 'high' | 'medium' | 'low';
  explanation: string;
  suggestedFix: string;
  source: 'db' | 'snapshot';
};

/** A row of code_smells, bugs or security_issues. Each table has only some of the columns. */
type FindingRow = {
  id?: string; file_path?: string | null; line?: number | null; severity?: string | null; rule_id?: string | null;
  message?: string | null; description?: string | null; confidence_score?: number | string | null;
  issue_type?: string | null; remediation?: string | null; suggested_fix?: string | null;
} | null | undefined;

type SnapshotFinding = {
  id?: string; findingId?: string; fileSha?: string; fileName?: string; file_path?: string; line?: number | string; severity?: string;
  explanation?: string; message?: string; suggestedFix?: string; suggested_fix?: string;
} | null;
type SnapshotMetrics = { findings?: Record<string, unknown> } | null | undefined;

const severityOrder: Record<string, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  warning: 2,
  low: 3,
  info: 3,
};

function clampSeverity(value: string | null | undefined): NormalizedFinding['severity'] {
  const s = (value || '').toLowerCase();
  if (s === 'critical' || s === 'high' || s === 'medium' || s === 'low') return s;
  if (s === 'warning' || s === 'error') return 'medium';
  return 'low';
}

export function sortBySeverity<T extends { severity?: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const sa = severityOrder[(a.severity || '').toLowerCase()] ?? 99;
    const sb = severityOrder[(b.severity || '').toLowerCase()] ?? 99;
    return sa - sb;
  });
}

export function normalizeCodeSmellRow(row: FindingRow): NormalizedFinding {
  const rule = row?.rule_id ? ` (${row.rule_id})` : '';
  return {
    id: String(row?.id || crypto.randomUUID()),
    rule: row?.rule_id || '',
    traceable: false,
    fileName: row?.file_path || 'unknown',
    line: Number(row?.line || 1),
    severity: clampSeverity(row?.severity),
    explanation: row?.message || `Code smell detected${rule}`,
    suggestedFix:
      row?.suggested_fix ||
      `Refactor the flagged block${rule} into smaller, testable units and remove duplicated logic.`,
    source: 'db',
  };
}

export function normalizeBugRow(row: FindingRow): NormalizedFinding {
  const score = Number(row?.confidence_score ?? 0.5);
  const severity = score >= 0.85 ? 'high' : score >= 0.6 ? 'medium' : 'low';
  return {
    id: String(row?.id || crypto.randomUUID()),
    rule: '',
    traceable: false,
    fileName: row?.file_path || 'unknown',
    line: Number(row?.line || 1),
    severity,
    explanation: row?.description || 'Potential bug detected.',
    suggestedFix:
      row?.suggested_fix ||
      'Add input validation, guard edge cases, and include a focused unit test for this execution path.',
    source: 'db',
  };
}

export function normalizeSecurityRow(row: FindingRow): NormalizedFinding {
  const issueType = row?.issue_type ? ` (${row.issue_type})` : '';
  return {
    id: String(row?.id || crypto.randomUUID()),
    rule: row?.issue_type || '',
    traceable: false,
    fileName: row?.file_path || 'unknown',
    line: Number(row?.line || 1),
    severity: clampSeverity(row?.severity),
    explanation: row?.description || `Security issue detected${issueType}`,
    suggestedFix:
      row?.remediation ||
      row?.suggested_fix ||
      `Apply secure-by-default controls and patch the vulnerable logic${issueType}.`,
    source: 'db',
  };
}

/**
 * 1 to 100, higher is better. Findings are weighed against the size of the
 * scanned code, so a large repository does not score 1 only for being large.
 */
export function healthScore(counts: { bugs: number; security: number; smells: number }, filesAnalyzed: number): number {
  const penalty = counts.bugs * 8 + counts.security * 12 + counts.smells * 3;
  return Math.max(1, Math.round(100 - penalty / Math.max(1, filesAnalyzed / 10)));
}

export function findingsFromSnapshot(metrics: SnapshotMetrics, key: 'code_smells' | 'bugs' | 'security_issues'): NormalizedFinding[] {
  const raw = metrics?.findings?.[key];
  if (!Array.isArray(raw)) return [];

  return raw.map((f: SnapshotFinding, idx: number) => ({
    // f.id is the rule, which several findings can share.
    id: f?.findingId || `snapshot-${key}-${idx}`,
    rule: f?.id || '',
    traceable: Boolean(f?.findingId && f.fileSha),
    fileName: f?.fileName || f?.file_path || 'unknown',
    line: Number(f?.line || 1),
    severity: clampSeverity(f?.severity),
    explanation: f?.explanation || f?.message || 'Issue detected during AI analysis.',
    suggestedFix: f?.suggestedFix || f?.suggested_fix || 'Apply the recommended refactor and validate with tests.',
    source: 'snapshot',
  }));
}

/**
 * The finding tables do not store every detail (security issues have no file or
 * line, bugs have no line or severity, and critical is saved as high). The scan snapshot does, so fill the gaps from it.
 * The database ID stays, because pull request creation looks the finding up by it.
 */
export function addDetails(rows: NormalizedFinding[], stored: NormalizedFinding[]): NormalizedFinding[] {
  const unused = [...stored];
  return rows.map((row) => {
    const exact = unused.findIndex((item) => item.id === row.id);
    // Older scans did not save the ID, so their text and file have to match.
    const index = exact !== -1 ? exact : unused.findIndex((item) =>
      item.explanation === row.explanation && (row.fileName === 'unknown' || item.fileName === row.fileName));
    if (index === -1) return row;
    const [match] = unused.splice(index, 1);
    return { ...row, rule: match.rule, traceable: exact !== -1 && match.traceable, fileName: match.fileName, line: match.line, severity: match.severity, suggestedFix: match.suggestedFix };
  });
}
