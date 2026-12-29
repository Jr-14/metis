# Metis

Metis is a replayable start/sit decision engine with a browser workflow. See
[the v1 architecture guide](docs/architecture.md) for the product decisions and snapshot contract.

## Architecture and composition

- **Functional core, imperative shell.** Domain decisions must be pure TypeScript functions, even
  in otherwise simple CRUD features. Pass validated inputs, time, and simulation settings as
  values. Use Effect workflows for gathering inputs, sequencing work, and saving results. Keep
  HTTP, database, and provider types out of the core.
- **Separate policy from mechanism.** Policies define what is allowed, required, or preferred;
  mechanisms implement how to achieve it. For lineup assignment, eligibility, priorities, and
  tie-breaks are policies; the search or matching solver is the mechanism. Keep policies visible
  as named rules or typed values and supply them explicitly where the mechanism needs them. A
  replacement solver must honor the same rules and objective. Test policies directly and test
  algorithms against the policy contract. Use ordinary functions and data before introducing a
  policy framework or making a rule configurable.
- **Build deep feature modules.** Keep one Hono API and one `effect/ui` app. Expose a small set of
  meaningful feature operations that hide implementation details. Give each rule and write
  operation one owner. Compose cross-feature workflows through public operations rather than
  writing another feature's data directly or introducing circular imports.
- **Choose patterns for real needs.** Start straightforward CRUD as a Transaction Script: a small
  use-case function that validates, performs the operation, and returns a result. Use a
  Repository when it offers a meaningful persistence interface, an Adapter to isolate an
  external protocol, and a Strategy function when behavior actually varies. Share code when
  callers need the same behavior to evolve together. Similar-looking code alone is a weak
  reason to extract a wrapper or generic base class.
- Model states explicitly when they permit different actions. Use tagged unions and named
  transitions where they eliminate invalid combinations. Keep simple records simple.

## HTTP, contracts, and UI

- Treat external input as `unknown`. The server must decode it, validate domain rules, and
  enforce applicable access rules. Share browser/API schemas in a narrow workspace package
  once both apps need them. Keep the Effect version in sync across apps, and map NBA payloads
  and Drizzle rows to domain values inside their adapters.
- Keep Hono handlers thin: decode the request, call a use case, and map its result. Keep `GET`
  read-only; use resource and command semantics that match the operation. Map expected tagged
  failures to stable error codes and appropriate HTTP statuses in one place. Return only fields
  the caller needs and keep secrets and private payloads out of error responses and logs.
- Define writable fields explicitly. For a partial update, omission leaves a field alone and
  `null` clears it only where clearing is supported. Keep server-owned fields out of write
  inputs. Give transitions such as approval or publication a named command when they carry rules
  or side effects of their own.
- Use Command–Query Separation within the same application and database. Read queries can return
  purpose-built projections; writes go through the operation that enforces the rules. Give lists
  stable ordering with a unique tie-breaker and bound collections that can grow indefinitely.
  Start with simple pagination and use cursors when the workload warrants them.
- Use Effect UI Queries for reads and Commands for saves and explicit runs. Keep drafts, saved
  inputs, and result snapshots distinct. Preserve edits on failure and show what blocks the next
  action. Lead with the recommendation, its margin, and what could flip it. Use the engine's
  category contributions and scenario results, with text for distinctions conveyed visually.
