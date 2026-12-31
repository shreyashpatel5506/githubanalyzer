import { Octokit } from 'octokit';
import { filterFilesForScanning, FileEntry } from './fileFilter';
import { detectSmells, Smell } from './smellDetectors';
import { getScanLimits } from './scanConfig';
import { analyzeDatabaseArtifacts } from './databaseAnalyzer';
import { TimeLimitError, withTimeLimit } from '../time-limit';

const PARALLEL_DOWNLOADS = 8;

export interface ScanOptions {
  branch?: string | null;
  token?: string | null;
  planTier?: string;
  /** Stops reading files after this long. The files read until then are still scanned. */
  timeLimitMs?: number;
}

export interface SmellWithFile extends Smell {
  file: string;
}

export interface ScanResult {
  owner: string;
  repo: string;
  branch: string;
  timestamp: string;
  filesAnalyzed: number;
  /** Paths of every file in the repository, scanned or not. */
  filePaths: string[];
  /** True when the repository could not be read well enough to trust the result. */
  incomplete: boolean;
  /** True when the time limit was reached before every file was read. */
  timedOut: boolean;
  smells: SmellWithFile[];
  bugs: SmellWithFile[];
  securityIssues: SmellWithFile[];
  codeSmells: SmellWithFile[];
  statistics: {
    totalSmells: number;
    byCategory: Record<string, number>;
    bySeverity: Record<string, number>;
    averageComplexity: number;
  };
  errors: string[];
  report: {
    generatedAt: string;
    totals: {
      smells: number;
      bugs: number;
      security: number;
      filesAnalyzed: number;
    };
  };
}

