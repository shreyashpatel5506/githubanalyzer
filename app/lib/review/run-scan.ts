import { randomUUID } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { errorMessage } from '@/app/lib/errors';
import { runAI } from '@/app/lib/ai-client'
import { extractScore, extractSection, parseBullets, parseFixPlan } from '@/app/lib/ai-findings'
import { getUsage } from '@/app/lib/billing'
import { octokitFor, readGitHubToken } from '@/app/lib/github-server'
import { scanRepositoryFiles, type SmellWithFile } from '@/app/lib/scanner/codeScanner'
import { RULES_VERSION } from '@/app/lib/scanner/scanConfig'
import { buildScanPrompt, fallbackScores } from '@/app/lib/scanner/scanReport'
import { resolveUserPlan } from '@/app/lib/entitlements'
import { healthScore } from '@/app/lib/repo-analysis'
import { failScan } from '@/app/lib/scan-status'
import { withTimeLimit } from '@/app/lib/time-limit'
import { matchFindings } from './match'
import { refreshPullRequests } from './pull-requests'
import { loadBaseline, loadTracked, toScanned, type StoredFinding } from './store'

/** Reading files and the AI review stop before that, so the result can still be saved. */
const READ_LIMIT_MS = 150_000;
const AI_LIMIT_MS = 75_000;

/** The scan could not produce a trustworthy result. The message is shown to the user. */
class ScanError extends Error {}

function normalizeSeverity(value?: string) {
    const v = (value || '').toLowerCase();
    if (v === 'critical' || v === 'high' || v === 'medium' || v === 'low') return v;
    if (v === 'warning' || v === 'error') return 'medium';
    return 'low';
}

function normalizeCodeSmellSeverity(value?: string): 'low' | 'medium' | 'high' {
    const severity = normalizeSeverity(value);
    if (severity === 'critical') return 'high';
    if (severity === 'high' || severity === 'medium' || severity === 'low') return severity;
    return 'low';
}

async function ensureAndIncrementDetailedUsage(supabase: SupabaseClient, userId: string) {
    const usage = await getUsage(supabase, { user_id: userId });

    const columns = ['deep_scans', 'eslint_analyses', 'code_smell_scans', 'bug_detections', 'security_scans'];
    for (const column of columns) {
        const { error } = await supabase.rpc('increment_usage', {
            row_id: usage.id,
            column_name: column,
        });
        if (error) {
            console.warn(`[Worker] Failed to increment usage column ${column}:`, error.message);
        }
    }
}

export type ScanRun = { ok: true } | { ok: false; status: number; error: string };

