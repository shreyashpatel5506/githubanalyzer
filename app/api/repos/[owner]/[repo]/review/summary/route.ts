import { NextResponse } from 'next/server';
import { branchFrom, requirePerson, reviewError } from '@/app/lib/review/access';
import { buildSummary } from '@/app/lib/review/summary';

/** A text about the release that the person can edit and copy. Nothing is sent to anyone. */
export async function GET(req: Request, { params }: { params: Promise<{ owner: string; repo: string }> }) {
    try {
        const { userId, plan, supabase } = await requirePerson();
        const from = new URL(req.url).searchParams.get('from') ?? undefined;
        return NextResponse.json({ summary: await buildSummary(supabase, { userId, plan, ...(await params), branch: branchFrom(req), from }) });
    } catch (error) {
        return reviewError(error, 'SUMMARY');
    }
}
