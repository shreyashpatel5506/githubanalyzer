import { NextResponse } from 'next/server'
import { createAdminClient } from '@/app/lib/supabase'
import { errorStatus, runWithLimit, hasFeatureAccess } from '@/app/lib/billing'
import { resolveUserPlan } from '@/app/lib/entitlements'
import { parseAiList } from '@/app/lib/ai-findings'
import { runAI } from '@/app/lib/ai-client'
import { getSessionUser } from '@/app/lib/auth-server'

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

        // Check feature access
        if (!hasFeatureAccess(plan, 'deep_code_smell_scan')) {
            return NextResponse.json({ error: 'Upgrade to PRO to access Code Smell Detection' }, { status: 403 })
        }

        // Get scan
        const { data: scan } = await supabase
            .from('repo_scans')
            .select('*, repositories(*)')
            .eq('id', scanId)
            .single()

        if (!scan || scan.requested_by_user_id !== userId) {
            return NextResponse.json({ error: 'Scan not found' }, { status: 404 })
        }

        const repo = scan.repositories

        // AI analysis
        const prompt = `Perform deep code smell detection for this repository:

Repository: ${repo.full_name}
Language: ${repo.language}

Identify code smells like:
- Long methods/functions
- Duplicate code  
- Large classes
- Complex conditionals
- Magic numbers
- God objects

Return JSON array of code smells:
[
  {
    "file_path": "src/utils.ts",
    "rule_id": "long-method",
    "severity": "warning",
    "category": "maintainability",
    "message": "Method exceeds 50 lines",
    "line": 25
  }
]`

        const smells = await runWithLimit(userId, plan, 'deep_code_smell_scan', async () => parseAiList(await runAI(prompt)), supabase)

        if (smells.length > 0) {
            const { error } = await supabase.from('code_smells').insert(smells.map((smell) => ({
                repo_scan_id: scanId,
                file_path: smell.file_path || 'unknown',
                rule_id: smell.rule_id,
                severity: smell.severity || 'low',
                category: smell.category || 'maintainability',
                message: smell.message || 'Code smell detected.',
                line: smell.line,
                column_number: smell.column || null
            })))
            if (error) throw new Error('The code smell report could not be saved.')
        }

        return NextResponse.json({ success: true, smellsFound: smells.length })

    } catch (error: unknown) {
        console.error('Code smell detection error:', error)
        return NextResponse.json({ error: error instanceof Error ? error.message : 'Unexpected error' }, { status: errorStatus(error) })
    }
}
