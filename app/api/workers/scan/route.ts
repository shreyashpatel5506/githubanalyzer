
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/app/lib/supabase'
import { errorMessage } from '@/app/lib/errors';
import { runAI } from '@/app/lib/ai-client'
import { extractScore, extractSection, parseAiJson, parseBullets, parseFixPlan } from '@/app/lib/ai-findings'
import { getUsage } from '@/app/lib/billing'
import { safeEqual, workerToken } from '@/app/lib/session-token'
import { scanRepositoryFiles } from '@/app/lib/scanner/codeScanner'

type Finding = {
    fileName?: string;
    line?: number;
    severity?: string;
    explanation?: string;
    suggestedFix?: string;
};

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

function severityToConfidence(severity?: string) {
    const s = normalizeSeverity(severity);
    if (s === 'critical') return 0.95;
    if (s === 'high') return 0.85;
    if (s === 'medium') return 0.65;
    return 0.45;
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

/* ---------------- HELPERS ---------------- */

function scoreFrom(text: string, label: string) {
    // Kept between 6 and 9, as the prompt asks. 7 when the AI gave none.
    return Math.min(9, Math.max(6, extractScore(text, label) ?? 7));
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

        // 2. Prepare AI Prompt
        const prompt = `
You are a Principal Engineer, Open Source Maintainer, and Hiring Manager.

Analyze this GitHub repository as if YOU are responsible for its success.

Repository:
- Name: ${repo.name}
- Description: ${repo.description || "No description"}
- Tech Stack: ${repo.language || "Unknown"}
- Stars: ${repo.stars || 0}
- Forks: ${repo.forks || 0}

CRITICAL RULES:
- Speak with ownership ("If I were maintaining this repo...")
- No AI fluff, no generic praise
- Scores represent readiness & trajectory (6–9 range only)
- Do NOT judge — guide like a mentor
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

        // 3. Run AI for deep analysis narrative (non-blocking for pipeline)
        let analysis = '';
        try {
            analysis = await runAI(prompt)
        } catch (aiError) {
            console.warn('[Worker] AI summary generation failed, continuing with static fallback:', aiError)
            analysis = `
## Overall Verdict
Repository scan completed with static analysis findings.

## Project Trajectory Scores
Maintainability: 7/10
Security: 7/10
Documentation: 7/10
Scalability: 7/10
Code Quality: 7/10

## What Is Blocking This Repo From Being Production-Grade
- **Automated Narrative Unavailable**: AI summary provider was temporarily unavailable.

## Strengths Worth Preserving
- **Static Analysis Coverage**: Core scan pipeline executed successfully.

## High-Impact Improvements (No Feature Cuts)
- **Stabilize AI Provider**: Configure reliable AI key routing and retry policy.

## 48-Hour Maintainer Fix Plan
Hour 0–6 (Critical)
Hour 6–12 (High)
Hour 12–24 (Medium)
Hour 24–48 (Polish)

## Career Impact
Consistent automated analysis builds trust and speeds engineering decisions.
`;
        }

        // 4. Parse deepanalysis scores/sections
        const scoreBlock = extractSection(analysis, "Project Trajectory Scores");
        const scores = {
            maintainability: scoreFrom(scoreBlock, "Maintainability"),
            security: scoreFrom(scoreBlock, "Security"),
            documentation: scoreFrom(scoreBlock, "Documentation"),
            scalability: scoreFrom(scoreBlock, "Scalability"),
            codeQuality: scoreFrom(scoreBlock, "Code Quality"),
        }

        const sections = {
            executiveVerdict: extractSection(analysis, "Overall Verdict"),
            strengths: parseBullets(extractSection(analysis, "Strengths Worth Preserving")),
            criticalGaps: parseBullets(extractSection(analysis, "What Is Blocking This Repo From Being Production-Grade")),
            areasForImprovement: parseBullets(extractSection(analysis, "High-Impact Improvements (No Feature Cuts)")),
            fixPlan48h: parseFixPlan(extractSection(analysis, "48-Hour Maintainer Fix Plan")),
            careerImpact: extractSection(analysis, "Career Impact"),
        }

        // 5. Real code scanning via GitHub API
        let githubToken: string | null = null;
        if (scan.requested_by_user_id) {
            const { data: identity } = await supabase
                .from('github_identities')
                .select('access_token')
                .eq('user_id', scan.requested_by_user_id)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();
            githubToken = identity?.access_token || null;
        }

        const [repoOwner, repoName] = repo.full_name.split('/');
        const realScan = await scanRepositoryFiles(repoOwner, repoName, {
            token: githubToken,
            planTier: 'pro',
        });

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

        // Ask the AI only when no file could be read. A repository that was scanned
        // and is clean must not get invented findings.
        if (realScan.filesAnalyzed === 0 && codeSmellRows.length === 0 && bugRows.length === 0 && securityRows.length === 0) {
            const findingsPrompt = `
You are generating machine-readable findings for a GitHub repository.

Repository:
- Name: ${repo.name}
- Full Name: ${repo.full_name}
- Language: ${repo.language || 'Unknown'}

Return ONLY valid JSON:
{
    "code_smells": [{"fileName":"path/to/file.ts","line":10,"severity":"low|medium|high","explanation":"why","suggestedFix":"fix"}],
    "bugs": [{"fileName":"path/to/file.ts","line":10,"severity":"high","explanation":"bug","suggestedFix":"fix"}],
    "security_issues": [{"fileName":"path/to/file.ts","line":10,"severity":"high","explanation":"sec risk","suggestedFix":"fix"}]
}
Keep each array 3-8 items. Use realistic paths.`;

            let findings = {
                code_smells: [] as Finding[],
                bugs: [] as Finding[],
                security_issues: [] as Finding[],
            };

            try {
                const findingsRaw = await runAI(findingsPrompt);
                findings = parseAiJson<typeof findings>(findingsRaw) ?? findings;
            } catch (findingsAiError) {
                console.warn('[Worker] AI fallback findings generation failed:', findingsAiError)
                // Keep empty fallback arrays; static scan may still be valid with zero findings.
            }

            (findings.code_smells || []).forEach((item: Finding) => {
                codeSmellRows.push({
                    repo_scan_id: scanId,
                    file_path: item.fileName || 'unknown',
                    rule_id: 'ai-detected-smell',
                    severity: normalizeCodeSmellSeverity(item.severity),
                    category: 'maintainability',
                    message: item.explanation || 'Code smell detected.',
                    line: Number(item.line || 1),
                    column_number: null,
                });
            });
            (findings.bugs || []).forEach((item: Finding) => {
                bugRows.push({
                    repo_scan_id: scanId,
                    file_path: item.fileName || 'unknown',
                    description: item.explanation || 'Potential bug detected.',
                    confidence_score: severityToConfidence(item.severity),
                });
            });
            (findings.security_issues || []).forEach((item: Finding) => {
                securityRows.push({
                    repo_scan_id: scanId,
                    severity: normalizeCodeSmellSeverity(item.severity),
                    issue_type: 'ai-detected',
                    description: item.explanation || 'Security issue detected.',
                    remediation: item.suggestedFix || 'Apply secure coding remediation.',
                });
            });
        }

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
                scan_source: realScan.filesAnalyzed > 0 ? 'static_analysis' : 'ai_fallback',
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
        const message = errorMessage(error, 'Scan failed');
        console.error('Worker failed:', error);
        await supabase.from('repo_scans').update({
            status: 'failed',
            error_message: message,
        }).eq('id', scanId);

        return NextResponse.json({ error: message }, { status: 500 });
    }
}
