# DevLeaderboard — backend

A GitHub organization leaderboard API. It collects contribution activity for every contributor of
an organization across **all of its repositories**, ranks them with a composite score, caches the
result in MongoDB, and serves it over a small HTTP API — so the read path never talks to GitHub.

- **Stack:** Express 5 · TypeScript (ESM) · Mongoose
- **Data source:** GitHub REST API (commits across every branch) plus GraphQL for PRs, reviews,
  issues and member discovery
- **Refresh model:** scheduled (cron) + public manual refresh → Mongo cache → cheap reads with
  ETag/304
- **Default organization:** `MicroClub-USTHB`, refreshed at boot

---

## Quick start

```bash
cd backend
npm install
cp .env.example .env        # then fill in GITHUB_TOKEN
npm run dev                 # http://localhost:3000
```

Requirements:

- **Node 22+** (the project uses `import.meta.dirname` and native `fetch`)
- **MongoDB** — either a local instance (default) or **MongoDB Atlas** via `DATABASE_URL`
- A **GitHub PAT** — required at boot.

### GitHub token

- **Classic PAT** with `repo` + `read:org` + `read:user`: full member list, private repositories,
  and private contributions. GitHub only includes private/internal activity in
  `contributionsCollection` when the token has the `read:user` scope.
- **Fine-grained PAT**: also supported. When it cannot read organization membership, the collector
  falls back to the **public member list plus the contributors of every visible repository**.
  Private repositories are included when the token is granted access to them. Because fine-grained
  tokens have no `read:user` scope, the collector reads visible private repositories directly
  (all branches, PRs, reviews, issues) instead of relying on the contribution graph.

**Collection scope.** Every visible repository is scanned, forks included, and every branch is
read. Commits are counted directly from the repository scan (default branch, `gh-pages` and every
other branch) and deduplicated by SHA across branches and repositories — GitHub's contribution graph
is not used for commit counts, because it omits commits it does not credit to a contributor. PRs
count when they were opened or closed/merged in the window; reviews count once per person per PR;
issues count when they were opened or solved in the window (the opener and closer can both receive
credit). For merged PRs whose head branch is gone or lives in a fork, the original commits are read
from `/pulls/{n}/commits`; already-credited commits (including rebased copies, matched by author,
message and authored date) are skipped. PR, review and issue totals still come from GraphQL's
`contributionsCollection`.

**Private contributions.** A leaderboard can only rank activity the token can see. If a contributor
works in a private repository the token cannot access, they will not appear. Grant the token access
to those repositories (fine-grained: *Contents: Read*, *Metadata: Read*, *Pull requests: Read*,
*Issues: Read*), or use a classic PAT with `repo` + `read:user`.

**External projects.** Club work that lives outside the organization is configured with
`LEADERBOARD_EXTRA_REPOS=org=owner/repo` (comma-separated for several). The default counts
`MicroClub-USTHB=maito-guy/wildfire-dz`; set an empty value to disable. The repository is resolved
through GraphQL, marked external, and scanned in full: every branch, PR, review and issue is counted
directly because `contributionsCollection(organizationID:)` never includes it. Commit SHAs already
seen in an organization repository are skipped, so a fork or mirror cannot double-count history.

Configuration is validated with zod at startup: the process refuses to boot with a missing
`GITHUB_TOKEN`, an invalid `LEADERBOARD_CRON` expression, half-configured database credentials, or
an unknown `LOG_LEVEL`.

