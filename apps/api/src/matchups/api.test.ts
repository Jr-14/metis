import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, expect, it } from "@effect/vitest";
import {
  type Actuals,
  type CreateMatchup,
  defaultScoringSlotCounts,
  type LeagueSetupDraft,
  LeagueSetupResponseSchema,
  MatchupListSchema,
  MatchupSchema,
  matchupPageSize,
} from "@metis/contracts";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { Schema } from "effect";
import { onTestFinished } from "vitest";
import journal from "../../drizzle/meta/_journal.json";
import { createApp } from "../app";
import { migrateDatabase } from "../db/migrate";
import { openDatabase } from "../db/persistence";
import { matchupLineupSlots } from "../db/schema";

const setup: LeagueSetupDraft = {
  scoringSlotCounts: defaultScoringSlotCounts,
  benchCount: 3,
  injuredListCount: 1,
  rosterPlayers: [{ nbaPlayerId: 17, displayName: "My guard", positions: ["SG", "PG"] }],
};
const id = "00000000-0000-4000-8000-000000000001";
const opponent = { nbaPlayerId: 42, displayName: "Their guard", positions: ["PG", "SG"] } as const;
const input: CreateMatchup = {
  id,
  startDate: "2026-12-28",
  endDate: "2027-01-03",
  opponentRoster: [opponent],
  actuals: null,
};
const zero = {
  fgm: 0,
  fga: 0,
  ftm: 0,
  fta: 0,
  threePointersMade: 0,
  points: 0,
  rebounds: 0,
  assists: 0,
  steals: 0,
  blocks: 0,
  turnovers: 0,
};
const firstDay: Actuals = { throughDate: "2026-12-27", user: zero, opponent: zero };
const actuals: Actuals = {
  throughDate: "2026-12-31",
  user: {
    fgm: 5,
    fga: 12,
    ftm: 4,
    fta: 7,
    threePointersMade: 3,
    points: 17,
    rebounds: 9,
    assists: 8,
    steals: 2,
    blocks: 1,
    turnovers: 6,
  },
  opponent: { ...zero, ftm: 1, fta: 1, points: 1, blocks: 2 },
};
const update = { expectedRevision: 1, opponentRoster: [opponent], actuals };
const path = `/api/matchups/${id}`;
const write = (method: string, body: unknown) => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

