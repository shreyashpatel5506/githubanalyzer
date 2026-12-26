import { createHmac, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';

export const SESSION_COOKIE = 'cc_session';
export const SESSION_MAX_AGE = 60 * 60 * 24 * 7;
/** Unsigned cookies written by older versions. Never trusted, only cleared. */
export const LEGACY_COOKIES = ['cc_user_id', 'cc_user_email', 'cc_user_name', 'cc_user_avatar'];

export type SessionUser = {
    userId: string;
    email?: string;
    fullName?: string;
    avatarUrl?: string;
};

/** Derives a separate key per purpose, so one leaked value cannot be used for another. */
function deriveKey(purpose: string): string {
    const root = process.env.SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!root) throw new Error('SESSION_SECRET or SUPABASE_SERVICE_ROLE_KEY must be configured');
    return createHmac('sha256', root).update(`claritycode:${purpose}`).digest('hex');
}

export function signSession(user: SessionUser): string {
    const { userId, email, fullName, avatarUrl } = user;
    return jwt.sign({ email, fullName, avatarUrl }, deriveKey('session'), {
        algorithm: 'HS256',
        subject: userId,
        expiresIn: SESSION_MAX_AGE,
    });
}

export function verifySession(token: string | undefined): SessionUser | null {
    if (!token) return null;
    try {
        const payload = jwt.verify(token, deriveKey('session'), { algorithms: ['HS256'] });
        if (typeof payload === 'string' || !payload.sub) return null;
        const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
        return {
            userId: payload.sub,
            email: text(payload.email),
            fullName: text(payload.fullName),
            avatarUrl: text(payload.avatarUrl),
        };
    } catch {
        return null;
    }
}

export function sessionCookieOptions(maxAge = SESSION_MAX_AGE) {
    return {
        httpOnly: true,
        sameSite: 'lax' as const,
        secure: process.env.NODE_ENV === 'production',
        path: '/',
        maxAge,
    };
}

/** Bearer value for calls the app makes to its own scan worker. */
export function workerToken(): string {
    return deriveKey('scan-worker');
}

export function safeEqual(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
}