/** Reads the repository, saves its findings and compares them with the last good scan of the same branch. */
export async function runScan(supabase: SupabaseClient, scanId: string): Promise<ScanRun> {
    console.log(`[Worker] Starting analysis for scan: ${scanId}`)

    try {
        // 1. Fetch Scan Details & Joined Repo Info
        // Schema: repo_scans -> repositories (repo_id)
        const { data: scan, error: fetchError } = await supabase
            .from('repo_scans')
            .select('*, repositories(*)')
            .eq('id', scanId)
            .single()

        if (fetchError || !scan) {
            console.error('Scan not found:', scanId)
            return { ok: false, status: 404, error: 'Scan not found' };
        }

        // Only one run may work on a scan. A second call has nothing to do.
        const { data: claimed, error: claimError } = await supabase.from('repo_scans')
            .update({ status: 'processing', started_at: new Date().toISOString() })
            .eq('id', scanId).in('status', ['pending', 'queued']).select('id');
        if (claimError) throw new Error(claimError.message);
        if (claimed.length === 0) return { ok: true };

        const repo = scan.repositories;
        if (!repo) throw new Error("Repository data missing linked to scan");

        // 2. Scan the files through the GitHub API
        const userId: string | null = scan.requested_by_user_id;
        const githubToken = userId ? await readGitHubToken(supabase, userId) : null;
        // "Review changes" reads only what changed since the last good scan, and keeps its written summary.
        const earlier = scan.mode === 'changes' && userId
            ? await loadBaseline(supabase, userId, repo.id, scan.branch ?? repo.default_branch ?? 'main') : null;
        const reusable = earlier?.rulesVersion === RULES_VERSION ? earlier : null;

        const [repoOwner, repoName] = repo.full_name.split('/');
        const realScan = await scanRepositoryFiles(repoOwner, repoName, {
            branch: scan.branch,
            token: githubToken,
            planTier: userId ? await resolveUserPlan(userId, supabase) : 'free',
            previous: reusable && { files: reusable.files, findings: reusable.findings.map(toScanned) },
            timeLimitMs: READ_LIMIT_MS,
        });

        // Never guess findings for code that was not read.
        if (realScan.timedOut && realScan.incomplete) {
            throw new ScanError('This repository took too long to read. Please try again in a few minutes.');
        }
        if (realScan.incomplete) {
            console.warn('[Worker] Repository could not be read:', realScan.errors);
            throw new ScanError('We could not read this repository from GitHub. Please sign in again or try again in a few minutes.');
        }
        if (realScan.filesAnalyzed === 0) {
            throw new ScanError('This repository has no files that ClarityCode can scan.');
        }

        const counts = {
            bugs: realScan.bugs.length, security: realScan.securityIssues.length, smells: realScan.codeSmells.length,
        };
        const health = healthScore(counts, realScan.filesAnalyzed);

        // 3. AI narrative, based on the scan results. The scan is still useful without it.
        // The Review Agent does not ask for one.
        let analysis = reusable?.summary ?? '';
        if (!analysis && scan.source !== 'agent') {
            try {
                analysis = await withTimeLimit(runAI(buildScanPrompt(repo, realScan, health)), AI_LIMIT_MS);
            } catch (aiError) {
                console.warn('[Worker] AI summary generation failed, continuing without it:', errorMessage(aiError, 'unknown'));
            }
        }

        // 4. Parse the AI scores and sections
        const scoreBlock = extractSection(analysis, "Project Trajectory Scores");
        const fallback = fallbackScores(counts, health);
        // Kept between 1 and 10. Without an AI score, the scan results decide.
        const score = (label: string, own: number | null) => {
            const value = extractScore(scoreBlock, label) ?? own;
            return value === null ? null : Math.min(10, Math.max(1, value));
        };
        const scores = {
            maintainability: score("Maintainability", fallback.maintainability),
            security: score("Security", fallback.security),
            documentation: score("Documentation", null),
            scalability: score("Scalability", null),
            codeQuality: score("Code Quality", fallback.codeQuality),
        }

        const sections = {
            executiveVerdict: extractSection(analysis, "Overall Verdict")
                || `Scanned ${realScan.filesAnalyzed} files: ${counts.bugs} bugs, ${counts.security} security issues and ${counts.smells} code smells. The AI review was not available for this scan.`,
            strengths: parseBullets(extractSection(analysis, "Strengths Worth Preserving")),
            criticalGaps: parseBullets(extractSection(analysis, "What Is Blocking This Repo From Being Production-Grade")),
            areasForImprovement: parseBullets(extractSection(analysis, "High-Impact Improvements (No Feature Cuts)")),
            fixPlan48h: parseFixPlan(extractSection(analysis, "48-Hour Maintainer Fix Plan")),
            careerImpact: extractSection(analysis, "Career Impact"),
        }


        // The row and the snapshot share one ID, so a finding always keeps its own file and line.
        const withId = (findings: SmellWithFile[]) => findings.map((finding) => ({ ...finding, findingId: randomUUID() }));
        const codeSmells = withId(realScan.codeSmells);
        const bugs = withId(realScan.bugs);
        const securityIssues = withId(realScan.securityIssues);

        // Map real scan results to DB rows
        const codeSmellRows = codeSmells.map((s) => ({
            id: s.findingId,
            repo_scan_id: scanId,
            file_path: s.file,
            rule_id: s.id,
            severity: normalizeCodeSmellSeverity(s.severity),
            category: s.category,
            message: s.message,
            line: s.lineStart,
            column_number: null,
        }));

        const bugRows = bugs.map((s) => ({
            id: s.findingId,
            repo_scan_id: scanId,
            file_path: s.file,
            description: s.message,
            confidence_score: s.confidence,
        }));

        const securityRows = securityIssues.map((s) => ({
            id: s.findingId,
            repo_scan_id: scanId,
            severity: normalizeCodeSmellSeverity(s.severity),
            issue_type: s.id,
            description: s.message,
            remediation: s.suggestedFix || 'Apply secure coding practices.',
        }));

        await Promise.all([
            supabase.from('code_smells').delete().eq('repo_scan_id', scanId),
            supabase.from('bugs').delete().eq('repo_scan_id', scanId),
            supabase.from('security_issues').delete().eq('repo_scan_id', scanId),
            supabase.from('eslint_reports').delete().eq('repo_scan_id', scanId),
        ]);

        if (codeSmellRows.length > 0) {
            const { error } = await supabase.from('code_smells').insert(codeSmellRows);
            if (error) throw new Error(`Failed to insert code smells: ${error.message}`);
        }
        if (bugRows.length > 0) {
            const { error } = await supabase.from('bugs').insert(bugRows);
            if (error) throw new Error(`Failed to insert bugs: ${error.message}`);
        }
        if (securityRows.length > 0) {
            const { error } = await supabase.from('security_issues').insert(securityRows);
            if (error) throw new Error(`Failed to insert security issues: ${error.message}`);
        }

        const eslintTotalErrors = bugRows.length + securityRows.filter((r) => r.severity === 'high').length;
        const eslintTotalWarnings = codeSmellRows.length + securityRows.filter((r) => r.severity === 'medium' || r.severity === 'low').length;

        await supabase.from('eslint_reports').insert({
            repo_scan_id: scanId,
            total_errors: eslintTotalErrors,
            total_warnings: eslintTotalWarnings,
            rule_summary: {
                code_smells: codeSmellRows.length,
                bugs: bugRows.length,
                security_issues: securityRows.length,
                files_analyzed: realScan.filesAnalyzed,
                scan_source: 'static_analysis',
            },
            raw_output: {
                statistics: realScan.statistics,
                errors: realScan.errors,
                report: realScan.report,
            },
        });

        // 6. Find out which problems are the same as before, then save everything in one step.
        const all = [...codeSmells, ...bugs, ...securityIssues];
        for (let attempt = 1; ; attempt++) {
            const base = userId ? await loadBaseline(supabase, userId, repo.id, realScan.branch) : null;
            const known = userId ? await loadTracked(supabase, userId, repo.id, realScan.branch) : [];
            const paths = realScan.coverage?.listCut ? null : new Set(realScan.filePaths);
            const { matches, missing } = matchFindings(
                known,
                all.map((s) => ({ rule: s.id, file: s.file, line: s.lineStart, identity: s.identity!, context: s.context! })),
                { read: Object.fromEntries(Object.entries(realScan.files).map(([path, { sha }]) => [path, sha])), all: paths },
                base && { read: Object.fromEntries(Object.entries(base.files).map(([path, { sha }]) => [path, sha])), all: base.paths && new Set(base.paths) },
                base?.rulesVersion === RULES_VERSION,
            );
            const tracked = new Map(all.map((s, index) => [s.findingId, { ...matches[index], trackId: matches[index].trackId ?? randomUUID() }]));
            const forSnapshot = (findings: typeof all): StoredFinding[] => findings.map((s) => ({
                id: s.id,
                findingId: s.findingId,
                ...tracked.get(s.findingId)!,
                fileName: s.file,
                fileSha: s.fileSha,
                line: s.lineStart,
                lineEnd: s.lineEnd,
                severity: s.severity,
                category: s.category,
                confidence: s.confidence,
                needsContext: Boolean(s.needsContext),
                trigger: s.trigger,
                explanation: s.message,
                suggestedFix: s.suggestedFix,
                identity: s.identity,
                context: s.context,
            }));

            const { error: oldSnapshot } = await supabase.from('scan_snapshots').delete().eq('repo_scan_id', scanId);
            if (oldSnapshot) throw new Error(oldSnapshot.message);
            const { error: snapError } = await supabase.from('scan_snapshots').insert({
                repo_scan_id: scanId,
                file_tree: {
                    filesAnalyzed: realScan.filesAnalyzed, branch: realScan.branch, coverage: realScan.coverage,
                    files: realScan.files, paths: paths && realScan.filePaths, reusedFiles: realScan.reusedFiles,
                },
                metrics: {
                    scores,
                    sections,
                    statistics: realScan.statistics,
                    findings: { code_smells: forSnapshot(codeSmells), bugs: forSnapshot(bugs), security_issues: forSnapshot(securityIssues) },
                    report: realScan.report,
                    raw: analysis,
                },
            });
            if (snapError) throw new Error(snapError.message);

            const typeOf = { maintainability: 'code-smell', performance: 'code-smell', reliability: 'bug', security: 'security' } as const;
            const { data: outcome, error: saveError } = await supabase.rpc('complete_review', {
                p_scan_id: scanId, p_expected: base?.scanId ?? null, p_base: base?.scanId ?? null,
                p_commit: realScan.commitSha, p_branch: realScan.branch, p_rules: RULES_VERSION,
                p_seen: all.map((s) => ({
                    id: tracked.get(s.findingId)!.trackId, type: typeOf[s.category], rule: s.id, file_path: s.file, line: s.lineStart,
                    identity: s.identity, context: s.context, is_new: tracked.get(s.findingId)!.state === 'new',
                })),
                p_missing: missing,
            });
            if (saveError) throw new Error(saveError.message);
            if (outcome === 'completed') break;
            // Another scan of this branch finished in between, so compare with that one.
            if (outcome !== 'conflict' || attempt === 3) throw new Error(`Scan could not be saved: ${outcome}`);
        }

        if (userId) {
            await ensureAndIncrementDetailedUsage(supabase, userId);
            // The scan is complete without this. The next scan or page view tries again.
            if (githubToken) {
                await refreshPullRequests(supabase, octokitFor(githubToken, userId), { userId, repoId: repo.id, owner: repoOwner, repo: repoName })
                    .catch((error) => console.error('[Worker] Pull requests could not be checked:', errorMessage(error, 'unknown')));
            }
        }

        console.log(`[Worker] Analysis completed for ${scanId}. Files analyzed: ${realScan.filesAnalyzed}, Smells: ${realScan.smells.length}`);
        return { ok: true };

    } catch (error: unknown) {
        // Only our own messages are written for users.
        const message = error instanceof ScanError ? error.message : 'The scan could not be completed. Please try again.';
        console.error('Worker failed:', errorMessage(error, 'Scan failed'));
        await failScan(supabase, scanId, message);

        return { ok: false, status: 500, error: message };
    }
}