### Environment variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DATABASE_URL` | — | Full connection string; **wins over everything below** when set |
| `DATABASE_HOST` | `localhost` | MongoDB host (Atlas: `cluster0.xxxxx.mongodb.net`) |
| `DATABASE_PORT` | `27017` | MongoDB port (**ignored** when the scheme is `mongodb+srv`) |
| `DATABASE_SCHEME` | `mongodb` | `mongodb` or `mongodb+srv` — Atlas requires `mongodb+srv` |
| `DATABASE_USER` / `DATABASE_PASSWORD` | *(empty)* | Must be set together; both empty = local unauthenticated MongoDB |
| `DATABASE_NAME` | `devleaderboard` | Database name |
| `RATE_LIMIT_REFRESH_WINDOW_MS` | `900000` | Window for the refresh bucket |
| `RATE_LIMIT_REFRESH_MAX` | `10` | Refreshes per window (refreshes spend GitHub quota) |
| `RATE_LIMIT_CUSTOM_RANGE_WINDOW_MS` | `900000` | Window for new custom ranges started by reads |
| `RATE_LIMIT_CUSTOM_RANGE_MAX` | `5` | New custom ranges one IP can start collecting per window |
| `GITHUB_TOKEN` | — | **Required** PAT |
| `GITHUB_API_URL` | `https://api.github.com` | Override for GitHub Enterprise / failure drills |
| `GITHUB_TIMEOUT_MS` | `15000` | Per-request timeout to GitHub |
| `SCORE_COMMIT` | `5` | Score weight per unique commit |
| `SCORE_PR` | `10` | Score weight per PR opened or closed/merged in the window |
| `SCORE_REVIEW` | `3` | Score weight per PR review (once per person per PR) |
| `SCORE_ISSUE` | `2` | Score weight per issue opened or solved in the window |
| `LEADERBOARD_CRON` | `0 */6 * * *` | 5-field cron expression (server timezone) |
| `LEADERBOARD_ORGS` | `MicroClub-USTHB` | Comma-separated org logins to refresh automatically. Empty = scheduler off |
| `LEADERBOARD_EXTRA_REPOS` | `MicroClub-USTHB=maito-guy/wildfire-dz` | Extra projects counted per org, as `org=owner/repo` (comma-separated). Empty = org-only |
| `LOG_LEVEL` | `info` | `debug` \| `info` \| `warn` \| `error` — one JSON object per line |
| `DISCORD_WEBHOOK_URL` | — | Discord channel webhook for the daily report. Empty = report off. A secret |
| `DISCORD_CRON` | `0 0 * * *` | When the report is posted, 5-field cron read in `DISCORD_TIMEZONE` |
| `DISCORD_TIMEZONE` | `Africa/Algiers` | IANA timezone of the schedule and of "the day"; the server's own timezone never matters |
| `DISCORD_SITE_URL` | *(empty)* | Public site, linked from the report titles. Empty = no links |
| `DISCORD_USERNAME` | `Micro Club Leaderboard` | Name the report is posted under (must not contain "discord") |
| `DISCORD_AVATAR_URL` | `<DISCORD_SITE_URL>/favicon.png` | Picture the report is posted with. Empty without a site = the webhook's own |
| `DISCORD_TODAY_LIMIT` | `10` | People on today's board (1 to 10) |
| `DISCORD_MONTH_LIMIT` | `5` | People on this month's board (1 to 10) |

---

## Scoring

Each contributor's score is a weighted composite:

```
score = SCORE_COMMIT * commits
      + SCORE_PR     * pullRequests
      + SCORE_REVIEW * reviews
      + SCORE_ISSUE  * issues
```

- Ranks are assigned by `score` descending; ties are broken deterministically.
- **Bots are filtered out** (GitHub `[bot]` suffixes, `-bot` login suffixes, and a denylist).
- Contributors are keyed by GitHub **node id** and deduplicated by lowercase login, so members,
  outside collaborators and repository contributors never double-count.
- Contributors with **zero activity** in the selected window are not ranked.

### Periods

| `period` | Window |
|---|---|
| `month` | 1st of the current month, 00:00 UTC → now |
| `all` | organization creation date → now |
| `custom` | `from` → `to` (UTC day boundaries), at most 366 days, `to` not in the future |

Multi-year windows are split into chunks of at most **364 days** because GitHub's
`contributionsCollection` rejects ranges longer than one year; the chunks are summed per
contributor.

### Snapshot keys and caching

A snapshot is unique per `{ org (lowercased), period, rangeKey }`:

- `rangeKey = ""` for `month` and `all`
- `rangeKey = "YYYY-MM-DD_YYYY-MM-DD"` for a custom range

A non-forced refresh serves a cached snapshot while it is fresh:

| Period | Freshness |
|---|---|
| `month` | 15 minutes |
| `all` | 24 hours |
| `custom` | 24 hours |

`force=1` bypasses the cache and always recomputes. Concurrent forced refreshes for the same key
coalesce with each other, but never with an ordinary refresh. Ordinary callers may join a forced run
that is already in progress.

Because of these windows the stored `all` snapshot can end up to about a day before the stored
`month` one, and would miss activity that month already shows. Collecting `all` more often costs too
much GitHub quota, so the gap is closed at read time instead, from MongoDB only
(`services/leaderboard/monthFloor.ts`): when `period=all` is served, each contributor's commits,
pull requests, reviews and issues are raised to at least their value in the stored `month`
snapshot, contributors found only in `month` are added, and score, rank and `rankChange` are
computed again with the normal aggregator against the all-time baseline. This holds because the
month window is always inside the all-time window. It is a lower bound, not a sum: activity newer
than the last all-time collection, by someone whose all-time count is already above their month
count, still appears only after the next all-time refresh. Nothing is lowered, the stored snapshots
are not modified, and `month` and `custom` reads are unchanged.

