// A shared bounded worker pool. The caller owns error classification and cleanup.
export async function runPool(entries, jobs, operation, signal) {
    let cursor = 0;
    await Promise.all(
        Array.from({ length: Math.min(jobs, entries.length) }, async () => {
            while (cursor < entries.length && !signal?.aborted) {
                const index = cursor++;
                await operation(entries[index], index);
            }
        }),
    );
}