export async function scanRepositoryFiles(
  owner: string,
  repo: string,
  options: ScanOptions = {}
): Promise<ScanResult> {
  const { branch = null, token = null, planTier = 'free', timeLimitMs = 150_000 } = options;
  const deadline = Date.now() + timeLimitMs;
  const inTime = <T>(work: Promise<T>) => withTimeLimit(work, deadline - Date.now());
  const limits = getScanLimits(planTier);

  const result: ScanResult = {
    owner,
    repo,
    branch: branch || 'main',
    timestamp: new Date().toISOString(),
    filesAnalyzed: 0,
    filePaths: [],
    incomplete: false,
    timedOut: false,
    smells: [],
    bugs: [],
    securityIssues: [],
    codeSmells: [],
    statistics: {
      totalSmells: 0,
      byCategory: {},
      bySeverity: {},
      averageComplexity: 0,
    },
    errors: [],
    report: {
      generatedAt: new Date().toISOString(),
      totals: {
        smells: 0,
        bugs: 0,
        security: 0,
        filesAnalyzed: 0,
      },
    },
  };

  try {
    const octokit = new Octokit({ auth: token || undefined });

    // 1. Get default branch if not specified
    let targetBranch = branch;
    if (!targetBranch) {
      try {
        const { data: repoData } = await inTime(octokit.rest.repos.get({ owner, repo }));
        targetBranch = repoData.default_branch;
      } catch {
        targetBranch = 'main';
      }
    }
    result.branch = targetBranch;

    // 2. Fetch repo tree (recursive)
    let treeItems: FileEntry[] = [];
    try {
      const { data: treeData } = await inTime(octokit.rest.git.getTree({
        owner,
        repo,
        tree_sha: targetBranch,
        recursive: '1',
      }));

      treeItems = (treeData.tree || [])
        .filter((item) => item.type === 'blob')
        .map((item) => ({
          path: item.path!,
          size: item.size || 0,
          sha: item.sha!,
          url: item.url,
        }));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unknown tree fetch error';
      result.incomplete = true;
      result.timedOut = err instanceof TimeLimitError;
      result.errors.push(`Failed to fetch repository tree: ${message}`);
      return result;
    }

    result.filePaths = treeItems.map(({ path }) => path);

    // 3. Filter files
    const { scannable } = filterFilesForScanning(treeItems, {
      maxFiles: limits.maxFiles,
      maxFileSize: limits.maxFileSize,
    });

    if (scannable.length === 0) {
      result.errors.push('No scannable files found in this repository.');
      return result;
    }

    // 4. Fetch the files a few at a time, then analyze them in a fixed order
    let totalComplexity = 0;
    const contents = new Array<string | null>(scannable.length).fill(null);
    let next = 0;
    let failed = 0;
    let read = 0;
    let lastError = '';
    const download = async () => {
      while (next < scannable.length && Date.now() < deadline) {
        const index = next++;
        try {
          const { data } = await octokit.rest.repos.getContent({ owner, repo, path: scannable[index].path, ref: targetBranch! });
          const encoded = Array.isArray(data) ? undefined : (data as { content?: string }).content;
          read++;
          if (encoded) contents[index] = Buffer.from(encoded, 'base64').toString('utf-8');
        } catch (err: unknown) {
          failed++;
          lastError = err instanceof Error ? err.message : 'Unknown error';
        }
      }
    };
    try {
      await inTime(Promise.all(Array.from({ length: PARALLEL_DOWNLOADS }, download)));
    } catch (err: unknown) {
      if (!(err instanceof TimeLimitError)) throw err;
    }
    const unread = scannable.length - read;
    result.timedOut = unread > failed;
    if (result.timedOut) result.errors.push(`Time limit reached: ${read} of ${scannable.length} files were read.`);

    if (failed > 0) result.errors.push(`${failed} of ${scannable.length} files could not be read: ${lastError}`);
    // Results from less than half of the files would look better than the repository is.
    result.incomplete = unread > scannable.length / 2;

    const fetchedFiles: Array<{ path: string; content: string }> = [];
    scannable.forEach((file, index) => {
      const content = contents[index];
      if (content === null) return;
      fetchedFiles.push({ path: file.path, content });

      const analysis = detectSmells(content, file.path);
      result.filesAnalyzed++;
      totalComplexity += analysis.metrics.complexity;

      for (const smell of analysis.smells) {
        const enriched: SmellWithFile = { ...smell, file: file.path };
        result.smells.push(enriched);

        if (smell.category === 'security') result.securityIssues.push(enriched);
        else if (smell.category === 'reliability') result.bugs.push(enriched);
        else result.codeSmells.push(enriched);
      }
    });

    // 4b. Cross-file database-aware analysis
    const dbFindings = analyzeDatabaseArtifacts(fetchedFiles);
    for (const finding of dbFindings) {
      const enriched: SmellWithFile = {
        id: finding.id,
        severity: finding.severity,
        category: finding.category,
        lineStart: finding.lineStart,
        message: finding.message,
        confidence: finding.confidence,
        suggestedFix: finding.suggestedFix,
        file: finding.file,
      };

      result.smells.push(enriched);
      if (enriched.category === 'security') result.securityIssues.push(enriched);
      else if (enriched.category === 'reliability') result.bugs.push(enriched);
      else result.codeSmells.push(enriched);
    }

    // 5. Aggregate statistics
    result.statistics.totalSmells = result.smells.length;
    result.statistics.averageComplexity =
      result.filesAnalyzed > 0
        ? Number((totalComplexity / result.filesAnalyzed).toFixed(2))
        : 0;

    for (const smell of result.smells) {
      result.statistics.byCategory[smell.category] =
        (result.statistics.byCategory[smell.category] || 0) + 1;
      result.statistics.bySeverity[smell.severity] =
        (result.statistics.bySeverity[smell.severity] || 0) + 1;
    }

    result.report = {
      generatedAt: new Date().toISOString(),
      totals: {
        smells: result.codeSmells.length,
        bugs: result.bugs.length,
        security: result.securityIssues.length,
        filesAnalyzed: result.filesAnalyzed,
      },
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unknown scan error';
    result.incomplete = true;
    result.errors.push(`Scan error: ${message}`);
  }

  return result;
}
