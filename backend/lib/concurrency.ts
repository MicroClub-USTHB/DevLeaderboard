/**
 * Runs an async mapper over items with a bounded number of in-flight tasks.
 * Results keep the input order, so callers stay deterministic even though the
 * work is concurrent. After the first rejection no new items are started;
 * tasks already in flight finish, but their results are discarded.
 */
export const mapWithConcurrency = async <T, R>(
    items: readonly T[],
    limit: number,
    mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> => {
    if (items.length === 0) return [];

    const results = new Array<R>(items.length);
    const workerCount = Math.min(Math.max(1, limit), items.length);
    let cursor = 0;
    let failed = false;

    const worker = async (): Promise<void> => {
        while (!failed) {
            const index = cursor;
            cursor += 1;
            if (index >= items.length) return;
            try {
                results[index] = await mapper(items[index], index);
            } catch (error) {
                failed = true;
                throw error;
            }
        }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return results;
};
