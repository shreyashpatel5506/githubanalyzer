import type { SupabaseClient } from '@supabase/supabase-js';
import type { ScannedFile, SmellWithFile } from '../scanner/codeScanner';
import type { ScanCoverage } from '../scanner/coverage';
import type { FindingState, Tracked } from './match';

/** One finding as a scan saved it. Scans from before the release review have no trackId. */
export type StoredFinding = {
    /** The rule. */
    id: string;
    findingId: string;
    trackId?: string;
    state?: FindingState;
    /** True when it could be one of several earlier findings. */
    unclear?: boolean;
    fileName: string;
    fileSha?: string;
    line: number;
    lineEnd?: number;
    severity: SmellWithFile['severity'];
    category?: SmellWithFile['category'];
    confidence?: number;
    needsContext?: boolean;
    trigger?: string;
    explanation: string;
    suggestedFix?: string;
    identity?: string;
    context?: string;
};

export type Review = {
    scanId: string;
    commitSha: string | null;
    branch: string;
    rulesVersion: string | null;
    baseScanId: string | null;
    source: string;
    scannedAt: string;
    coverage: ScanCoverage | null;
    files: Record<string, ScannedFile>;
    /** Every file of the repository, or null when the list was not complete. */
    paths: string[] | null;
    findings: StoredFinding[];
    /** The text the AI wrote about the repository. */
    summary: string;
};

/** Reads one completed scan. The caller must have checked whose scan it is. */
export async function loadReview(supabase: SupabaseClient, scanId: string): Promise<Review | null> {
    const [{ data: scan, error }, { data: snapshot, error: snapshotError }] = await Promise.all([
        supabase.from('repo_scans').select('id, commit_sha, branch, rules_version, base_scan_id, source, completed_at, created_at').eq('id', scanId).eq('status', 'completed').maybeSingle(),
        supabase.from('scan_snapshots').select('file_tree, metrics').eq('repo_scan_id', scanId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    ]);
    if (error || snapshotError) throw new Error((error ?? snapshotError)!.message);
    if (!scan || !snapshot) return null;
    const tree = snapshot.file_tree as { branch?: string; coverage?: ScanCoverage; files?: Review['files']; paths?: string[] | null };
    const metrics = snapshot.metrics as { findings?: Record<string, StoredFinding[]>; raw?: string } | null;
    return {
        scanId: scan.id, commitSha: scan.commit_sha, branch: scan.branch ?? tree.branch ?? 'main', rulesVersion: scan.rules_version, baseScanId: scan.base_scan_id,
        source: scan.source, scannedAt: scan.completed_at ?? scan.created_at, coverage: tree.coverage ?? null, files: tree.files ?? {}, paths: tree.paths ?? null,
        findings: Object.values(metrics?.findings ?? {}).flat(), summary: metrics?.raw ?? '',
    };
}

/** The last good scan of one branch, for one person. */
export async function loadBaseline(supabase: SupabaseClient, userId: string, repoId: string, branch: string): Promise<Review | null> {
    const { data, error } = await supabase.from('review_baselines').select('scan_id')
        .eq('user_id', userId).eq('repo_id', repoId).eq('branch', branch).maybeSingle();
    if (error) throw new Error(error.message);
    return data ? loadReview(supabase, data.scan_id) : null;
}

export async function loadTracked(supabase: SupabaseClient, userId: string, repoId: string, branch: string): Promise<Tracked[]> {
    const { data, error } = await supabase.from('tracked_findings').select('id, rule, file_path, line, identity, context, status')
        .eq('user_id', userId).eq('repo_id', repoId).eq('branch', branch).in('status', ['open', 'not_checked']).limit(5000);
    if (error) throw new Error(error.message);
    return data as Tracked[];
}

/** Back to the form the scanner gives, for files that did not change. */
export function toScanned(finding: StoredFinding): SmellWithFile {
    return {
        id: finding.id, severity: finding.severity, category: finding.category ?? 'maintainability', lineStart: finding.line, lineEnd: finding.lineEnd,
        message: finding.explanation, confidence: finding.confidence ?? 0.5, suggestedFix: finding.suggestedFix, trigger: finding.trigger, needsContext: finding.needsContext,
        file: finding.fileName, fileSha: finding.fileSha, identity: finding.identity, context: finding.context,
    };
}
