/**
 * Public origin of the app. Falls back to the origin of the current request, so
 * a missing NEXT_PUBLIC_APP_URL never sends production users to localhost.
 */
export function appUrl(req: Request): string {
    const requestOrigin = new URL(req.url).origin;
    const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
    if (!configured) return requestOrigin;

    try {
        const url = new URL(configured);
        const isLocal = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
        return process.env.NODE_ENV === 'production' && isLocal ? requestOrigin : url.origin;
    } catch {
        return requestOrigin;
    }
}

/** A path inside this app to continue on after sign-in. Anything that could leave the app becomes /repos. */
export function safeNextPath(candidate: string | null): string {
    if (!candidate || !/^\/(?![/\\])/.test(candidate) || candidate.includes('://')) return '/repos';
    // A doubled address, such as /https:example.com
    if (/^\/https?(?::|%3a)/i.test(candidate)) return '/repos';
    return candidate;
}
