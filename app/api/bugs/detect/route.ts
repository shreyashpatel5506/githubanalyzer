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

        // PRO feature check
        if (!hasFeatureAccess(plan, 'bug_detection')) {
            return NextResponse.json({ error: 'Upgrade to PRO for Bug Detection' }, { status: 403 })
        }

        const { data: scan } = await supabase
            .from('repo_scans')
            .select('*, repositories(*)')
            .eq('id', scanId)
            .single()

        if (!scan || scan.requested_by_user_id !== userId) {
            return NextResponse.json({ error: 'Scan not found' }, { status: 404 })
        }

        const repo = scan.repositories

        const prompt = `Detect potential bugs in this repository:

Repository: ${repo.full_name}
Language: ${repo.language}

Find bugs like:
- Null pointer dereferences
- Race conditions
- Memory leaks
- Off-by-one errors
- Unhandled exceptions

Return JSON array:
[
  {
    "file_path": "src/api.ts",
    "description": "Potential null pointer access",
    "confidence_score": 0.85
  }
]`

        const bugs = await runWithLimit(userId, plan, 'bug_detection', async () => parseAiList(await runAI(prompt)), supabase)

        if (bugs.length > 0) {
            const { error } = await supabase.from('bugs').insert(bugs.map((bug) => ({
                repo_scan_id: scanId,
                file_path: bug.file_path,
                description: bug.description || 'Potential bug detected.',
                confidence_score: bug.confidence_score
            })))
            if (error) throw new Error('The bug report could not be saved.')
        }

        return NextResponse.json({ success: true, bugsFound: bugs.length })

    } catch (error: unknown) {
        console.error('Bug detection error:', error)
        return NextResponse.json({ error: error instanceof Error ? error.message : 'Unexpected error' }, { status: errorStatus(error) })
    }
}
