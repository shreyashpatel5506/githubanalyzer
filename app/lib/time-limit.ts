export class TimeLimitError extends Error {}

/** Rejects when the work takes longer than the limit. The work itself is not stopped. */
export async function withTimeLimit<T>(work: Promise<T>, ms: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            work,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new TimeLimitError('Time limit reached')), Math.max(0, ms));
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}
