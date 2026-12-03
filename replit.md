# BlastRadius

BlastRadius audits GitHub repositories, pull requests and pasted npm/Python manifests, with a live seven-step trace and saved merge-readiness checklists.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server; use its managed workflow for the assigned port
- `pnpm --filter @workspace/blastradius run dev` — frontend; use the managed workflow for its port and base path
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from the OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Validation: Zod (`zod/v4`), `drizzle-zod`
- API codegen: Orval (from OpenAPI spec)
- Build: esbuild (CJS bundle)

## Where things live

- `lib/api-spec/openapi.yaml` — API contract; regenerate clients after edits
- `lib/db/src/schema/` — persistent audits, checklist items and run steps
- `artifacts/api-server/src/lib/audit-engine.ts` — seven-step orchestration
- `artifacts/api-server/src/lib/external.ts` — bounded GitHub/OSV requests and recovery
- `artifacts/api-server/src/lib/dependencies.ts` — dependency parsing and static risk checks
- `artifacts/blastradius/src/pages/workbench.tsx` — inputs, samples, history and saved report navigation
- `artifacts/blastradius/src/components/` — diagram, replay and checklist report

## Architecture decisions

- Temporary GitHub tokens must remain request-scoped, never saved, logged, included in SSE URLs, or retained in React Query mutation variables. **Why:** the user explicitly required private-repository access without retained credentials.
- No account is required. Browser history uses an anonymous cookie; audit UUID links grant read and checklist-write access. **Why:** immediate testing and cross-device checklist access were approved without account-based workspaces. Treat links as capabilities, not private authenticated documents.
- Query OSV only with exact versions (or versions from supported root npm lockfiles). Do not query a range's lower bound and claim it is installed. **Why:** uncertain versions must not produce false confirmed vulnerability matches.
- Never mask partial scans as safe. Static-only recovery, unresolved versions and unavailable diffs get explicit coverage notes and review actions. **Why:** merge-readiness depends on distinguishing a clean lookup from an unavailable lookup.
- Live execution uses actual server timings without presentation delays. Replay is a separate animation using persisted timings. **Why:** the user wants comparable real run timings and an observable execution pipeline.

## Product

Three input paths: public GitHub URL, pasted `package.json`/`requirements.txt` with optional changed paths, and GitHub URL with a temporary token. Includes two runnable samples, Failure Lab, server-sent snapshots, step metadata, risk scoring, saved findings, persistent checkbox acknowledgements, history and replay at 0.5x/1x. Audits cover root direct dependencies, not every workspace/transitive dependency or source-code exploitability.

## User preferences

The user requested a clean, developer-focused dashboard with the swimlane stacked vertically and readable on mobile.

## Gotchas

- Use the managed artifact workflows; ports and base paths are injected there.
- Raw GitHub fallback cannot reliably retrieve private manifests or PR diffs. Preserve coverage warnings instead of claiming equivalence.
- No raw manifest, token, outbound authorization header or raw fetch exception belongs in logs or persisted step metadata.
- Checklist completion acknowledges review; it does not fix a dependency or certify merge safety.
- Runs interrupted by a server restart are marked failed; a temporary token is intentionally not recoverable.

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
