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
`/api` requests are proxied to the Hono API at <http://127.0.0.1:3000>;
<http://localhost:5173/api/health> and <http://127.0.0.1:3000/api/health>
both check that the database schema is ready. The API and Vite bind locally by
default. Set `HOST` to override the API bind address.

The API stores SQLite data in `apps/api/data/metis.sqlite` by default. Set
`DATABASE_URL` to another filesystem path before running migrations or the API
to use a different database. Tests use isolated SQLite databases.

The backend exposes `GET /api/nba/players?q=<name>&season=YYYY-YY` and
`GET /api/nba/teams/<teamId>/roster?season=YYYY-YY` for NBA player lookup.
Requests use the NBA Swagger proxy from the server; set `NBA_API_BASE_URL` to
override its default base URL. Successful directory and team roster results are
cached in the API for up to one minute. Upstream requests have a 15-second
deadline. Players without a current team return `teamId` and `teamAbbreviation`
as `null`.

The Yahoo setup template is available at `GET /api/league-setup` and saved with
`PUT /api/league-setup`. It stores stable scoring-slot IDs, NBA roster identities,
manually entered Yahoo positions, and separate bench/injured-list capacities.
`PG`, `SG`, `SF`, `PF`, and `C` are the recognized player position codes; `G`,
`F`, and `UTIL` apply the shared eligibility rules. Bench and injured-list
capacity is never treated as scoring lineup slots.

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

Checked-in Drizzle migrations create the shared metadata table and the league
setup template tables. Drizzle records completed migrations, so running
`pnpm db:migrate` again is safe.

## Test tools

API tests use Vitest, with `@effect/vitest` for Effect programs and `fast-check`
for property tests. The web workspace includes Playwright Test for browser tests.
Install its Chromium browser separately:

```sh
pnpm --filter @metis/web exec playwright install chromium
pnpm --filter @metis/web test:e2e
```
