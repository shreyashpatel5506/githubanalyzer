import { Octokit } from 'octokit';
import { filterFilesForScanning, FileEntry } from './fileFilter';
import { detectSmells, Smell } from './smellDetectors';
import { getScanLimits } from './scanConfig';
import { analyzeDatabaseArtifacts } from './databaseAnalyzer';
import type { ScanCoverage } from './coverage';
import { placesIn } from '../review/identity';
import { TimeLimitError, withTimeLimit } from '../time-limit';

const PARALLEL_DOWNLOADS = 8;

export interface ScanOptions {
  branch?: string | null;
  token?: string | null;
  planTier?: string;
  /** Stops reading files after this long. The files read until then are still scanned. */
  timeLimitMs?: number;
  /** An earlier scan with the same rules. Files that did not change since then are not read again. */
  previous?: PreviousScan | null;
}

/** What a scan saves about each file it read. */
export type ScannedFile = { sha: string; complexity: number };
export type PreviousScan = { files: Record<string, ScannedFile>; findings: SmellWithFile[] };

export interface SmellWithFile extends Smell {
  file: string;
  /** Git's ID of the scanned file content. Shows later if the file changed. */
  fileSha?: string;
  /** See review/identity.ts. */
  identity?: string;
  context?: string;
}

export interface ScanResult {
  owner: string;
  repo: string;
  branch: string;
  /** The exact revision that was read. */
  commitSha: string | null;
  /** Files that were read, in this scan or unchanged since the previous one. */
  files: Record<string, ScannedFile>;
  /** Files that were not read again, because their content is the same. */
  reusedFiles: number;
  timestamp: string;
  filesAnalyzed: number;
  /** Paths of every file in the repository, scanned or not. */
  filePaths: string[];
  coverage: ScanCoverage | null;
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
  const { branch = null, token = null, planTier = 'free', timeLimitMs = 150_000, previous = null } = options;
  const deadline = Date.now() + timeLimitMs;
  const inTime = <T>(work: Promise<T>) => withTimeLimit(work, deadline - Date.now());
  const limits = getScanLimits(planTier);

  const result: ScanResult = {
    owner,
    repo,
    branch: branch || 'main',
    commitSha: null,
    files: {},
    reusedFiles: 0,
    timestamp: new Date().toISOString(),
    filesAnalyzed: 0,
    filePaths: [],
    coverage: null,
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
    let listCut = false;
    try {
      // Every file is read from this one commit, also when someone pushes during the scan.
      const { data: head } = await inTime(octokit.rest.git.getRef({ owner, repo, ref: `heads/${targetBranch}` }));
      result.commitSha = head.object.sha;
      const { data: treeData } = await inTime(octokit.rest.git.getTree({
        owner,
        repo,
        tree_sha: result.commitSha,
        recursive: '1',
      }));

      listCut = Boolean(treeData.truncated);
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
    const { scannable, stats } = filterFilesForScanning(treeItems, {
      maxFiles: limits.maxFiles,
      maxFileSize: limits.maxFileSize,
    });

    if (scannable.length === 0) {
      result.errors.push('No scannable files found in this repository.');
      return result;
    }

    // Checks of SQL files look at all files together, so such a repository is always read completely.
    const mayReuse = previous !== null && !treeItems.some(({ path }) => path.toLowerCase().endsWith('.sql'));
    const unchanged = (file: FileEntry) => mayReuse && !!file.sha && previous.files[file.path]?.sha === file.sha;

    // 4. Fetch the files a few at a time, then analyze them in a fixed order
    let totalComplexity = 0;
    const contents = new Array<string | null>(scannable.length).fill(null);
    const shas = new Map<string, string | undefined>();
    let next = 0;
    let failed = 0;
    let read = 0;
    let lastError = '';
    const download = async () => {
      while (next < scannable.length && Date.now() < deadline) {
        const index = next++;
        if (unchanged(scannable[index])) { read++; continue; }
        try {
          const { data } = await octokit.rest.repos.getContent({ owner, repo, path: scannable[index].path, ref: result.commitSha! });
          const encoded = Array.isArray(data) ? undefined : (data as { content?: string }).content;
          read++;
          if (!Array.isArray(data)) shas.set(scannable[index].path, data.sha);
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

    const add = (finding: SmellWithFile) => {
      result.smells.push(finding);
      if (finding.category === 'security') result.securityIssues.push(finding);
      else if (finding.category === 'reliability') result.bugs.push(finding);
      else result.codeSmells.push(finding);
    };
    const fetchedFiles: Array<{ path: string; content: string }> = [];
    scannable.forEach((file, index) => {
      if (unchanged(file)) {
        result.files[file.path] = previous!.files[file.path];
        result.filesAnalyzed++;
        result.reusedFiles++;
        totalComplexity += result.files[file.path].complexity;
        for (const finding of previous!.findings) if (finding.file === file.path) add(finding);
        return;
      }
      const content = contents[index];
      if (content === null) {
        // Read, and empty. Nothing in it can be a problem.
        const sha = shas.get(file.path);
        if (sha) result.files[file.path] = { sha, complexity: 0 };
        return;
      }
      fetchedFiles.push({ path: file.path, content });

      const analysis = detectSmells(content, file.path);
      result.filesAnalyzed++;
      totalComplexity += analysis.metrics.complexity;

      const fileSha = shas.get(file.path);
      if (fileSha) result.files[file.path] = { sha: fileSha, complexity: analysis.metrics.complexity };
      const place = placesIn(content, file.path);
      for (const smell of analysis.smells) add({ ...smell, file: file.path, fileSha, ...place(smell.id, smell.lineStart, smell.lineEnd) });
    });

    result.coverage = {
      total: treeItems.length,
      scanned: result.filesAnalyzed,
      unsupportedType: stats.byReason.invalidExtension,
      excludedFolder: stats.byReason.excludedDirectory,
      tooLarge: stats.byReason.fileTooLarge,
      overLimit: stats.byReason.maxFilesReached,
      unreadable: unread,
      empty: scannable.length - unread - result.filesAnalyzed,
      listCut,
    };

    // 4b. Cross-file database-aware analysis
    const contentOf = new Map(fetchedFiles.map(({ path, content }) => [path, content]));
    const dbFindings = analyzeDatabaseArtifacts(fetchedFiles);
    for (const finding of dbFindings) {
      const content = contentOf.get(finding.file)!;
      add({ ...finding, fileSha: shas.get(finding.file), ...placesIn(content, finding.file)(finding.id, finding.lineStart) });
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