const fixture = (migrated = true) => {
  const directory = mkdtempSync(join(tmpdir(), "metis-matchups-"));
  const databasePath = join(directory, "metis.sqlite");
  if (migrated) migrateDatabase(databasePath);
  const app = createApp(databasePath);
  const client = openDatabase(databasePath);
  onTestFinished(async () => {
    await app.dispose();
    client.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const saveLeague = async (draft = setup) => {
    const response = await app.request("/api/league-setup", write("PUT", draft));
    assert.strictEqual(response.status, 200);
    const { template } = Schema.decodeUnknownSync(LeagueSetupResponseSchema)(await response.json());
    assert.isNotNull(template);
    return template;
  };
  const create = (body: unknown = input) => app.request("/api/matchups", write("POST", body));
  const read = async () =>
    Schema.decodeUnknownSync(MatchupSchema)(await (await app.request(path)).json());
  const save = (body: unknown) => app.request(path, write("PUT", body));
  return { directory, databasePath, app, client, saveLeague, create, read, save };
};

it("upgrades a saved league and copies its slots and roster once per matchup", async () => {
  const { directory, databasePath, app, client, saveLeague, create, read, save } = fixture(false);
  const entries = journal.entries.slice(0, 2);
  mkdirSync(join(directory, "meta"));
  writeFileSync(join(directory, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
  for (const { tag } of entries) {
    copyFileSync(
      new URL(`../../drizzle/${tag}.sql`, import.meta.url),
      join(directory, `${tag}.sql`),
    );
  }
  migrate(drizzle(client), { migrationsFolder: directory });
  const original = await saveLeague();
  assert.strictEqual((await app.request("/api/health")).status, 500);
  migrateDatabase(databasePath);
  assert.strictEqual((await app.request("/api/health")).status, 200);

  const response = await create();
  assert.strictEqual(response.status, 201);
  assert.strictEqual(response.headers.get("location"), path);
  const saved = { ...input, template: original, revision: 1, starterConflicts: [] };
  assert.deepStrictEqual(await response.json(), saved);
  assert.deepStrictEqual(await read(), saved);

  const changed = await saveLeague({
    ...setup,
    benchCount: 1,
    injuredListCount: 0,
    scoringSlotCounts: { ...defaultScoringSlotCounts, C: 1, UTIL: 3 },
    rosterPlayers: [{ nbaPlayerId: 19, displayName: "New player", positions: ["C"] }],
  });
  const second = await create({ ...input, id: "00000000-0000-4000-8000-000000000002" });
  assert.deepStrictEqual(
    Schema.decodeUnknownSync(MatchupSchema)(await second.json()).template,
    changed,
  );
  const correction = { ...update, opponentRoster: [{ ...opponent, positions: ["SF"] }] } as const;
  assert.strictEqual((await save(correction)).status, 200);
  assert.deepStrictEqual(await read(), {
    ...saved,
    revision: 2,
    actuals,
    opponentRoster: correction.opponentRoster,
  });
});

it("distinguishes unset, dated zeroes on the first day, later totals and clearing", async () => {
  const { saveLeague, create, read, save } = fixture();
  await saveLeague();
  await create();
  assert.isNull((await read()).actuals);
  for (const [i, value] of [firstDay, actuals, null].entries()) {
    const response = await save({ ...update, expectedRevision: i + 1, actuals: value });
    assert.strictEqual(response.status, 200);
    const saved = await read();
    assert.strictEqual(saved.revision, i + 2);
    assert.deepStrictEqual(saved.actuals, value);
  }
});

it("rejects invalid creations, missing records and duplicate or stale writes", async () => {
  const { app, saveLeague, create, read, save } = fixture();
  assert.strictEqual((await app.request(path)).status, 404);
  assert.strictEqual((await save(update)).status, 404);
  assert.strictEqual((await app.request("/api/matchups/bad")).status, 400);
  assert.strictEqual((await create()).status, 409);
  await saveLeague();
  for (const invalid of [
    { startDate: "2027-01-04" },
    { startDate: "2026-02-29" },
    { endDate: "2026-12-32" },
    { startDate: "2026-1-01" },
    { actuals: { ...actuals, throughDate: "2026-12-27" } },
    { template: setup },
    { revision: 2 },
    { opponentRoster: [opponent, opponent] },
  ]) {
    assert.strictEqual((await create({ ...input, ...invalid })).status, 400);
  }
  assert.strictEqual((await app.request(path)).status, 404);
  assert.strictEqual((await create({ ...input, actuals })).status, 201);
  const original = await read();
  assert.strictEqual((await create()).status, 409);
  const stale = await save({ ...update, expectedRevision: 2, opponentRoster: [] });
  assert.strictEqual(stale.status, 409);
  expect(await stale.json()).toMatchObject({ error: { code: "MATCHUP_CONFLICT" } });
  assert.deepStrictEqual(await read(), original);
});

it("rejects malformed, incomplete and impossible edits without changing the saved matchup", async () => {
  const { saveLeague, create, read, save } = fixture();
  await saveLeague();
  await create();
  const original = await read();
  for (const invalid of [
    { expectedRevision: undefined },
    { template: setup },
    { startDate: "2026-12-29" },
    { opponentRoster: [opponent, { ...opponent, displayName: "Other name" }] },
    ...[[], ["G"], ["PG", "PG"]].map((positions) => ({
      opponentRoster: [{ ...opponent, positions }],
    })),
    { actuals: { ...actuals, opponent: undefined } },
    { actuals: { ...actuals, user: {} } },
    ...["2026-12-26", "2027-01-04", "2026-02-30", undefined].map((throughDate) => ({
      actuals: { ...actuals, throughDate },
    })),
    ...[
      { fgm: 1 },
      { ftm: 1 },
      { threePointersMade: 1 },
      { points: -1 },
      { rebounds: 1.5 },
      { turnovers: "0" },
      { blocks: Number.MAX_SAFE_INTEGER + 1 },
      { assists: null },
    ].flatMap((stats) =>
      ["user", "opponent"].map((side) => ({
        actuals: { ...actuals, [side]: { ...zero, ...stats } },
      })),
    ),
  ]) {
    assert.strictEqual(
      (await save({ ...update, ...invalid })).status,
      400,
      JSON.stringify(invalid),
    );
  }
  assert.deepStrictEqual(await read(), original);
});

it("surfaces removed and ineligible starters until corrected, leaving the saved slots intact", async () => {
  const { saveLeague, client, create, read, save } = fixture();
  await saveLeague();
  await create();
  const slot = (await read()).template.scoringSlots.find(({ type }) => type === "G");
  assert.isDefined(slot);
  const start = { date: input.startDate, slotId: slot.id, nbaPlayerId: opponent.nbaPlayerId };
  drizzle(client)
    .insert(matchupLineupSlots)
    .values([
      { ...start, matchupId: id, side: "opponent" },
      { ...start, matchupId: id, side: "opponent", date: input.endDate, nbaPlayerId: null },
      { ...start, matchupId: id, side: "user", nbaPlayerId: 17 },
    ])
    .run();
  const snapshot = await read();
  assert.deepStrictEqual(snapshot.starterConflicts, []);
  const removed = await save({ ...update, opponentRoster: [] });
  expect(await removed.json()).toMatchObject({
    starterConflicts: [{ ...start, reason: "removed" }],
  });
  await save({
    ...update,
    expectedRevision: 2,
    opponentRoster: [{ ...opponent, positions: ["C"] }],
  });
  assert.deepStrictEqual((await read()).starterConflicts, [{ ...start, reason: "ineligible" }]);
  await save({ ...update, expectedRevision: 3 });
  assert.deepStrictEqual((await read()).starterConflicts, []);
  assert.deepStrictEqual(snapshot.opponentRoster, [opponent]);
  assert.isNull(snapshot.actuals);
  assert.strictEqual(drizzle(client).select().from(matchupLineupSlots).all().length, 3);
});

it("rolls back totals, revision and the previous roster if replacement fails", async () => {
  const { saveLeague, client, create, read, save } = fixture();
  await saveLeague();
  await create();
  const original = await read();
  client.exec(`CREATE TRIGGER reject_player BEFORE INSERT ON matchup_opponents
    BEGIN SELECT RAISE(ABORT, 'test failure'); END`);
  assert.strictEqual((await save(update)).status, 500);
  assert.deepStrictEqual(await read(), original);
});

it("lists a bounded page by start date then ID, with the confirmed totals date", async () => {
  const { app, saveLeague, create } = fixture();
  await saveLeague();
  const ids = [];
  for (let i = 0; i <= matchupPageSize; i++) {
    const nextId = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    ids.push(nextId);
    const response = await create({
      ...input,
      id: nextId,
      ...(i === 0
        ? {
            startDate: input.endDate,
            actuals: { ...actuals, throughDate: input.endDate },
          }
        : {}),
    });
    assert.strictEqual(response.status, 201);
  }
  const response = await app.request("/api/matchups");
  assert.strictEqual(response.headers.get("cache-control"), "no-store");
  const page = Schema.decodeUnknownSync(MatchupListSchema)(await response.json());
  assert.isTrue(page.hasMore);
  assert.deepStrictEqual(
    page.matchups.map(({ id }) => id),
    [ids[0], ...ids.slice(2).reverse()],
  );
  assert.strictEqual(page.matchups[0]?.totalsThrough, input.endDate);
  assert.isNull(page.matchups[1]?.totalsThrough);
  const last = await app.request(`/api/matchups?offset=${matchupPageSize}`);
  expect(await last.json()).toMatchObject({ matchups: [{ id: ids[1] }], hasMore: false });
  assert.strictEqual((await app.request("/api/matchups?offset=-1")).status, 400);
});