When at least one row was raised or added, the `period=all` response carries
`monthFloor: { "generatedAt", "windowTo", "updatedAt" }`. `generatedAt` and `windowTo` of the
response still describe the last full all-time collection; the raised rows count activity up to
`monthFloor.windowTo`. `updatedAt` is the last write to the month document, so it moves even when a
write keeps `generatedAt` (a member merged in by `memberSync`). The ETag of a raised all-time read
also includes the `month` snapshot version. `/meta` keeps reporting the stored snapshots as they
are.

Fixed periods also store a `baseline` of contributor ranks; it starts on the first snapshot and is
rotated to the previous snapshot's ranks about every 24 hours. Stored entries carry `rankChange`, the
change since `baseline.capturedAt` (positive up, negative down, `0` unchanged, `null` new, omitted
without a baseline). On `scope=dev` movement is computed at read time against the baseline ranks of
the current Dev members (re-ranked 1..n among them); `custom` ranges omit it. The raw baseline is
never sent to clients.

### Stored GitHub data

A collection does not download again what cannot have changed since the last one
(`services/leaderboard/collectorCache.ts`, stored in the `githubcacheentries` collection by
`models/githubCache.ts`). Each entry is GitHub's raw data with a version taken from a signal GitHub
already returns, and is read from GitHub again only when that version changes:

| Data | Version | Why it is safe |
|---|---|---|
| A merged PR's commits | the merge commit SHA | frozen once the PR is merged |
| A PR's reviews (all of them) | the PR's `updated_at` | every new review moves it |
| A branch's commits since the window start (windows that end now) | the branch's head SHA | every new commit or force-push moves it |
| A user's GraphQL counts for a finished yearly chunk (windows that end now) | fixed | the chunk ended more than a day ago |

Only raw data is stored, never counts: every collection still rebuilds the board from scratch, so
deduplication, squash/rebase handling and the period filters work exactly as without the cache.
Stored commits and reviews name each account by the login it had when they were stored; before the
board is built, their counts move to the login that the collection's fresh data (the org's members,
PRs, issues, and anything just downloaded) gives the same GitHub account, so a renamed user is not
split across two logins.
Entries expire between 4 and 7 days after they are stored (a TTL index; each entry's expiry is spread
at random, so the entries one cold collection stores do not all expire in the same later collection).
Everything is therefore read from GitHub again at least weekly,
which covers deleted repositories, rewritten history and late changes to past contributions. A cache
that cannot be read or written never fails a collection: it then reads GitHub as it would without
the cache.

The last two rows apply to windows that end at the time of the collection: `month`, `all`, and
a custom range that ends today, which is cut off at the current time. A custom range that ended
before today reads branches and contributions from GitHub as before. The PR caches apply to every
period. Each version also starts with the version of the stored shape, so a change to what is stored
makes older entries miss.

---

## API reference

All responses are JSON. Errors use `{ "error": "..." }`. There is no authentication.

| Method | Path | Description |
|---|---|---|
| `GET` | `/leaderboard/:org` | Snapshot from Mongo, or `304` with a matching ETag |
| `GET` | `/leaderboard/:org/meta` | Weights, organization creation date, snapshot freshness |
| `GET` | `/leaderboard/:org/developer-of-the-month` | Last month's first Dev member, on the first days of a month |
| `POST` | `/leaderboard/:org/refresh` | Refresh one period, or `month` + `all` when `period` is omitted |
| `GET` | `/health` | `{ "status": "ok" }` |

### `GET /leaderboard/:org`

Query params:

- `period` — `month` (default) \| `all` \| `custom`
- `from`, `to` — required for `custom`; `YYYY-MM-DD`
- `limit` — `1..100` (default `50`)
- `offset` — number of ranked contributors to skip (default `0`), for pagination
- `q` — case-insensitive substring match on GitHub logins (max 39 chars). Filtering happens after
  ranking, so a match keeps its real `rank`; `total` becomes the number of matches and `boardTotal`
  stays the size of the unfiltered board.

