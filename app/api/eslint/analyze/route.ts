import { NextResponse } from 'next/server'
import { createAdminClient } from '@/app/lib/supabase'
import { errorStatus, runWithLimit } from '@/app/lib/billing'
import { resolveUserPlan } from '@/app/lib/entitlements'
import { parseAiJson } from '@/app/lib/ai-findings'
import { runAI } from '@/app/lib/ai-client'
import { getSessionUser } from '@/app/lib/auth-server'

type EslintAnalysis = {
    total_errors?: number
    total_warnings?: number
    rule_summary?: Record<string, number>
    raw_output?: unknown[]
}

export async function POST(req: Request) {
    try {
        const { scanId } = await req.json()

        const sessionUser = await getSessionUser()
        const userId = sessionUser?.userId
        if (!userId) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }

        const supabase = createAdminClient()

        const plan = await resolveUserPlan(userId, supabase)

        // Get scan and repo details
        const { data: scan } = await supabase
            .from('repo_scans')
            .select('*, repositories(*)')
            .eq('id', scanId)
            .single()

        if (!scan || scan.requested_by_user_id !== userId) {
            return NextResponse.json({ error: 'Scan not found' }, { status: 404 })
        }

        const repo = scan.repositories

        // AI-powered ESLint analysis
        const prompt = `Analyze this repository for ESLint-style code quality issues:

Repository: ${repo.full_name}
Language: ${repo.language}

Provide a JSON response with this structure:
{
  "total_errors": number,
  "total_warnings": number,
  "rule_summary": {
    "no-unused-vars": number,
    "no-console": number,
    "prefer-const": number
  },
  "raw_output": [
    {
      "file": "path/to/file.js",
      "line": 10,
      "column": 5,
      "severity": "error",
      "message": "description",
      "rule": "rule-name"
    }
  ]
}

Focus on: unused variables, console statements, missing error handling, code complexity.`

        const parsedData = await runWithLimit(userId, plan, 'eslint_analysis', async () => {
            const parsed = parseAiJson<EslintAnalysis>(await runAI(prompt))
            if (!parsed || Array.isArray(parsed)) throw new Error('The AI returned an unreadable answer. Please try again.')
            return parsed
        }, supabase)

        // Store in database
        const { data: report, error } = await supabase
            .from('eslint_reports')
            .insert({
                repo_scan_id: scanId,
                total_errors: parsedData.total_errors ?? 0,
                total_warnings: parsedData.total_warnings ?? 0,
                rule_summary: parsedData.rule_summary ?? {},
                raw_output: parsedData.raw_output ?? []
            })
            .select()
            .single()
        if (error) throw new Error('The ESLint report could not be saved.')

        return NextResponse.json({ success: true, report })

    } catch (error: unknown) {
        console.error('ESLint analysis error:', error)
        return NextResponse.json({ error: error instanceof Error ? error.message : 'Unexpected error' }, { status: errorStatus(error) })
    }
}
