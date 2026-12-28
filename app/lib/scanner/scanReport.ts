import type { ScanResult, SmellWithFile } from './codeScanner';

type RepoInfo = { name: string; language?: string | null; stars?: number | null; forks?: number | null };
type Counts = { bugs: number; security: number; smells: number };

const MAX_FINDINGS = 25;

/** "rule (severity) in 12 places, for example src/a.ts:4" for the most serious rules. */
function describe(findings: SmellWithFile[]): string {
  const rules = new Map<string, SmellWithFile[]>();
  for (const finding of findings) rules.set(finding.id, [...(rules.get(finding.id) || []), finding]);
  const rank = { critical: 0, high: 1, medium: 2, low: 3 };
  return [...rules.values()]
    .sort(([a], [b]) => rank[a.severity] - rank[b.severity])
    .slice(0, MAX_FINDINGS)
    .map((group) => {
      const examples = group.slice(0, 3).map(({ file, lineStart }) => `${file}:${lineStart}`).join(', ');
      return `- ${group[0].id} (${group[0].severity}), ${group.length} found, for example ${examples}`;
    })
    .join('\n') || '- None';
}

/** Facts about the repository. File contents are not sent, only names, counts and findings. */
function repositoryFacts(scan: ScanResult): string {
  const paths = scan.filePaths;
  const has = (pattern: RegExp) => (paths.some((path) => pattern.test(path)) ? 'yes' : 'no');
  const folders = [...new Set(paths.filter((path) => path.includes('/')).map((path) => path.split('/')[0]))].slice(0, 20);
  const types = new Map<string, number>();
  for (const path of paths) {
    const extension = path.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
    if (extension) types.set(extension, (types.get(extension) || 0) + 1);
  }
  const topTypes = [...types].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([type, count]) => `${type}: ${count}`);

  return `- Files in repository: ${paths.length}, files scanned: ${scan.filesAnalyzed}
- File types: ${topTypes.join(', ') || 'unknown'}
- Top folders: ${folders.join(', ') || 'none'}
- README: ${has(/^readme(\.|$)/i)}, license: ${has(/^licen[sc]e(\.|$)/i)}, docs folder: ${has(/^docs?\//i)}
- Tests: ${has(/(^|\/)(tests?|__tests__|spec)\/|[._-](test|spec)\./i)}, CI: ${has(/^\.github\/workflows\/|^\.gitlab-ci|^jenkinsfile/i)}, Docker: ${has(/(^|\/)dockerfile/i)}
- Average complexity per file: ${scan.statistics.averageComplexity}`;
}

export function buildScanPrompt(repo: RepoInfo, scan: ScanResult, health: number): string {
  return `
You are a Principal Engineer, Open Source Maintainer, and Hiring Manager.

Review this GitHub repository as if YOU are responsible for its success.

Repository:
- Name: ${repo.name}
- Main language: ${repo.language || 'Unknown'}
- Stars: ${repo.stars || 0}
- Forks: ${repo.forks || 0}

Facts from the repository:
${repositoryFacts(scan)}

Results of the code scan (health ${health}/100):
Security issues: ${scan.securityIssues.length}
${describe(scan.securityIssues)}
Bugs: ${scan.bugs.length}
${describe(scan.bugs)}
Code smells: ${scan.codeSmells.length}
${describe(scan.codeSmells)}

CRITICAL RULES:
- Base every statement and score on the facts and results above. Name real files from them.
- You have not seen the source code. Do not invent files, features or problems.
- The scan is automatic, so a finding can be a false alarm. Say "check" where you are not sure.
- Speak with ownership ("If I were maintaining this repo...")
- No AI fluff, no generic praise
- Scores are from 1 to 10. Use the full range.
- Do NOT judge, guide like a mentor
- Simple English + light Hinglish allowed
- No JSON, ONLY markdown

RETURN IN THIS EXACT FORMAT:

## Overall Verdict

## Project Trajectory Scores
Maintainability: X/10
Security: X/10
Documentation: X/10
Scalability: X/10
Code Quality: X/10

## What Is Blocking This Repo From Being Production-Grade
- **Title**: explanation
- **Title**: explanation

## Strengths Worth Preserving
- **Title**: explanation
- **Title**: explanation

## High-Impact Improvements (No Feature Cuts)
- **Title**: explanation
- **Title**: explanation

## 48-Hour Maintainer Fix Plan
Hour 0–6 (Critical)
Hour 6–12 (High)
Hour 12–24 (Medium)
Hour 24–48 (Polish)

## Career Impact
`;
}

/** Scores taken from the findings, for when the AI gives none. */
export function fallbackScores(counts: Counts, health: number) {
  const fromHealth = Math.max(1, Math.round(health / 10));
  return {
    maintainability: fromHealth,
    security: Math.max(1, 10 - counts.security * 2),
    codeQuality: fromHealth,
  };
}
