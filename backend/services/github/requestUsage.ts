import { AsyncLocalStorage } from "node:async_hooks";

/** The GitHub requests one piece of work sent, counted where they leave the client. */
export interface RequestUsage {
    /** Every HTTP request sent, retries and token switches included: what the quota sees. */
    total: number;
    rest: number;
    graphql: number;
    /** Requests per endpoint, with logins, repositories and numbers replaced by placeholders. */
    byEndpoint: Record<string, number>;
}

// A stack, so a measurement wrapped around another one (a script timing a
// whole sync) still sees the requests the inner one counts.
const active = new AsyncLocalStorage<readonly RequestUsage[]>();

export const emptyRequestUsage = (): RequestUsage => ({ total: 0, rest: 0, graphql: 0, byEndpoint: {} });

/**
 * Runs `work` and counts into `usage` every GitHub request it makes, including
 * from code it awaits. Runs that share the client at the same time each get
 * their own count. `usage` is the caller's, so it still holds the requests
 * sent before a failure.
 */
export const trackRequests = <T>(usage: RequestUsage, work: () => Promise<T>): Promise<T> =>
    active.run([...(active.getStore() ?? []), usage], work);

/**
 * `GET /repos/:owner/:repo/pulls/:number/reviews` rather than one key per
 * repository, so the counts show which kind of call is expensive.
 */
export const endpointOf = (method: string, path: string): string => {
    const normalized = path
        .split("?")[0]
        .replace(/^\/repos\/[^/]+\/[^/]+/, "/repos/:owner/:repo")
        // GitHub's next-page links name the repository by id instead.
        .replace(/^\/repositories\/\d+/, "/repos/:owner/:repo")
        .replace(/^\/(orgs|users)\/[^/]+/, "/$1/:login")
        .replace(/\/\d+(?=\/|$)/g, "/:number");
    return `${method} ${normalized}`;
};

/** Called by the GitHub client for each request it sends; a no-op outside `trackRequests`. */
export const recordRequest = (method: string, path: string): void => {
    const usages = active.getStore();
    if (usages === undefined) return;

    const endpoint = endpointOf(method, path);
    const isGraphql = path.split("?")[0] === "/graphql";
    for (const usage of usages) {
        usage.total += 1;
        if (isGraphql) usage.graphql += 1;
        else usage.rest += 1;
        usage.byEndpoint[endpoint] = (usage.byEndpoint[endpoint] ?? 0) + 1;
    }
};

/** Endpoints sorted by request count, largest first, for logs and reports. */
export const topEndpoints = (usage: RequestUsage): Array<[string, number]> =>
    Object.entries(usage.byEndpoint).sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
