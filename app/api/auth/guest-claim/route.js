/**
 * Guest Claim Route
 * Converts guest profile scans to authenticated user account
 * Called when user clicks email link from guest scan invite
 */
import { NextResponse } from 'next/server';
import { createAdminClient } from '@/app/lib/supabase';
import { getSessionUser } from '@/app/lib/auth-server';
import { ensureProfile } from '@/app/lib/profile-server';
import { verifyClaimToken } from '@/app/lib/guest-session';
import { sendWelcomeEmail } from '@/app/lib/brevo';
export async function GET(req) {
    try {
        const searchParams = req.nextUrl.searchParams;
        const token = searchParams.get('token');
        if (!token) {
            return NextResponse.json({ error: 'Missing claim token' }, { status: 400 });
        }
        // Verify claim token
        const claimData = verifyClaimToken(token);
        if (!claimData) {
            return NextResponse.json({ error: 'Invalid or expired claim token' }, { status: 401 });
        }
        const { guestId, email } = claimData;
        // This endpoint should redirect to login/signup with email
        // Frontend will handle the actual Clerk authentication
        const redirectUrl = new URL('/auth/guest-complete', req.nextUrl.origin);
        redirectUrl.searchParams.set('guestId', guestId);
        redirectUrl.searchParams.set('email', email);
        return NextResponse.redirect(redirectUrl);
    }
    catch (error) {
        console.error('[GuestClaim] Error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
/**
 * Complete guest claim after user authenticates
 * Called from frontend after Clerk authentication
 */
export async function POST(req) {
    try {
        const body = await req.json();
        const user = await getSessionUser();
        if (!user) {
            return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
        }
        // The signed token proves ownership of the guest scans, the session proves the account.
        const claim = body.token ? verifyClaimToken(body.token) : null;
        if (!claim) {
            return NextResponse.json({ error: 'Invalid or expired claim token' }, { status: 401 });
        }
        const { guestId, email } = claim;
        const { userId } = user;
        const supabase = createAdminClient();
        await ensureProfile(user, supabase);
        // 1. Link guest scans to authenticated user
        const { error: updateError } = await supabase
            .from('scanned_profiles')
            .update({
            scanned_by_user_id: userId,
            guest_id: null,
        })
            .eq('guest_id', guestId);
        if (updateError) {
            console.error('[GuestClaim] Update error:', updateError);
            return NextResponse.json({ error: 'Failed to link scans to your account' }, { status: 500 });
        }
        // 2. Count how many scans were linked
        const { count: linkedScans } = await supabase
            .from('scanned_profiles')
            .select('*', { count: 'exact', head: true })
            .eq('scanned_by_user_id', userId);
        // 3. Send welcome email
        await sendWelcomeEmail(email);
        // 4. Return success with scan count
        return NextResponse.json({
            success: true,
            message: 'Guest account successfully claimed!',
            userId,
            email,
            linkedScans: linkedScans || 0,
            nextUrl: '/dashboard',
        });
    }
    catch (error) {
        console.error('[GuestClaim] Error:', error);
        return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
}
