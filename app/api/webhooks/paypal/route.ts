import { NextResponse } from 'next/server';
import { isPayPalId, markPayment, revokePayment, settleOrder } from '@/app/lib/payments';
import { getPayPalCapture, orderIdOfCapture, verifyPayPalWebhook, type PayPalLink } from '@/app/lib/paypal';
import { createAdminClient } from '@/app/lib/supabase';

type WebhookEvent = {
    id?: string;
    event_type?: string;
    resource?: { id?: string; links?: PayPalLink[] };
};

/** Refund resources point to their capture. A reversal may be the capture itself. */
function captureIdOf(event: WebhookEvent): string | null {
    const href = event.resource?.links?.find((link) => link.rel === 'up' && link.href?.includes('/payments/captures/'))?.href;
    const id = href?.split('/payments/captures/')[1]?.split(/[/?]/)[0] || event.resource?.id;
    return isPayPalId(id) ? id : null;
}

/**
 * The event only says which payment changed. Its state is always read back from
 * PayPal, so late, repeated and out-of-order events give the same result.
 */
async function processEvent(supabase: ReturnType<typeof createAdminClient>, event: WebhookEvent): Promise<string | null> {
    const type = event.event_type || '';

    if (type === 'CHECKOUT.ORDER.APPROVED') {
        // Approval is not payment: note it, unlock nothing.
        if (isPayPalId(event.resource?.id)) await markPayment(supabase, event.resource.id, 'approved');
        return null;
    }
    if (!type.startsWith('PAYMENT.CAPTURE.')) return null;

    const captureId = captureIdOf(event);
    if (!captureId) return 'capture_id_missing';
    const capture = await getPayPalCapture(captureId);
    const orderId = orderIdOfCapture(capture);

    if (type === 'PAYMENT.CAPTURE.REFUNDED' || type === 'PAYMENT.CAPTURE.REVERSED') {
        const status = type === 'PAYMENT.CAPTURE.REVERSED' ? 'reversed'
            : capture.status === 'PARTIALLY_REFUNDED' ? 'partially_refunded' : 'refunded';
        const { result } = await revokePayment(supabase, { orderId, captureId, status, source: 'webhook' });
        return result === 'not_found' ? 'payment_not_found' : null;
    }

    if (!orderId) return 'order_id_missing';
    const result = await settleOrder(supabase, orderId, 'webhook');
    return result.state === 'review' ? `review:${result.reason}` : null;
}

export async function POST(req: Request) {
    const rawBody = await req.text();
    let event: WebhookEvent;
    try {
        event = JSON.parse(rawBody);
    } catch {
        return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });
    }
    if (!event?.id || !event.event_type) return NextResponse.json({ error: 'Invalid payload' }, { status: 400 });

    try {
        if (!await verifyPayPalWebhook(req.headers, rawBody)) {
            return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
        }
    } catch (error) {
        console.error('[PAYPAL WEBHOOK] Verification unavailable:', error instanceof Error ? error.message : 'Unknown error');
        return NextResponse.json({ error: 'Verification unavailable' }, { status: 503 });
    }

    const supabase = createAdminClient();
    const eventKey = { provider: 'paypal', event_id: event.id };
    try {
        const { error: insertError } = await supabase.from('webhook_events')
            .insert({ ...eventKey, event_type: event.event_type, payload: event });
        if (insertError && insertError.code !== '23505') throw new Error(insertError.message);

        const { data: stored, error: readError } = await supabase.from('webhook_events')
            .select('processed,attempts').match(eventKey).single();
        if (readError) throw new Error(readError.message);
        if (stored.processed) return NextResponse.json({ received: true, duplicate: true });

        let note: string | null = null;
        let failure: string | null = null;
        try {
            note = await processEvent(supabase, event);
        } catch (error) {
            failure = error instanceof Error ? error.message : 'Unknown error';
        }

        const { error: saveError } = await supabase.from('webhook_events').update({
            processed: !failure,
            processed_at: failure ? null : new Date().toISOString(),
            attempts: stored.attempts + 1,
            last_error: failure || note,
        }).match(eventKey);
        if (failure || saveError) throw new Error(failure || saveError!.message);
        if (note) console.error('[PAYPAL WEBHOOK] Needs manual review', { eventId: event.id, note });
        return NextResponse.json({ received: true });
    } catch (error) {
        // A non-2xx answer makes PayPal deliver the event again later.
        console.error('[PAYPAL WEBHOOK]', error instanceof Error ? error.message : 'Unknown error');
        return NextResponse.json({ error: 'Processing failed' }, { status: 500 });
    }
}