```jsonc
// 200
{
  "org": "microclub-usthb",
  "period": "month",
  "rangeKey": "",
  "generatedAt": "2026-11-22T17:21:14.693Z",
  "windowFrom": "2026-11-01T00:00:00.000Z",
  "windowTo": "2026-11-22T17:21:14.693Z",
  "boardTotal": 12,
  "total": 12,
  "count": 12,
  "entries": [
    { "key": "MDQ6VXNlcjUxMjM5NjU2", "login": "Adel2411", "avatarUrl": "...",
      "commits": 119, "pullRequests": 29, "reviews": 4, "issues": 3,
      "score": 903, "rank": 1 }
  ]
}
```

An entry can also carry `"approximate": true`. That row was added when the member linked their
GitHub after the last full refresh. Linking never starts a repository scan, so the row is counted
from the member's contribution graph alone: its commits are the graph's number, not the scan's, and
it has none of the scan's extras (other branches, PRs closed later, solved issues). The next full
refresh of that period rebuilds the row from the scan and the field is gone. Rank and score are
computed from the numbers shown, like every other row.

- **`202`** when no snapshot exists yet: `{ "org", "period", "rangeKey", "message" }`. Not an error —
  the client can trigger a refresh or wait for the cron run.
- **`400`** for an invalid `org`, `period`, `limit`, `offset`, `q`, or custom range (missing dates,
  `from > to`, future `to`, more than 366 days).
- **`ETag` / `304`:** every `200` carries a weak ETag derived from the snapshot's `updatedAt`
  (falling back to `generatedAt`), scope, audience, contributor count, `limit`, `offset`,
  `rangeKey` and `q`. Send it back as `If-None-Match` to get a bodyless `304`.

### `GET /leaderboard/:org/meta`

```jsonc
{
  "org": "microclub-usthb",
  "orgCreatedAt": "2018-10-13T21:55:27.000Z",
  "scoreWeights": { "Commit": 5, "PullRequest": 10, "Review": 3, "Issue": 2 },
  "snapshots": [
    { "period": "month", "rangeKey": "", "orgCreatedAt": "...",
      "windowFrom": "...", "windowTo": "...", "generatedAt": "..." }
  ]
}
```

### `GET /leaderboard/:org/developer-of-the-month`

```jsonc
{
  "org": "microclub-usthb",
  "developer": { "login": "octocat", "avatarUrl": "...", "score": 1296,
                 "from": "2026-12-01", "to": "2026-12-31" }
}
```

`developer` is `null` after the 5th (UTC), until last month is fully collected, when no Dev member
was active in it, and when the Dev department is not set up. Served from MongoDB and the cached MCID
roster (`services/leaderboard/developerOfTheMonth.ts`). It is worked out on each read from the same
`custom` snapshot as last month's Dev ranking, so the two always agree: a member who links their
GitHub during those days can change both. `503` when the MCID roster is unavailable.

### `POST /leaderboard/:org/refresh`

Query params:

- `period` — optional; omit to refresh `month` and `all` sequentially
- `from`, `to` — required when `period=custom`
- `force` — `0` (default) or `1`; `1` bypasses the freshness window

```jsonc
// 200
{
  "org": "microclub-usthb",
  "results": [
    { "orgLogin": "microclub-usthb", "period": "month", "rangeKey": "",
      "generatedAt": "...", "windowFrom": "...", "windowTo": "...",
      "warnings": [], "skipped": false }
  ]
}
```

The endpoint is public but rate-limited (`RATE_LIMIT_REFRESH_*`) because each run spends GitHub
quota.

GitHub failures are mapped and never surface as `500` from this endpoint:

| Upstream | Response |
|---|---|
| Org doesn't exist | `404` |
| Rate limited (HTTP 429, or 403 with quota exhausted) | `503` + `Retry-After` when GitHub sent a reset time |
| Bad/insufficient token (401/403) | `502` with GitHub's explanation |
| Network failure / GitHub 5xx | `502` |

---

## Scheduling

- `LEADERBOARD_CRON` (default every 6 hours) refreshes `month` and `all` for every org in
  `LEADERBOARD_ORGS`.
- The server runs the same refresh **once at boot**, so the default org has a snapshot before the
  first visitor arrives.
- Runs are **sequential** with overlap protection (`noOverlap`), and the timer is `unref`'d so it
  never keeps the process alive.
- When the Dev department is set up, last month is collected once as a `custom` range, for the
  developer of the month: at 00:00 UTC on the 1st, the moment the month ends, or at boot if that was
  missed. The job runs hourly from the 1st to the 5th, so a failed collection is retried; once the
  month is stored it only reads MongoDB. It takes turns with the refresh above, never side by side.
  This costs **one extra collection of one month, once a month**.
