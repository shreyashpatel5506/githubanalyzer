import { NextResponse } from 'next/server';
import { httpStatus } from '@/app/lib/errors';
import { FixError } from '@/app/lib/fix/errors';
import { getOctokitForCurrentUser } from '@/app/lib/github-server';
import { requirePerson, reviewError } from '@/app/lib/review/access';

/** Names of the branches, for choosing one. The branches ClarityCode makes for its own fixes are left out. */
export async function GET(_req: Request, { params }: { params: Promise<{ owner: string; repo: string }> }) {
    try {
        await requirePerson();
        const github = await getOctokitForCurrentUser();
        if (!github.ok) throw new FixError(401, 'GITHUB_SIGN_IN', 'Please sign in with GitHub again.');
        const { data } = await github.octokit.rest.repos.listBranches({ ...(await params), per_page: 100 }).catch((error) => {
            throw [401, 403, 404].includes(httpStatus(error) ?? 0) ? new FixError(403, 'NO_ACCESS', 'GitHub no longer gives you access to this repository.') : error;
        });
        return NextResponse.json({ branches: data.map(({ name }) => name).filter((name) => !name.startsWith('claritycode/')) });
    } catch (error) {
        return reviewError(error, 'BRANCHES');
    }
}
