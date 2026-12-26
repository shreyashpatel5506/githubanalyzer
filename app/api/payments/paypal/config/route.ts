import { NextResponse } from 'next/server';

/** The PayPal client ID is public by design. The secret never leaves the server. */
export async function GET() {
    const clientId = process.env.PAYPAL_CLIENT_ID?.trim();
    if (!clientId) {
        return NextResponse.json({ error: 'Payments are not available right now.' }, { status: 503 });
    }
    return NextResponse.json({ clientId });
}
