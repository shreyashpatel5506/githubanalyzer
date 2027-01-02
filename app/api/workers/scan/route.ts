import { NextResponse } from 'next/server'
import { runScan } from '@/app/lib/review/run-scan'
import { safeEqual, workerToken } from '@/app/lib/session-token'
import { createAdminClient } from '@/app/lib/supabase'

/** Seconds. The longest run Vercel allows on the Hobby plan. */
export const maxDuration = 300;

/** Called only by /api/scan/enqueue, which proves itself with the worker token. */
export async function POST(req: Request) {
    if (!safeEqual(req.headers.get('authorization') || '', `Bearer ${workerToken()}`)) {
        return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const { scanId } = await req.json().catch(() => ({}))
    if (!scanId) return NextResponse.json({ error: 'Scan ID required' }, { status: 400 })

    const result = await runScan(createAdminClient(), scanId)
    return result.ok ? NextResponse.json({ success: true }) : NextResponse.json({ error: result.error }, { status: result.status })
}
