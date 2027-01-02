import { createServer, type Server } from 'node:http';

type Capture = {
    id: string; status: string; amount: { currency_code: string; value: string }; custom_id?: string;
    create_time: string; status_details?: { reason: string };
    supplementary_data: { related_ids: { order_id: string } };
};
type Order = {
    id: string; status: string;
    purchase_units: Array<{
        reference_id?: string;
        custom_id?: string; amount: { currency_code: string; value: string };
        payee: { merchant_id: string }; payments?: { captures: Capture[] };
    }>;
};

/** How the next captures behave. */
export type CaptureMode = 'COMPLETED' | 'PENDING' | 'DECLINED' | 'INSTRUMENT_DECLINED' | 'LOST_RESPONSE' | 'OUTAGE';

/**
 * In-memory stand-in for PayPal's REST API. Shapes follow PayPal's published
 * OpenAPI files. A captured order carries custom_id only on the capture, as in
 * the answer that broke plan activation.
 */
export class FakePayPal {
    url = '';
    orders = new Map<string, Order>();
    captureMode: CaptureMode = 'COMPLETED';
    /** Overrides captureMode for one buyer, so parallel browser tests do not affect each other. */
    buyerModes = new Map<string, CaptureMode>();
    /** Real charges. Must never exceed one per order. */
    charges: string[] = [];
    captureCalls = 0;
    createdOrders = 0;
    private sequence = 0;
    private server!: Server;

    reset() {
        this.orders.clear();
        this.charges = [];
        this.captureCalls = 0;
        this.createdOrders = 0;
        this.captureMode = 'COMPLETED';
    }

    private id(prefix: string) {
        return `${prefix}${String(++this.sequence).padStart(17 - prefix.length, '0')}`;
    }

    addOrder(customId: string | undefined, value: string, currency = 'USD', approved = true, reference?: string): Order {
        const order: Order = {
            id: this.id('ORDER'), status: approved ? 'APPROVED' : 'CREATED',
            purchase_units: [{
                reference_id: reference, custom_id: customId, amount: { currency_code: currency, value }, payee: { merchant_id: 'TESTMERCHANT1' },
            }],
        };
        this.orders.set(order.id, order);
        return order;
    }

    approve(orderId: string) {
        this.orders.get(orderId)!.status = 'APPROVED';
    }

    /** Money moves. custom_id leaves the purchase unit and stays on the capture. */
    charge(orderId: string, status = 'COMPLETED'): Capture {
        const order = this.orders.get(orderId)!;
        const unit = order.purchase_units[0];
        const capture: Capture = {
            id: this.id('CAPTURE'), status, amount: unit.amount, custom_id: unit.custom_id,
            create_time: new Date().toISOString(), supplementary_data: { related_ids: { order_id: orderId } },
        };
        if (status === 'PENDING') capture.status_details = { reason: 'PENDING_REVIEW' };
        unit.payments = { captures: [capture] };
        delete unit.custom_id;
        order.status = 'COMPLETED';
        if (status === 'COMPLETED' || status === 'PENDING') this.charges.push(orderId);
        return capture;
    }

    captureOf(orderId: string): Capture | undefined {
        return this.orders.get(orderId)?.purchase_units[0].payments?.captures[0];
    }

    findCapture(captureId: string): Capture | undefined {
        return [...this.orders.keys()].map((id) => this.captureOf(id)).find((capture) => capture?.id === captureId);
    }

    /** A webhook as PayPal sends it. Refund events describe the refund and link up to the capture. */
    webhook(eventType: string, orderId: string, id = this.id('WH-')) {
        const capture = this.captureOf(orderId);
        const resource = eventType.startsWith('CHECKOUT.') ? { id: orderId }
            : eventType === 'PAYMENT.CAPTURE.REFUNDED'
                ? { id: this.id('REFUND'), links: [{ rel: 'up', href: `https://api.paypal.com/v2/payments/captures/${capture!.id}` }] }
                : capture;
        return { id, event_type: eventType, resource };
    }

    async start(port = 0): Promise<this> {
        this.server = createServer(async (req, res) => {
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(chunk as Buffer);
            const body = Buffer.concat(chunks).toString();
            const send = (status: number, data: unknown) => {
                res.writeHead(status, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(data));
            };
            const fail = (status: number, issue: string) => send(status, { name: issue, message: issue, details: [{ issue }] });
            const [, , area, kind, id, action] = req.url!.split('/');

            if (req.url === '/_test/mode') { const { userId, mode } = JSON.parse(body); this.buyerModes.set(userId, mode); return send(200, {}); }
            if (req.url === '/_test/approve') { this.approve(JSON.parse(body)); return send(200, {}); }
            if (req.url === '/_test/charge') { this.charge(JSON.parse(body)); return send(200, {}); }
            if (req.url === '/_test/webhook') { const { type, orderId } = JSON.parse(body); return send(200, this.webhook(type, orderId)); }
            if (req.url === '/_test/charges') return send(200, this.charges);
            if (area === 'oauth2') return send(200, { access_token: 'test-token' });
            if (area === 'notifications') {
                const input = JSON.parse(body);
                const valid = input.transmission_sig === 'valid' && input.webhook_id === 'TEST-WEBHOOK';
                return send(200, { verification_status: valid ? 'SUCCESS' : 'FAILURE' });
            }
            if (kind === 'captures') {
                const capture = this.findCapture(id);
                return capture ? send(200, capture) : fail(404, 'RESOURCE_NOT_FOUND');
            }
            if (kind === 'orders' && !id) {
                const [unit] = JSON.parse(body).purchase_units;
                this.createdOrders++;
                const order = this.addOrder(unit.custom_id, unit.amount.value, unit.amount.currency_code, false, unit.reference_id);
                return send(201, { ...order, links: [{ rel: 'approve', href: `https://www.sandbox.paypal.com/checkoutnow?token=${order.id}` }] });
            }
            const order = this.orders.get(id);
            if (!order) return fail(404, 'RESOURCE_NOT_FOUND');
            if (action !== 'capture') return send(200, order);

            this.captureCalls++;
            const buyer = (order.purchase_units[0].custom_id || '').split(':')[0];
            const mode = this.buyerModes.get(buyer) ?? this.captureMode;
            if (mode === 'OUTAGE') return fail(503, 'SERVICE_UNAVAILABLE');
            if (this.captureOf(id)) return fail(422, 'ORDER_ALREADY_CAPTURED');
            if (order.status !== 'APPROVED') return fail(422, 'ORDER_NOT_APPROVED');
            if (mode === 'INSTRUMENT_DECLINED') return fail(422, 'INSTRUMENT_DECLINED');
            if (mode === 'LOST_RESPONSE') {
                this.charge(id);
                return fail(500, 'INTERNAL_SERVER_ERROR');
            }
            this.charge(id, mode);
            send(201, order);
        });
        await new Promise<void>((resolve) => this.server.listen(port, '127.0.0.1', resolve));
        this.url = `http://127.0.0.1:${(this.server.address() as { port: number }).port}`;
        return this;
    }

    stop() {
        this.server.close();
    }
}
