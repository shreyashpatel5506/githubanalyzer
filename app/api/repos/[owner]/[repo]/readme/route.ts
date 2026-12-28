import { NextResponse } from 'next/server';
import { createAdminClient } from '@/app/lib/supabase';
import { getSessionUser } from '@/app/lib/auth-server';
import { getOctokitForCurrentUser } from '@/app/lib/github-server';

export async function GET(
    req: Request,
    { params }: { params: Promise<{ owner: string; repo: string }> }
) {
    try {
        const sessionUser = await getSessionUser();
        const userId = sessionUser?.userId;
        if (!userId) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }

        const { owner, repo } = await params;
        const supabase = createAdminClient();

        /** `readme` is the file on GitHub, `generated` the newest one made here. */
        let current: string | null = null;
        const github = await getOctokitForCurrentUser();
        if (github.ok && github.octokit) {
            try {
                const ghReadme = await github.octokit.rest.repos.getReadme({ owner, repo });
                const content = Buffer.from(ghReadme.data.content || '', 'base64').toString('utf-8');
                if (content.trim()) current = content;
            } catch {
                // No README on GitHub.
            }
        }

        const { data: repositories } = await supabase
            .from('repositories')
            .select('id')
            .eq('owner_username', owner)
            .eq('name', repo);

        if (!repositories?.length) {
            return NextResponse.json({ readme: current, generated: null });
        }

        const { data: readme } = await supabase
            .from('readme_generations')
            .select('content')
            .in('repo_id', repositories.map(({ id }) => id))
            .eq('generated_by_user_id', userId)
            .order('created_at', { ascending: false })
            .limit(1)
            .maybeSingle();

        const generated = readme?.content || null;
        return NextResponse.json({ readme: current || generated, generated });
    } catch (error: unknown) {
        console.error('README fetch error:', error);
        return NextResponse.json({ error: 'We could not load the README. Please try again.' }, { status: 500 });
    }
}
