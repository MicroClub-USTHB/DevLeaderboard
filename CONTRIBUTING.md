# Contributing to DevLeaderboard

Thanks for helping the club see its own work. There are two ways to contribute.

## 1. Report a wrong count (no code)

[Open an issue](https://github.com/MicroClub-USTHB/DevLeaderboard/issues/new) with:
- your GitHub login;
- the period (this month, all time, or a custom range);
- what the board shows, and what you expected;
- links to the commits, pull requests or reviews you think are missing.

The README's ["How it works"](README.md#how-it-works) explains what counts and how.

## 2. Improve the code

1. **Claim an issue.** Pick an issue, or open one for anything bigger than a typo. Comment your plan on it before you start, so two people don't build the same thing. Work on one issue at a time.
2. **Branch from `main`.** Name the branch `type/<issue>-<slug>`, for example `fix/14-all-time-below-month`. Fork the repo if you can't push to it. Keep each pull request to one change.
3. **Set up.** The README's [Quick start](README.md#quick-start) covers the backend, the frontend and the GitHub credentials.
4. **Run the checks before pushing.** CI runs the same checks, except the backend tests (`npm test`):

   ```bash
   cd backend && npm ci && npm run typecheck && npm test
   cd ../frontend && npm ci && npm run lint && npm run build
   ```

   - **Backend tests:** `npm test` only runs tests in `services/github/`, `services/leaderboard/`, `services/link/`, `services/roster/`, `lib/` and `controllers/`. If you add a test file elsewhere, add its folder to the `test` script.
   - **Frontend:** it has no tests. Check UI changes in a browser at 390px wide and in dark mode.
5. **Commit.** Write [Conventional Commits](https://www.conventionalcommits.org/) with a scope, describing the effect, one commit per change. For example: `fix(leaderboard): keep searches in Arabic from failing with a 500`.
6. **Open the pull request** into `main`. Its description has these sections:
   - **What, Why and How.**
   - **Checks:** each command you ran, with test counts.
   - **Not tested:** what you didn't check.

   Write `Closes #n` for each issue it fixes, and name any related issues it leaves open.

### Ground rules

- **GitHub quota comes first.** The org's GitHub App allows 12,500 requests an hour, and one all-time refresh spends about 5,300 of them.
  - A change to collection states its quota cost (GitHub calls added or saved) in the pull request.
  - Frequent or per-member refreshes were declined for their quota cost (#23, #24).
  - Reads (`GET /leaderboard/:org`) serve MongoDB only.
- **One rule on every collection path.** A filter or limit added to the REST scan applies to GraphQL and `collectMember` too. Rate limits key callers with `ipKeyGenerator`, like the refresh limiter.
- **Filtering hides people.** Contributor data stays in the database.
- **A new setting lives in four places:**
  - `backend/config/` (schema and defaults);
  - `backend/.env.example`;
  - `deploy/compose.prod.yml`, where `${VAR-default}` without a colon keeps an empty value empty;
  - `deploy/.env.production.example`.
- **Docs change with the code.** Update `README.md` and `backend/README.md` in the same pull request when the behaviour they describe changes. `PHASE_PROGRESS.md` records what each phase shipped: edit it only where your change makes it wrong.

Questions? Open an issue.
