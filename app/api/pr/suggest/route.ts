import { NextResponse } from 'next/server'
import { createAdminClient } from '@/app/lib/supabase'
import { PlanLimitError, errorStatus, runWithLimit } from '@/app/lib/billing'
import { resolveUserPlan } from '@/app/lib/entitlements'
import { parseAiList } from '@/app/lib/ai-findings'
import { runAI } from '@/app/lib/ai-client'
import { getSessionUser } from '@/app/lib/auth-server'

export async function POST(req: Request) {
    try {
        const { repoId } = await req.json()

        const sessionUser = await getSessionUser()
        const userId = sessionUser?.userId
        if (!userId) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }

        const supabase = createAdminClient()

        const plan = await resolveUserPlan(userId, supabase)

        const { data: repo } = await supabase
            .from('repositories')
            .select('*')
            .eq('id', repoId)
            .eq('owner_user_id', userId)
            .maybeSingle()

        if (!repo) {
            return NextResponse.json({ error: 'Repository not found' }, { status: 404 })
        }

        const prompt = `Generate PR improvement suggestions for:

Repository: ${repo.full_name}
Language: ${repo.language}

Suggest 3-5 improvements as pull requests:
[
  {
    "branch_name": "fix/improve-error-handling",
    "summary": "Add comprehensive error handling",
    "diff_patch": "// Pseudo diff showing changes"
  }
]`

        const suggestions = await runWithLimit(userId, plan, 'pr_suggestion', async () => parseAiList(await runAI(prompt)), supabase)

        const created = []
        for (const sugg of suggestions) {
            const { data } = await supabase
                .from('pull_request_suggestions')
                .insert({
                    repo_id: repoId,
                    branch_name: sugg.branch_name,
                    summary: sugg.summary,
                    diff_patch: sugg.diff_patch,
                    status: 'draft'
                })
                .select()
                .single()

            if (data) created.push(data)
        }

        return NextResponse.json({ success: true, suggestions: created })

    } catch (error: unknown) {
        console.error('PR suggestion error:', error)
        return NextResponse.json({ error: error instanceof PlanLimitError ? error.message : 'Unexpected error' }, { status: errorStatus(error) })
    }
}
