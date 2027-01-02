import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getSessionUser } from '../auth-server';
import { PlanLimitError } from '../billing';
import { resolveUserPlan } from '../entitlements';
import { FixError } from '../fix/errors';
import { createAdminClient } from '../supabase';

export type Person = { userId: string; plan: string; supabase: SupabaseClient };

export async function requirePerson(): Promise<Person> {
    const userId = (await getSessionUser())?.userId;
    if (!userId) throw new FixError(401, 'SIGN_IN', 'Please sign in with GitHub.');
    const supabase = createAdminClient();
    return { userId, plan: await resolveUserPlan(userId, supabase), supabase };
}

/** Known problems are explained. Others get a number that is also in the log, without any customer data. */
export function reviewError(error: unknown, area: string): NextResponse {
    if (error instanceof FixError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status });
    if (error instanceof PlanLimitError) return NextResponse.json({ error: error.message, code: 'PLAN_REQUIRED' }, { status: error.status });
    const reference = randomUUID().slice(0, 8);
    console.error(`[${area}] ${reference}`, error instanceof Error ? error.message : 'unknown');
    return NextResponse.json({ error: `Something went wrong on our side. Please try again. Reference: ${reference}`, code: 'FAILED' }, { status: 500 });
}

export const isBranchName = (value: unknown): value is string =>
    typeof value === 'string' && value.length <= 200 && /^[A-Za-z0-9._\/#@+-]+$/.test(value) && !value.includes('..') && !value.startsWith('/') && !value.endsWith('/');

/** The branch from the address, or undefined for the default branch. */
export function branchFrom(req: Request): string | undefined {
    const branch = new URL(req.url).searchParams.get('branch');
    if (!branch) return undefined;
    if (!isBranchName(branch)) throw new FixError(400, 'BAD_BRANCH', 'This is not a valid branch name.');
    return branch;
}