- Other `custom` ranges cannot be scheduled — they are refreshed on demand.
- **The API only serves the orgs in `LEADERBOARD_ORGS`**: any other org answers 404, so a
  visitor cannot make the server collect (and spend GitHub quota on) an arbitrary org.
- **Empty `LEADERBOARD_ORGS` disables the scheduler** (logged as a warning at boot) and lets
  the API serve, and refresh on demand, any org.
- `custom` snapshots expire 30 days after their last refresh (TTL index), so on-demand ranges
  never pile up in Mongo.
- A failure in one org or period is logged and swallowed — the read path keeps serving the
  previous snapshot either way.

### Daily Discord report

When `DISCORD_WEBHOOK_URL` is set, `DISCORD_CRON` (default `0 0 * * *` in `DISCORD_TIMEZONE`,
`Africa/Algiers`: midnight Algeria time) posts two messages per org in `LEADERBOARD_ORGS`:

- **Daily top 10**: the day that just ended in `DISCORD_TIMEZONE` (00:00 to 23:59:59 there),
  always collected fresh (`force`). It is stored as a `custom` snapshot under the key
  `tz:<timezone>:<YYYY-MM-DD>`, so it never collides with a UTC range the site asks for. The
  title links to the site's board for that date (the site counts days in UTC).
- **This month's top 5**: the `month` snapshot, reused when it is fresh.

Each message has the board title and a summary line ("5 active today · 80 commits · 13 PRs"),
then one card per member: their GitHub avatar and login (linked to the profile), the rank, the
score and the non-zero counts. The podium cards are gold, silver and bronze. Discord shows at most
10 cards in one message, which is why each board is its own message. Mentions are disabled, so
the report never pings anyone. Discord `429` and `5xx` answers are retried; a failure is logged
and the next day's run tries again.

To send the report once, right away (same config as the server):

```bash
npm run discord:report                        # dev
node dist/scripts/sendDiscordReport.js        # compiled / inside the container
```

### Failure behavior (by design)

The read path has **no dependency on GitHub**. If GitHub is unreachable, rate-limited, or
returning errors:

- `GET /leaderboard/:org` keeps serving the last cached snapshot (`200`, same ETag),
- `POST .../refresh` fails as an upstream error (`502`/`503`), not a crash.

---

## Architecture

```
backend/
  routes/        Express routers (input surface, refresh rate-limit bucket)
  controllers/   HTTP semantics: validation, status codes, ETag, GitHub→HTTP error mapping
  services/
    leaderboard/   collector → aggregator → sync (single-flight writes, TTL cache)
    github/        typed REST/GraphQL client (timeout, backoff, rate-limit merge)
  models/        Mongoose schemas (LeaderboardSnapshot, GitHubCacheEntry) + migration
  jobs/          node-cron scheduler + boot refresh
  middleware/    request logging, error handling
  lib/           structured JSON logger, bounded-concurrency helper
  config/        zod-validated config, fail-fast at boot
  infra/db/      MongoDB connection
  app.ts         Express app (middleware + routes)
  server.ts      entry point (DB connect, migration, listen, boot refresh, cron)
```

Key decisions:

- **Layered:** routes → controllers → services → models. Controllers never touch GitHub
  directly; services never know about Express.
- **ESM** with `.js` import suffixes; type-only imports use `import type`.
- **Single-flight sync:** ordinary refreshes for the same `{org, period, rangeKey}` coalesce into
  one GitHub collection run. Forced refreshes have their own flight and cannot be downgraded onto an
  ordinary one.
- **GraphQL batching:** contributions are queried 10 logins per request with variables only, never
  string-interpolated. Batches run with bounded concurrency (4); repository contributor scans use
  5.
- **All-branch repository scan:** every visible repository (forks included) is read in two passes.
  The first pass counts default/`gh-pages` commits and records their SHAs; the second pass adds
  non-default-branch commits, PRs closed/merged after being opened, and solved issues. Every PR
  merged in the window reads its original commits from `/pulls/{n}/commits`, regardless of when they
  were authored, so squash, rebase and merge commits produce the same count. Every commit SHA is
  checked against one global set before being credited. A rebase merge is recognised when
  `merge_commit_sha` is a rewritten copy of a PR commit (matched by Git author metadata, date and
  message); its originals are then treated as already credited. Merge commits have more than one
  parent and are not credited to the merger. Scans use bounded concurrency (3 repositories,
  4 branches).
