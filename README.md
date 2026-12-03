# BlastRadius

**Know what a merge can break before it lands.**

BlastRadius is a full-stack developer productivity app that audits a GitHub repository, pull request, or pasted dependency manifest for known vulnerabilities, unpinned dependencies, and sensitive file changes. It turns the results into a saved, checkable merge-readiness report—with a live trace of what the server actually did.

**[Live demo → https://blast-radius.replit.app](https://blast-radius.replit.app)**

## Key features

- **GitHub repository and PR audits.** Fetch root manifests through the GitHub REST API and inspect PR changed-file paths at the PR head commit.
- **Private-repository-friendly inputs.** Paste `package.json` or `requirements.txt`, optionally with changed paths, without uploading a repository. Alternatively, supply a temporary GitHub token for a single run.
- **Live OSV.dev vulnerability scanning.** Query npm and PyPI packages through OSV's batch API using exact versions. Reports include advisory links, CVE aliases and severity metadata when available.
- **Static dependency and file checks.** Flag version ranges, wildcards, authentication paths, migrations, `.env` files, and supported lockfile paths for review.
- **Transparent blast-radius scoring.** Produce a deterministic score from 0–100 with the calculation recorded in the trace.
- **Persistent merge-readiness checklists.** Save findings, run steps and checkbox state in PostgreSQL. Open the same audit link on another device to continue reviewing.
- **Observable execution and replay.** Follow seven server-sent audit steps, inspect their metadata, and replay stored timings at **0.5×** or **1×**.
- **Runnable samples and failure injection.** Compare a small pinned manifest with the larger `expressjs/express` repository, or use the Failure Lab to inspect recovery behavior.
- **Responsive workbench.** The four-layer diagram becomes a vertical step list on mobile.

> A checked item acknowledges review; it does not remediate a dependency or certify that a merge is safe.

## Architecture

| Layer | Responsibility | Implementation |
| --- | --- | --- |
| **Page** | Inputs, live trace, findings, checklist, history and replay | React, Vite, TanStack Query, browser `EventSource` |
| **Server** | Input validation, bounded external requests, scan orchestration, scoring and SSE snapshots | Node.js, Express, TypeScript, Zod |
| **Database** | Durable audit reports, checklist state and execution steps | PostgreSQL, Drizzle ORM |
| **Outside Service** | Repository metadata/manifests, changed paths and vulnerability intelligence | GitHub REST API, `raw.githubusercontent.com`, OSV.dev |

The browser starts a run with `POST /api/audits`, receives its audit ID, and subscribes to `GET /api/audits/{id}/events`. Named `snapshot` events contain the current audit, including saved steps and checklist items. The UI also polls saved state to recover from dropped streams and pick up checklist changes from other devices.

### The seven-step audit trace

| Step | Operation | Layer transition |
| --- | --- | --- |
| **01** | Validate Input | Page → Server |
| **02** | Create Audit Run | Server → Database |
| **03** | Fetch Manifest & Diff | Server → Outside Service |
| **04** | Scan Vulnerabilities | Server → Outside Service |
| **05** | Score Blast Radius | Server |
| **06** | Save Report & Steps | Server → Database |
| **07** | Render & Enable Replay | Server → Page |

For pasted manifests, step 03 parses the supplied data locally instead of contacting GitHub. Each step records its status, a concrete summary, input/output metadata, and actual server duration measured with `performance.now()`. Step 07 measures report preparation—not browser paint time.

Steps move from `pending` to `running`, then to `succeeded`, `recovered`, or `failed`. Live scans have no artificial presentation delays; retry backoff is operational. Replay is a separate browser animation driven by persisted `run_steps.duration_ms`, not another external scan.

### Persistence

- **`audits`** — target, source type, blast score, status, findings, coverage notes, total duration and creation time.
- **`checklist_items`** — per-audit severity, review action and persisted completion state.
- **`run_steps`** — numbered operations, layers, statuses, durations, summaries and detail metadata.

## How the score works

The engine adds severity weights across non-coverage findings:

| Severity | Weight |
| --- | ---: |
| Critical | 30 |
| High | 20 |
| Medium | 8 |
| Low | 3 |
| Unknown | 12 |
| Info | 0 |

```text
blast_score = min(100, max(partial_coverage ? 15 : 0, sum(finding_weights)))
```

Unpinned dependencies and most sensitive paths are medium severity; `.env` paths are high severity. The engine applies a minimum score of 15 when it detects incomplete dependency coverage. Coverage notes become explicit checklist actions rather than silently disappearing.

This is a review-prioritization heuristic, not a CVSS score or an exploitability assessment.

## Failure recovery & Failure Lab

External requests have a **10-second timeout**. Retryable failures get **one retry after a 400 ms backoff**.

| Failure | Behavior |
| --- | --- |
| **GitHub 403 / 429 / timeout** | Retry once, then attempt raw-content fallback through `raw.githubusercontent.com`. Successful fallback marks step 03 `recovered`. |
| **GitHub 404** | Mark step 03 `failed`, retain non-token form input, and prompt for a temporary read-only token or pasted manifest. |
| **OSV.dev timeout / 503** | Retry once, then retain static dependency/file checks and mark step 04 `recovered`. Explicitly report that vulnerability coverage is unavailable—not that no vulnerabilities exist. |
| **Server restart during a run** | Mark interrupted runs as failed while retaining saved steps. Start a new run to retry. |

The Failure Lab exposes **None**, **Simulate GitHub 429**, **Simulate OSV Timeout**, and **Simulate Private 404**. Simulated failures are labeled in saved run metadata. GitHub simulations apply to GitHub inputs; the OSV timeout simulation also works with pasted manifests.

Raw-content recovery is best-effort. It cannot reliably recover private content or PR changed-file paths, and it may fall back to the default branch when PR metadata was unavailable. These gaps are reported explicitly.

## Privacy & access model

- Temporary GitHub tokens are held **only in memory for the current run**. They are excluded from database records, logs, SSE URLs, browser storage, and React Query mutation variables.
- The password field is cleared after submission. Retrying authenticated access requires entering the token again.
- Tokens are used for GitHub API reads, not forwarded to the raw-content fallback. Supply a read-only token scoped to the repository you intend to inspect.
- Raw manifest text is not saved to the audit tables. Reports do retain derived metadata such as package names, declared versions, repository URLs, changed paths and findings.
- There is **no account-based authentication**. An anonymous browser cookie scopes server-side history; browser storage remembers audit IDs and sample-run IDs.
- **Anyone holding an audit link can read the report and update its checklist.** Treat shared links as access grants, not private account-protected documents.

## Tech stack

| Area | Technologies |
| --- | --- |
| Frontend | React 19, TypeScript, Vite 7, Tailwind CSS 4, Radix UI, Lucide icons |
| Client state & routing | TanStack Query 5, Wouter |
| Backend | Node.js 24, Express 5, Pino structured logging |
| API contracts | OpenAPI 3.1, Orval-generated React Query clients and Zod validators |
| Persistence | PostgreSQL, Drizzle ORM, `pg` |
| Tooling | pnpm workspace, TypeScript project references, esbuild |

No paid vulnerability API key or application-wide GitHub token is required for public scans.

## Development setup

### Prerequisites

- **Node.js 24** and **pnpm 10**.
- A running **PostgreSQL** database.
- Network access to GitHub, GitHub raw content, and OSV.dev.

The checked-in dependency overrides target **Linux x64 with glibc**, matching the project environment. Some native build packages for macOS, Windows, Alpine/musl and other architectures are explicitly excluded in `pnpm-workspace.yaml`; those platforms need the native-package overrides reviewed before installation.

### 1. Install dependencies and initialize the schema

Run from the repository root:

```bash
pnpm install

# Example only: replace with a connection string for your local development DB.
export DATABASE_URL='postgresql://USER:PASSWORD@localhost:5432/blastradius'

pnpm --filter @workspace/db run push
```

`push` applies the Drizzle schema to the database selected by `DATABASE_URL`. Use a development database. The commands here use shell exports; the app does not automatically load a root `.env` file.

### 2. Start the services

In the provided project environment, use the existing managed API Server and BlastRadius web workflows; their service definitions supply ports and the frontend base path.

For development outside that environment, start each service in its own terminal:

```bash
# Terminal 1: export DATABASE_URL here too if this is a new shell.
PORT=8080 pnpm --filter @workspace/api-server run dev
```

```bash
# Terminal 2
PORT=5173 BASE_PATH=/ pnpm --filter @workspace/blastradius run dev
```

**Use a shared-origin reverse proxy for local browser access.** The frontend calls `/api` on its own origin; Vite does not include an API proxy, and Express does not serve the frontend. Simply opening port 5173 will not connect the full app.

For example, with [Caddy](https://caddyserver.com/) installed locally, save this as a local `Caddyfile`:

```caddyfile
http://localhost:3000 {
    handle /api/* {
        reverse_proxy localhost:8080 {
            flush_interval -1
        }
    }

    handle {
        reverse_proxy localhost:5173
    }
}
```

Run `caddy run --config Caddyfile` in a third terminal and open **http://localhost:3000**. Keep the `/api` prefix intact and disable response buffering for SSE. The provided project router already supplies shared-origin routing, so it does not need this additional local proxy.

### Environment variables

| Variable | Used by | Required / default |
| --- | --- | --- |
| `DATABASE_URL` | API database client and Drizzle schema tooling | Required PostgreSQL connection string |
| `PORT` | API server and Vite, independently | Required per process; local examples use `8080` and `5173` |
| `BASE_PATH` | Vite frontend configuration | Required; `/` for the current app |
| `NODE_ENV` | API logging and frontend tooling | API `dev` script sets `development`; deployed API configuration sets `production` |
| `LOG_LEVEL` | Pino logger | Optional; defaults to `info` |

`SESSION_SECRET`, `GITHUB_TOKEN`, and OSV API credentials are **not required by the current application code**. Optional private-repository tokens are submitted through the UI per audit, not configured as server environment variables. Never commit credentials.

### Useful commands

```bash
# Type-check shared libraries and application packages
pnpm run typecheck

# Regenerate React Query clients and Zod schemas after OpenAPI edits
pnpm --filter @workspace/api-spec run codegen

# Apply development schema changes
pnpm --filter @workspace/db run push

# Type-check and build all packages; Vite requires PORT and BASE_PATH
PORT=5173 BASE_PATH=/ pnpm run build
```

There is no root `dev` script or dedicated automated test script in the current repository. Use the per-service commands above.

## Repository map

```text
artifacts/
  blastradius/        React workbench, SSE client, diagram, replay and report
  api-server/         Express routes, audit engine, dependency checks and API clients
  mockup-sandbox/     Separate design-preview scaffold; not needed to run BlastRadius
lib/
  api-spec/          OpenAPI source and Orval configuration
  api-client-react/  Generated frontend API client and hooks
  api-zod/           Generated request/response validation
  db/                PostgreSQL client and Drizzle table definitions
scripts/             Workspace utilities
```

## Scope & limitations

- Repository scans inspect a root `package.json` or `requirements.txt`; they do not recursively audit monorepo workspaces or the complete transitive dependency tree.
- OSV lookups require exact versions. A root `package-lock.json` can resolve npm versions; unresolved ranges are flagged and excluded from vulnerability queries rather than guessed.
- Sensitive-file checks inspect **paths**, not source contents, secret values, or code semantics. A repository URL alone supplies no changed-file baseline; use a PR or provide changed paths.
- Scans are bounded to 300 direct dependencies, up to 300 PR changed paths, and 100 reported package/advisory matches. Optional advisory-detail enrichment is limited to 40 distinct advisories.
- Python requirement includes, editable installs and VCS directives are not fetched; environment markers are conservatively included rather than evaluated.
- Active execution and SSE delivery are process-local. Saved reports survive restarts, but in-flight scans are not resumed, and a multi-instance deployment would need shared job coordination and event delivery.

BlastRadius makes security review more observable and actionable. It complements dependency updates, human code review and broader security testing—it does not replace them.
