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

## Matchups

Save a league setup, then open **Matchups → New matchup**. Creation fixes the inclusive
dates, scoring slots, capacities, and your roster with its Yahoo positions. You can add or
correct the opponent and cumulative totals at creation or later. To start the first day
with zeroes, select the preceding NBA date and use **Fill blanks with 0**. Leaving the
date and both sides blank keeps totals unset.

- `POST /api/matchups` takes a client-generated UUID v4 `id`, `startDate`, `endDate`,
  `opponentRoster` (the same player format as league setup), and `actuals`. Reuse the ID
  to check the outcome of an interrupted create with `GET /api/matchups/:id`.
- `GET /api/matchups?offset=0` lists up to 20 summaries by descending start date and ID.
  `hasMore` indicates another page.
- `PUT /api/matchups/:id` replaces `opponentRoster` and `actuals` together. Pass the
  saved `revision` as `expectedRevision`; stale writes return `409`. Reads and saves
  include `starterConflicts` for any saved opponent starters who need correction.

`actuals` is `null` or `{ throughDate, user, opponent }`. Each side supplies whole counts:
`fgm`, `fga`, `ftm`, `fta`, `threePointersMade`, `points`, `rebounds`, `assists`, `steals`,
`blocks`, `turnovers`. Use `YYYY-MM-DD` for all dates. Totals may run through the last
matchup date. A comparison requires totals through the preceding NBA date.

### Daily lineups and availability

Open **Daily lineups & availability** on a saved matchup, choose the NBA slate date,
and use **Save day** to save changes for either side. **Unset** allows projection,
**Keep empty** reserves an empty slot, and choosing a player fixes that starter.
To move a player, clear the first slot and assign the new one before saving. A roster
correction leaves any invalid starts visible with a link to fix each affected day.

Availability applies to one player on one date across both sides. **Default** clears
the override; scheduled players are expected to play by default. Choose a roster player
under **Show teammates of** to load their current NBA teammates for that season.
Teammate statuses are recorded for later models and have no effect on baseline roles.

- `GET /api/matchups/:id/days/:date` returns the matchup revision and dates, both
  rosters, scoring slots and starter conflicts for the chosen day, and saved availability
  overrides. This read needs no NBA access.
- `GET /api/matchups/:id/days/:date/teammates/:playerId` looks up teammates of a player
  on either fantasy roster. A teamless player returns `teamId: null` and an empty list.
- `PATCH /api/matchups/:id/days/:date` saves edits together at `expectedRevision` and
  returns the updated day. Include only changed entries in `slots` and `availability`.
  Supply `teamId` when setting a teammate status; the server verifies team membership.
  To clear an existing override, send its player ID and `status: null`.
  A stale matchup returns `409` without saving any edits.

```json
{
  "expectedRevision": 3,
  "slots": [
    { "side": "user", "slotId": 1, "state": "assigned", "nbaPlayerId": 101 },
    { "side": "user", "slotId": 2, "state": "unset" },
    { "side": "opponent", "slotId": 1, "state": "empty" }
  ],
  "availability": [
    { "nbaPlayerId": 101, "status": "expected" },
    { "nbaPlayerId": 202, "status": "out" },
    { "nbaPlayerId": 303, "teamId": 1610612738, "status": "questionable" },
    { "nbaPlayerId": 404, "status": null }
  ]
}
```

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

Checked-in Drizzle migrations create the metadata, league setup, and matchup tables.
Drizzle records completed migrations, so running
`pnpm db:migrate` again is safe.

## Test tools

API tests use Vitest, with `@effect/vitest` for Effect programs and `fast-check`
for property tests. The web workspace includes Playwright Test for browser tests.
Install its Chromium browser separately:

```sh
pnpm --filter @metis/web exec playwright install chromium
pnpm --filter @metis/web test:e2e
```
