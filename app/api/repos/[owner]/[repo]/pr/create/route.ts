import { NextResponse } from 'next/server';
import { FixError } from '@/app/lib/fix/errors';
import { publishFix, publishReadme } from '@/app/lib/fix/operations';
import { authorize, errorResponse, readSelection, requireGitHub } from '@/app/lib/fix/request';

/** Seconds. Must stay below the claim time in fix/operations.ts. */
export const maxDuration = 120;

/** Opens one pull request: for the reviewed change of one finding, or for a README. */
export async function POST(req: Request, { params }: { params: Promise<{ owner: string; repo: string }> }) {
    try {
        const { userId, plan, supabase } = await authorize();
        const body = await req.json().catch(() => ({}));
        const { owner, repo } = await params;

        let result;
        if (body.type === 'readme') {
            const { data: repositories, error } = await supabase.from('repositories').select('id').eq('owner_username', owner).eq('name', repo).order('id');
            if (error) throw new Error(error.message);
            if (repositories.length === 0) throw new FixError(404, 'NO_REPOSITORY', 'Repository not found');
            if (typeof body.content !== 'string' || !body.content.trim()) throw new FixError(400, 'NO_README', 'Generate a README first.');
            result = await publishReadme(supabase, await requireGitHub(), { userId, plan }, { owner, repo }, repositories[0].id, body.content);
        } else {
            const selection = readSelection(body, { owner, repo }, userId);
            result = await publishFix(supabase, await requireGitHub(), selection, plan, String(body.previewId || ''));
        }
        return NextResponse.json({
            success: true, pr_url: result.prUrl, alreadyExisted: result.alreadyExisted,
            message: result.alreadyExisted ? 'This pull request already exists on GitHub.' : 'Pull Request created successfully on GitHub!',
        });
    } catch (error) {
        return errorResponse(error);
    }
}