- **No optimistic updates.** Use [immediate intent](docs/ui-design.md#immediate-intent) for
  server-backed writes. Acknowledge the action promptly and keep its pending state separate from
  the last confirmed state. Update saved views only from server-confirmed state. Keep unrelated
  actions available and preserve drafts when a write is rejected. Treat a lost response as an
  unknown outcome; reconcile with the server before reporting success or failure. For a retry of
  the same comparison request, reuse its request key and inputs.

## SQL, transactions, and evolution

- Use Drizzle by default and parameterized SQL when clearer. Use SQL for filtering, joins, and
  set-based reads; keep business policy in the core. Enforce durable invariants with foreign
  keys, uniqueness, and checks where applicable. Choose indexes for actual lookup and ordering
  patterns. Restrict deletion when independent records must survive, cascade only for owned
  children, and archive when a real retention or restoration requirement calls for it.
- Related writes must commit or roll back together. Let the use case own the transaction.
  Use constraints or conditional writes to handle races rather than relying on separate checks
  and writes. Keep transactions short and keep external calls and CPU-heavy work outside them.
  Consider an outbox if a post-commit external side effect must be delivered reliably.
- Check matchup revisions on saves and comparison requests so stale tabs cannot silently
  overwrite or run different inputs. Use a request key with database-enforced uniqueness for
  comparison creation. Resolve a completed retry before live-state checks: the same request
  returns its saved result, while reuse of the key with different inputs is a conflict. A new
  run still needs to pass admission checks.
- Run checked-in migrations explicitly. Verify schema readiness, not merely database
  connectivity. Prefer additive changes to supported APIs and persisted data; add and backfill
  fields before making them required. Test upgrades from an existing schema with saved records.
  Version durable snapshots independently of HTTP contracts and keep saved results readable.

## Effect and runtime guidance

- Validate configuration at startup and construct runtime dependencies there. Use Layers for
  live and test implementations. Scope resource lifetimes, keep one runtime per app instance,
  and execute Effects at entry points. Compose Effects inside services.
- Bound concurrency, propagate time budgets and cancellation, and let one layer own retries.
  Retry transient failures only where repetition is safe. Keep unexpected failures diagnosable.
  Measure input collection, simulation, and persistence before introducing worker or background
  infrastructure.
- Define freshness for each use of upstream data. For the final v1 cutoff check, request the
  schedule from the NBA proxy and accept a valid response even if the proxy served it from cache.
  Its listed times govern admission; a cached response can miss a late schedule change. If the
  response cannot establish the slate and cutoff, block the run. Atomically save the frozen
  snapshot and result. Replay uses the recorded inputs, versions, seed, and settings.
- Bind locally by default and keep web/API requests same-origin. Make broader access an
  explicit deployment choice with access controls at the hosting boundary.

## Correctness and testing

- Test changed behavior at the narrowest boundary that can catch the failure. For writes, verify
  persisted state and that a rejected operation leaves it unchanged. For reads, check the
  ordering, filtering, or missing-record behavior the operation promises. Reproduce bugs in a
  regression test first when practical.
- Use small hand-calculated examples for rules and `fast-check` properties for invariants over
  valid domain inputs. Compare algorithms with a simple reference on tiny problems when possible.
  Fuzz decoders separately with malformed and varied payloads. Keep CI bounded, offline, and
  reproducible; retain seeds and shrunk counterexamples when properties fail. Assess real-world
  model quality separately from software correctness.
- Prefer real lightweight dependencies and control external inputs, time, and failures at their
  seams. Keep the data that matters to a test visible. Use the actual Hono app and migrated,
  isolated SQLite for integration, and run the full browser workflow against a disposable
  database, recorded NBA data, and a fixed clock. Cover timeout, stale input, and rollback
  behavior where those paths can affect correctness.
- Use automated checks for important mechanical rules and add targeted dependency checks when
  useful. In review, ask who owns each changed rule, how failure affects state, whether callers
  remain compatible, and which test would catch a regression.

## Tooling

- **Node.js:** Use the project’s pinned version or the current LTS if none is pinned.
- **TypeScript:** Enable strict mode. Prefer `unknown` over `any` and narrow types before use.
- **Effect schemas:** Parse untrusted inputs and external data through Effect Schema at the boundary: **parse, don’t validate**. Define schemas that produce the typed values used downstream, use `Schema.decodeUnknownEffect` or the shared request decoder, and map schema failures to typed domain/API errors. Avoid hand-written structural guards (`isRecord`, `typeof` checks), boolean validation followed by casts, or manual field-by-field parsing. For dynamic formats such as NBA header-indexed rows, schema-parse the wire shape and mapped row values; keep only the header-to-index mapping as ordinary transformation.
- **API testing:** Use Vitest as the API test runner/framework; do not use `node:test` or `node:assert`. Test Effect programs with `@effect/vitest` (`it.effect`, `layer`) and test Hono routes in-process with `app.request()` rather than binding a port. Prefer focused unit tests for pure/domain behavior and integration tests for route/service composition; inject fixture-backed clients/layers, isolate SQLite, dispose app runtimes, and avoid live network or wall-clock dependencies.
- **pnpm:** Use `pnpm` for dependencies and scripts. Commit `pnpm-lock.yaml` with dependency changes.
- **Biome:** Use Biome for formatting and linting. Keep all lockfiles (including `pnpm-lock.yaml`, `package-lock.json`, and `skills-lock.json`) excluded from Biome; never format lockfiles. Once installed, run `pnpm exec biome check --write .` and review the changes.
- **Testing:** Add or update tests for behavior changes. Run available type checks and tests before committing.
- **Commits:** Follow Conventional Commits: `type(scope): description`. Scope is optional. Use a concise, imperative summary, e.g. `fix(scoring): handle missing player stats`.
