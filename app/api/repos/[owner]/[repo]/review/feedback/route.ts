import { NextResponse } from 'next/server';
import { hasFeatureAccess } from '@/app/lib/billing';
import { FixError } from '@/app/lib/fix/errors';
import { requirePerson, reviewError } from '@/app/lib/review/access';
import { findRepository } from '@/app/lib/review/workspace';

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** "Useful" or "Not an issue" for one problem. Sending null takes the answer back. */
export async function POST(req: Request, { params }: { params: Promise<{ owner: string; repo: string }> }) {
    try {
        const { userId, plan, supabase } = await requirePerson();
        const { owner, repo } = await params;
        const { trackId, feedback } = await req.json().catch(() => ({}));
        if (typeof trackId !== 'string' || !UUID.test(trackId) || ![null, 'useful', 'not_an_issue'].includes(feedback)) {
            throw new FixError(400, 'BAD_FEEDBACK', 'Please select one finding and one answer.');
        }
        const repository = await findRepository(supabase, owner, repo);
        const { data: finding, error } = await supabase.from('tracked_findings').select('id, type, context')
            .eq('id', trackId).eq('user_id', userId).eq('repo_id', repository?.id ?? trackId).maybeSingle();
        if (error) throw new Error(error.message);
        const allowed = finding && (finding.type === 'code-smell' || hasFeatureAccess(plan, finding.type === 'bug' ? 'bug_detection' : 'security_scan'));
        if (!allowed) throw new FixError(404, 'FINDING_NOT_FOUND', 'This finding was not found. Reload the page and select it again.');

        const { error: saveError } = await supabase.from('tracked_findings').update({
            feedback, feedback_at: feedback ? new Date().toISOString() : null, dismissed_context: feedback === 'not_an_issue' ? finding.context : null,
        }).eq('id', trackId).eq('user_id', userId);
        if (saveError) throw new Error(saveError.message);
        return NextResponse.json({ trackId, feedback });
    } catch (error) {
        return reviewError(error, 'FEEDBACK');
    }
}
