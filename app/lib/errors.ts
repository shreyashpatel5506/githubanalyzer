/** Message of an unknown thrown value. */
export function errorMessage(error: unknown, fallback = 'Something went wrong'): string {
    if (error instanceof Error && error.message) return error.message;
    if (error && typeof error === 'object' && 'message' in error && error.message) return String(error.message);
    return fallback;
}

/** HTTP status that API clients attach to their errors. */
export function httpStatus(error: unknown): number | undefined {
    return error && typeof error === 'object' && 'status' in error ? Number(error.status) : undefined;
}
