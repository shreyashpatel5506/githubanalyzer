
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/app/lib/supabase'
import { errorMessage } from '@/app/lib/errors';
import { runAI } from '@/app/lib/ai-client'
import { extractScore, extractSection, parseBullets, parseFixPlan } from '@/app/lib/ai-findings'
import { getUsage } from '@/app/lib/billing'
import { safeEqual, workerToken } from '@/app/lib/session-token'
import { scanRepositoryFiles } from '@/app/lib/scanner/codeScanner'
import { buildScanPrompt, fallbackScores } from '@/app/lib/scanner/scanReport'
import { resolveUserPlan } from '@/app/lib/entitlements'
import { healthScore } from '@/app/lib/repo-analysis'
import { failScan } from '@/app/lib/scan-status'
import { withTimeLimit } from '@/app/lib/time-limit'
import { decryptToken } from '@/app/lib/token-crypto'

/** Seconds. The longest run Vercel allows on the Hobby plan. */
export const maxDuration = 300;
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

async function ensureAndIncrementDetailedUsage(supabase: ReturnType<typeof createAdminClient>, userId: string) {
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

/* ---------------- WORKER API ---------------- */

/** Called only by /api/scan/enqueue, which proves itself with the worker token. */
export async function POST(req: Request) {
    if (!safeEqual(req.headers.get('authorization') || '', `Bearer ${workerToken()}`)) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const { scanId } = await req.json().catch(() => ({}))

    if (!scanId) {
        return NextResponse.json({ error: 'Scan ID required' }, { status: 400 })
    }

    console.log(`[Worker] Starting analysis for scan: ${scanId}`)

    const supabase = createAdminClient()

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
            return NextResponse.json({ error: 'Scan not found' }, { status: 404 })
        }

        // Update status to processing
        await supabase.from('repo_scans').update({ status: 'processing', started_at: new Date().toISOString() }).eq('id', scanId)

        const repo = scan.repositories;
        if (!repo) throw new Error("Repository data missing linked to scan");

        // 2. Scan the files through the GitHub API
        let githubToken: string | null = null;
        if (scan.requested_by_user_id) {
            const { data: identity } = await supabase
                .from('github_identities')
                .select('access_token')
                .eq('user_id', scan.requested_by_user_id)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();
            githubToken = decryptToken(identity?.access_token);
        }

        const [repoOwner, repoName] = repo.full_name.split('/');
        const realScan = await scanRepositoryFiles(repoOwner, repoName, {
            token: githubToken,
            planTier: scan.requested_by_user_id ? await resolveUserPlan(scan.requested_by_user_id, supabase) : 'free',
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
        let analysis = '';
        try {
            analysis = await withTimeLimit(runAI(buildScanPrompt(repo, realScan, health)), AI_LIMIT_MS);
        } catch (aiError) {
            console.warn('[Worker] AI summary generation failed, continuing without it:', aiError);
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


        // Map real scan results to DB rows
        const codeSmellRows = realScan.codeSmells.map((s) => ({
            repo_scan_id: scanId,
            file_path: s.file,
            rule_id: s.id,
            severity: normalizeCodeSmellSeverity(s.severity),
            category: s.category,
            message: s.message,
            line: s.lineStart,
            column_number: null,
        }));

        const bugRows = realScan.bugs.map((s) => ({
            repo_scan_id: scanId,
            file_path: s.file,
            description: s.message,
            confidence_score: s.confidence,
        }));

        const securityRows = realScan.securityIssues.map((s) => ({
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

        const structuredFindings = {
            code_smells: realScan.codeSmells.map((s) => ({
                id: s.id,
                fileName: s.file,
                line: s.lineStart,
                severity: s.severity,
                explanation: s.message,
                suggestedFix: s.suggestedFix,
            })),
            bugs: realScan.bugs.map((s) => ({
                id: s.id,
                fileName: s.file,
                line: s.lineStart,
                severity: s.severity,
                explanation: s.message,
                suggestedFix: s.suggestedFix,
            })),
            security_issues: realScan.securityIssues.map((s) => ({
                id: s.id,
                fileName: s.file,
                line: s.lineStart,
                severity: s.severity,
                explanation: s.message,
                suggestedFix: s.suggestedFix,
            })),
        };

        // 6. Store Results (Snapshot)
        const { error: snapError } = await supabase.from('scan_snapshots').insert({
            repo_scan_id: scanId,
            file_tree: { filesAnalyzed: realScan.filesAnalyzed, branch: realScan.branch },
            metrics: {
                scores,
                sections,
                statistics: realScan.statistics,
                findings: structuredFindings,
                report: realScan.report,
                raw: analysis,
            },
        });

        if (snapError) throw snapError;

        if (scan.requested_by_user_id) {
            await ensureAndIncrementDetailedUsage(supabase, scan.requested_by_user_id);
        }

        // 7. Complete Job
        await supabase.from('repo_scans').update({
            status: 'completed',
            completed_at: new Date().toISOString(),
            error_message: null,
        }).eq('id', scanId);

        console.log(`[Worker] Analysis completed for ${scanId}. Files analyzed: ${realScan.filesAnalyzed}, Smells: ${realScan.smells.length}`);
        return NextResponse.json({ success: true });

    } catch (error: unknown) {
        // Only our own messages are written for users.
        const message = error instanceof ScanError ? error.message : 'The scan could not be completed. Please try again.';
        console.error('Worker failed:', errorMessage(error, 'Scan failed'));
        await failScan(supabase, scanId, message);

        return NextResponse.json({ error: message }, { status: 500 });
    }
}
