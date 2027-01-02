import { NextResponse } from 'next/server';
import { prepareFix } from '@/app/lib/fix/operations';
import { authorize, errorResponse, readSelection, requireGitHub } from '@/app/lib/fix/request';

/** Seconds. Must stay below the claim time in fix/operations.ts. */
export const maxDuration = 120;

/** Prepares the change for one finding, so the user can look at it. Writes nothing to GitHub. */
export async function POST(req: Request, { params }: { params: Promise<{ owner: string; repo: string }> }) {
    try {
        const { userId, supabase } = await authorize();
        const selection = readSelection(await req.json().catch(() => ({})), await params, userId);
        return NextResponse.json(await prepareFix(supabase, await requireGitHub(), selection));
    } catch (error) {
        return errorResponse(error);
    }
}
