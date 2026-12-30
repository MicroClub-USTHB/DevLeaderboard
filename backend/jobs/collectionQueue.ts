import { createSerialQueue } from "../lib/serialQueue.js";

/**
 * Shared by the refresh and the last-month jobs. Both are due at 00:00 on the
 * 1st, and a collection is heavy on the GitHub quota and on memory, so they
 * take turns instead of collecting side by side.
 */
export const enqueueCollection = createSerialQueue();
