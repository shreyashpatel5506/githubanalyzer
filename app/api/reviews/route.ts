import { NextResponse } from 'next/server';
import { requirePerson, reviewError } from '@/app/lib/review/access';
import { loadActive } from '@/app/lib/review/active';
import { loadPeriod } from '@/app/lib/review/period';

/** What happened in the last days. ?days= is 7 or 30. With ?active=1, the repositories with a review. */
export async function GET(req: Request) {
    try {
        const { userId, plan, supabase } = await requirePerson();
        if (new URL(req.url).searchParams.get('active') === '1') return NextResponse.json({ active: await loadActive(supabase, userId, plan) });
        const days = new URL(req.url).searchParams.get('days') === '7' ? 7 : 30;
        return NextResponse.json({ plan, days, report: await loadPeriod(supabase, userId, plan, new Date(Date.now() - days * 86_400_000).toISOString()) });
    } catch (error) {
        return reviewError(error, 'PERIOD');
    }
}