- **Member discovery:** `membersWithRole` when the token may read it; otherwise public members +
  contributors of every visible repository. Repository contributors are unioned on **both** paths,
  and the repository scan also discovers PR authors, reviewers and issue participants who never
  committed. Outside collaborators come from REST `/orgs/{org}/outside_collaborators` (no GraphQL
  field exists); a `403` there is expected for non-owner tokens and is not reported as a snapshot
  warning.
- **Private repositories:** listed when the token can see them. Commits are always counted by the
  direct scan. With `read:user`, GraphQL also supplies PR, review and issue totals and the scan adds
  only the extras; without it (fine-grained tokens), the full all-branch scan supplies every metric,
  so private work is still ranked instead of silently disappearing.
- **External projects:** repositories named in `LEADERBOARD_EXTRA_REPOS` are resolved through
  GraphQL and marked `external`. They are scanned only after every organization repository, so the
  complete org commit set can suppress duplicate SHAs. Their activity is always merged from the
  direct scan because the organization-scoped contribution graph cannot see them.
- **Resilient collection:** bot logins are dropped before querying, and a single unresolvable login
  is retried alone and skipped instead of failing the batch. A batch GitHub cannot answer in time
  (`502`/`504`) is retried one login at a time; a single login that still times out fails the
  collection, so the previous snapshot stays.
- **Security:** helmet, per-IP refresh rate limiting, credential redaction in logs, query strings
  never logged (they may carry secrets). No user accounts and no JWT. The only cookies are the signed
  `lb_state`, `lb_gh_state` and `lb_session` used by the MCID and GitHub sign-ins.

### Logging

One JSON object per line:

```json
{"method":"POST","path":"/leaderboard/microclub-usthb/refresh","status":200,"durationMs":8213.4,"time":"2026-11-22T17:21:40.114Z","level":"info","msg":"request"}
```

Envelope fields (`time`, `level`, `msg`) are written last so caller fields can't forge them, and
any key matching `token|secret|password|authorization|credential|cookie|api key` is redacted
automatically. The logger never throws (unserializable fields degrade to a note).

Every collection, failed ones included, logs one `collected <org>/<period>` line with its
`durationMs`, the GitHub requests it sent (`requests`, `restRequests`, `graphqlRequests`, retries
included) and `byEndpoint`, the requests per endpoint with logins, repositories and numbers replaced
by placeholders.

---

## Testing

```bash
npm run typecheck   # tsc --noEmit (strict)
npm run build       # compile to dist/
```

Live verification performed against `MicroClub-USTHB`:

- all three periods collect successfully with **0 warnings**,
- `month` ≈ 8s, `custom` ≈ 7.5s, `all` ≈ 37s (bounded concurrency),
- `GET` returns `200`, unknown org returns `202` for reads and `404` for refresh,
- `period=7d` and malformed custom ranges return `400`,
- ETag round-trip returns `304`,
- `/meta` reports `orgCreatedAt` and the stored snapshots.

---

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | Dev server with watch (`tsx watch`) |
| `npm run build` | Compile to `dist/` |
| `npm start` | Run the compiled server |
| `npm run typecheck` | Strict type check |
| `npm run discord:report` | Post the daily Discord report once, now |
| `npm run measure:refresh -- [all\|month] [org] [--warm]` | Run one collection without MongoDB and print the GitHub requests it cost; `--warm` runs it again with what the first run stored and lists any count that differs |

---

## Project history

Built phase by phase, each gated on typecheck and live verification before moving on:

- **Foundations** — fail-fast config, centralized error middleware, helmet + rate limiting,
  app/server split, structured logging with redaction, strict tsconfig.
- **GitHub client** — timeouts, capped backoff honoring `retry-after`/`reset`, non-retryable
  permission errors, rate-limit header merging, bounded pagination, no token leakage.
- **Collection & scoring** — pure aggregator, member/outside-collaborator collector, snapshot
  model, single-flight sync.
- **API & scheduling** — leaderboard controller (ETag/304, 202 while empty, GitHub→HTTP mapping),
  dedicated refresh rate-limit bucket, cron with overlap protection.
- **Public rebuild (Nov 2026)** — removed authentication entirely; replaced fixed windows with
  `month | all | custom`; added per-range snapshots, TTL caching with `force`, multi-year chunking,
  bounded concurrency, boot refresh, the member-discovery fallback, bot filtering, and a
  `202`-driven auto-refresh contract for the UI.
