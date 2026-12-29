# Metis

NBA Fantasy Decision Model.

See [Metis v1 architecture](docs/architecture.md) for the decision engine, replay, and testing design.

## Requirements

- Node.js 24.11+ on the 24.x line, or Node.js 26+
- pnpm 12.31.0 (use Corepack when available, or install with
  `npm install --global pnpm@12.31.0`)

## Setup

```sh
pnpm install
pnpm db:migrate
pnpm dev
```

The Vite browser shell is available at <http://localhost:5173>. Its
`/api` requests are proxied to the Hono API at <http://localhost:3000>;
<http://localhost:5173/api/health> and <http://localhost:3000/api/health>
both return the API health response.

The API stores SQLite data in `apps/api/data/metis.sqlite` by default. Set
`DATABASE_URL` to another filesystem path before running migrations or the API
to use a different database. Tests use an isolated in-memory database.

The backend exposes `GET /api/nba/players?q=<name>&season=YYYY-YY` and
`GET /api/nba/teams/<teamId>/roster?season=YYYY-YY` for NBA player lookup.
Requests use the NBA Swagger proxy from the server; set `NBA_API_BASE_URL` to
override its default base URL. Successful directory and team roster results are
cached in the API for up to one minute. Upstream requests have a 15-second
deadline. Players without a current team return `teamId` and `teamAbbreviation`
as `null`.

## Workspace commands

```sh
pnpm dev          # run the API and browser app
pnpm build        # build both apps
pnpm --filter @metis/api start  # run the built API
pnpm typecheck    # type-check both apps
pnpm test         # run API tests
pnpm lint         # lint with Biome
pnpm check        # run Biome formatting and lint checks
pnpm format       # apply Biome formatting
pnpm db:generate  # generate a Drizzle migration from the schema
pnpm db:migrate   # apply checked-in SQLite migrations
```

The checked-in migration creates only the shared `app_metadata` table; it is
not a feature-specific schema. Drizzle records completed migrations, so running
`pnpm db:migrate` again is safe.

## Test tools

API tests use Vitest, with `@effect/vitest` for Effect programs and `fast-check`
for property tests. The web workspace includes Playwright Test for browser tests.
Install its Chromium browser separately:

```sh
pnpm --filter @metis/web exec playwright install chromium
```
