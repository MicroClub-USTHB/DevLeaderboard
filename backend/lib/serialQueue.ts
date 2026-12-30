/**
 * Runs tasks one at a time, in the order they were added. A task that fails
 * rejects for its own caller and never stops the ones behind it.
 */
export const createSerialQueue = (): (<T>(task: () => Promise<T>) => Promise<T>) => {
    let last: Promise<unknown> = Promise.resolve();

    return (task) => {
        const run = last.then(task);
        last = run.catch(() => undefined);
        return run;
    };
};
