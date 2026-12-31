/** Thin PayPal REST client. Never logs credentials, tokens or buyer details. */

const TIMEOUT_MS = 15_000;

export type PayPalMoney = { currency_code?: string; value?: string };
export type PayPalLink = { rel?: string; href?: string };

export type PayPalCapture = {
    id?: string;
    /** COMPLETED, DECLINED, PARTIALLY_REFUNDED, PENDING, REFUNDED or FAILED */
    status?: string;
    status_details?: { reason?: string };
    amount?: PayPalMoney;
    custom_id?: string;
    create_time?: string;
    links?: PayPalLink[];
    supplementary_data?: { related_ids?: { order_id?: string } };
};

export type PayPalOrder = {
    id?: string;
    status?: string;
    links?: PayPalLink[];
    purchase_units?: Array<{
        reference_id?: string;
        custom_id?: string;
        amount?: PayPalMoney;
        payee?: { merchant_id?: string };
        payments?: { captures?: PayPalCapture[] };
    }>;
};

export class PayPalError extends Error {
    /** HTTP status, or 0 when PayPal could not be reached. */
    status: number;
    issue?: string;
    debugId?: string;

    constructor(message: string, status: number, issue?: string, debugId?: string) {
        super(message);
        this.name = 'PayPalError';
        this.status = status;
        this.issue = issue;
        this.debugId = debugId;
    }

    /** The outcome is unknown or temporary, so asking again is safe and useful. */
    get retryable(): boolean {
        return this.status === 0 || this.status === 408 || this.status === 429 || this.status >= 500;
    }
}

export function getPayPalEnvironment(): 'live' | 'sandbox' {
    const env = (process.env.PAYPAL_ENV || 'sandbox').trim().toLowerCase();
    if (env === 'live' || env === 'production') return 'live';
    if (env === 'sandbox') return 'sandbox';
    throw new Error('PAYPAL_ENV must be "live" or "sandbox"');
}

export function getPayPalBaseUrl(): string {
    // Lets automated tests use a local fake. Ignored in production builds.
    const testUrl = process.env.PAYPAL_TEST_API_URL;
    if (testUrl && process.env.NODE_ENV !== 'production') return testUrl;
    return getPayPalEnvironment() === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com';
}

function requiredEnv(name: string): string {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`${name} is missing`);
    return value;
}

async function send(path: string, init: RequestInit): Promise<Response> {
    try {
        return await fetch(`${getPayPalBaseUrl()}${path}`, {
            ...init,
            cache: 'no-store',
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
    } catch {
        throw new PayPalError('PayPal could not be reached', 0);
    }
}

export async function getPayPalAccessToken(): Promise<string> {
    const basic = Buffer.from(
        `${requiredEnv('PAYPAL_CLIENT_ID')}:${requiredEnv('PAYPAL_CLIENT_SECRET')}`
    ).toString('base64');

    const response = await send('/v1/oauth2/token', {
        method: 'POST',
        headers: { Authorization: `Basic ${basic}`, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'grant_type=client_credentials',
    });
    if (!response.ok) {
        throw new PayPalError(
            `PayPal rejected the ${getPayPalEnvironment()} credentials`, response.status, 'AUTHENTICATION_FAILURE'
        );
    }
    const data = await response.json() as { access_token?: string };
    if (!data.access_token) throw new PayPalError('PayPal returned no access token', 502);
    return data.access_token;
}

type RequestOptions = { method?: 'GET' | 'POST'; body?: string; requestId?: string };

async function request<T>(path: string, { method = 'GET', body, requestId }: RequestOptions = {}): Promise<T> {
    const headers: Record<string, string> = {
        Authorization: `Bearer ${await getPayPalAccessToken()}`,
        'Content-Type': 'application/json',
        Prefer: 'return=representation',
    };
    if (requestId) headers['PayPal-Request-Id'] = requestId;

    const response = await send(path, { method, headers, body });
    const data = await response.json().catch(() => null) as
        (T & { name?: string; message?: string; debug_id?: string; details?: Array<{ issue?: string }> }) | null;

    if (!response.ok) {
        throw new PayPalError(
            data?.message || 'PayPal request failed', response.status, data?.details?.[0]?.issue || data?.name, data?.debug_id
        );
    }
    if (!data) throw new PayPalError('PayPal returned an unreadable response', 502);
    return data;
}

export function createPayPalOrder(order: object, requestId: string): Promise<PayPalOrder> {
    return request('/v2/checkout/orders', { method: 'POST', body: JSON.stringify(order), requestId });
}

export function getPayPalOrder(orderId: string): Promise<PayPalOrder> {
    return request(`/v2/checkout/orders/${encodeURIComponent(orderId)}`);
}

/** The request ID is fixed per order, so repeating a capture can never charge twice. */
export function capturePayPalOrder(orderId: string): Promise<PayPalOrder> {
    return request(`/v2/checkout/orders/${encodeURIComponent(orderId)}/capture`, {
        method: 'POST', body: '{}', requestId: `capture-${orderId}`,
    });
}

export function getPayPalCapture(captureId: string): Promise<PayPalCapture> {
    return request(`/v2/payments/captures/${encodeURIComponent(captureId)}`);
}

/** Order that a capture belongs to. */
export function orderIdOfCapture(capture: PayPalCapture): string | null {
    const related = capture.supplementary_data?.related_ids?.order_id;
    if (related) return related;
    const up = capture.links?.find(({ rel, href }) => rel === 'up' && href?.includes('/checkout/orders/'))?.href;
    return up?.split('/checkout/orders/')[1]?.split(/[/?]/)[0] || null;
}

/**
 * Asks PayPal whether a webhook is genuine. The raw body is embedded unchanged,
 * because parsing and re-serializing it can break the signature.
 */
export async function verifyPayPalWebhook(headers: Headers, rawBody: string): Promise<boolean> {
    const fields = {
        auth_algo: headers.get('paypal-auth-algo'),
        cert_url: headers.get('paypal-cert-url'),
        transmission_id: headers.get('paypal-transmission-id'),
        transmission_sig: headers.get('paypal-transmission-sig'),
        transmission_time: headers.get('paypal-transmission-time'),
    };
    const webhookId = requiredEnv('PAYPAL_WEBHOOK_ID');
    if (Object.values(fields).some((value) => !value)) return false;

    const head = JSON.stringify({ ...fields, webhook_id: webhookId });
    const result = await request<{ verification_status?: string }>('/v1/notifications/verify-webhook-signature', {
        method: 'POST', body: `${head.slice(0, -1)},"webhook_event":${rawBody}}`,
    });
    return result.verification_status === 'SUCCESS';
}
