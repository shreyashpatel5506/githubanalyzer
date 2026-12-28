import { NextResponse } from 'next/server'
import { createAdminClient } from '@/app/lib/supabase'
import { getSessionUser } from '@/app/lib/auth-server'
import { getUsage } from '@/app/lib/billing'
import { ensureProfile } from '@/app/lib/profile-server'

export async function GET() {
    try {
        const sessionUser = await getSessionUser()
        const userId = sessionUser?.userId
        if (!userId) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
        }

        const supabase = createAdminClient()
        await ensureProfile(sessionUser, supabase)

        // Get usage stats
        const usage = await getUsage(supabase, { user_id: userId })

        // Only the newest scan of each repository counts, so a rescan does not count a finding twice.
        const { data: scans, error: scansError } = await supabase
            .from('repo_scans')
            .select('id, repo_id')
            .eq('requested_by_user_id', userId)
            .eq('status', 'completed')
            .order('created_at', { ascending: false })
            .limit(1000)
        if (scansError) throw new Error(scansError.message)

        const newest = new Map<string, string>()
        for (const { id, repo_id } of scans) if (!newest.has(repo_id)) newest.set(repo_id, id)
        const scanIds = [...newest.values()]

        const countFindings = async (table: string) => {
            let total = 0
            for (let start = 0; start < scanIds.length; start += 100) {
                const { count, error } = await supabase
                    .from(table)
                    .select('*', { count: 'exact', head: true })
                    .in('repo_scan_id', scanIds.slice(start, start + 100))
                if (error) throw new Error(`${table}: ${error.message}`)
                total += count || 0
            }
            return total
        }
        const [bugsCount, securityCount, smellsCount] = await Promise.all(
            ['bugs', 'security_issues', 'code_smells'].map(countFindings))

        return NextResponse.json({
            repoScans: usage.repo_scans || 0,
            readmeGens: usage.readme_generations || 0,
            eslintAnalyses: usage.eslint_analyses || 0,
            codeSmellScans: usage.code_smell_scans || 0,
            bugDetections: usage.bug_detections || 0,
            securityScans: usage.security_scans || 0,
            bugsFound: bugsCount,
            securityIssues: securityCount,
            codeSmellsFound: smellsCount,
        })

    } catch (error: unknown) {
        console.error('Stats error:', error)
        return NextResponse.json({ error: 'We could not load your statistics.' }, { status: 500 })
    }
}
