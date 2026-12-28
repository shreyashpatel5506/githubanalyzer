import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'crypto';

const PREFIX = 'enc:v1:';

/** Every server that shares the database has its service key, so all of them can read the tokens. */
function key(): Buffer {
    const root = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SESSION_SECRET;
    if (!root) throw new Error('SUPABASE_SERVICE_ROLE_KEY or SESSION_SECRET must be configured');
    return createHmac('sha256', root).update('claritycode:github-token').digest();
}

export function encryptToken(token: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key(), iv);
    const body = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
}

/** Tokens saved by older versions are plain text and are returned as they are. Null when unreadable. */
export function decryptToken(stored: string | null | undefined): string | null {
    if (!stored) return null;
    if (!stored.startsWith(PREFIX)) return stored;
    try {
        const data = Buffer.from(stored.slice(PREFIX.length), 'base64');
        const decipher = createDecipheriv('aes-256-gcm', key(), data.subarray(0, 12), { authTagLength: 16 });
        decipher.setAuthTag(data.subarray(12, 28));
        return Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8');
    } catch {
        console.error('[GITHUB TOKEN] A saved token could not be read. The user has to sign in again.');
        return null;
    }
}
