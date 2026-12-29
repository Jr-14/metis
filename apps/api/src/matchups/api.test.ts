import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, expect, it } from "@effect/vitest";
import {
  type Actuals,
  type CreateMatchup,
  DailyLineupSchema,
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

const fixture = (
  migrations?: number,
  fetch: typeof globalThis.fetch = async () => Response.error(),
) => {
  const directory = mkdtempSync(join(tmpdir(), "metis-matchups-"));
  const databasePath = join(directory, "metis.sqlite");
  const app = createApp(databasePath, { fetch });
  const client = openDatabase(databasePath);
  onTestFinished(async () => {
    await app.dispose();
    client.close();
    rmSync(directory, { recursive: true, force: true });
  });
  if (migrations === undefined) {
    migrateDatabase(databasePath);
  } else {
    const entries = journal.entries.slice(0, migrations);
    mkdirSync(join(directory, "meta"));
    writeFileSync(join(directory, "meta/_journal.json"), JSON.stringify({ ...journal, entries }));
    for (const { tag } of entries) {
      copyFileSync(
        new URL(`../../drizzle/${tag}.sql`, import.meta.url),
        join(directory, `${tag}.sql`),
      );
    }
    migrate(drizzle(client), { migrationsFolder: directory });
  }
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
  const { databasePath, app, saveLeague, create, read, save } = fixture(2);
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

const dayPath = (date = input.startDate) => `${path}/days/${date}`;
const out = { nbaPlayerId: 17, status: "out" };
const teammate = { nbaPlayerId: 81, status: "questionable", teamId: 100 };
const directoryResponse = () =>
  Response.json({
    resultSets: [
      {
        name: "CommonAllPlayers",
        headers: ["PERSON_ID", "TEAM_ID", "TEAM_ABBREVIATION", "DISPLAY_FIRST_LAST"],
        rowSet: [
          [17, 0, "", "My guard"],
          [42, 100, "BOS", "Their guard"],
          [82, 200, "NYK", "Unrelated"],
        ],
      },
    ],
  });
const rosterResponse = () =>
  Response.json({
    resultSets: [
      {
        name: "CommonTeamRoster",
        headers: ["TeamID", "PLAYER_ID", "PLAYER"],
        rowSet: [
          [100, 42, "Their guard"],
          [100, 81, "Teammate"],
          [100, 82, "Traded"],
          [200, 83, "Wrong team"],
        ],
      },
    ],
  });
const dailyFixture = async (fetch?: typeof globalThis.fetch, migrations?: number) => {
  const base = fixture(migrations, fetch);
  const { scoringSlots } = await base.saveLeague();
  assert.strictEqual((await base.create()).status, 201);
  const slot = (type: string) => {
    const found = scoringSlots.find((item) => item.type === type);
    assert.isDefined(found);
    return found.id;
  };
  const readDay = async (date?: string) => {
    const response = await base.app.request(dayPath(date));
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.headers.get("cache-control"), "no-store");
    return Schema.decodeUnknownSync(DailyLineupSchema)(await response.json());
  };
  const patch = (changes: object, date?: string) =>
    base.app.request(
      dayPath(date),
      write("PATCH", {
        expectedRevision: 1,
        ...changes,
      }),
    );
  const user = { side: "user", slotId: slot("PG"), state: "assigned", nbaPlayerId: 17 };
  const other = { ...user, side: "opponent", nbaPlayerId: 42 };
  const empty = { side: "user", slotId: slot("G"), state: "empty" };
  return { ...base, readDay, patch, slot, user, other, empty };
};

it("upgrades an existing matchup with an empty slot and an assigned starter", async () => {
  const { client, app, databasePath, other, empty, readDay } = await dailyFixture(undefined, 3);
  drizzle(client)
    .insert(matchupLineupSlots)
    .values([
      {
        matchupId: id,
        side: "user",
        date: input.startDate,
        slotId: empty.slotId,
        nbaPlayerId: null,
      },
      {
        matchupId: id,
        side: "opponent",
        date: input.startDate,
        slotId: other.slotId,
        nbaPlayerId: 42,
      },
    ])
    .run();
  expect((await app.request("/api/health")).status).toBe(500);
  migrateDatabase(databasePath);
  expect((await app.request("/api/health")).status).toBe(200);
  const saved = await readDay();
  expect(saved.slots).toEqual(expect.arrayContaining([empty, other]));
  expect(saved.availability).toEqual([]);
});

it("stores both sides, moves a starter, and clears an override independently of the next slate", async () => {
  const { patch, readDay, user, other, empty, save, read } = await dailyFixture();
  const first = await patch({
    slots: [user, other, empty],
    availability: [out, { nbaPlayerId: 42, status: "expected" }],
  });
  expect(first.status).toBe(200);
  const saved = await readDay();
  expect(await first.json()).toEqual(saved);
  expect(saved.slots).toEqual(expect.arrayContaining([user, other, empty]));
  expect(saved.availability).toMatchObject([out, { nbaPlayerId: 42, status: "expected" }]);
  expect(saved.matchup.revision).toBe(2);
  expect((await save(update)).status).toBe(409);
  const next = await readDay("2026-12-29");
  expect(next.availability).toEqual([]);
  expect(next.slots.every((choice) => choice.state === "unset")).toBe(true);
  expect((await patch({ expectedRevision: 2, slots: [user] }, input.endDate)).status).toBe(200);
  const unset = { side: "user", slotId: user.slotId, state: "unset" };
  const moved = { ...user, slotId: empty.slotId };
  expect(
    (
      await patch({
        expectedRevision: 3,
        slots: [moved, unset],
        availability: [{ nbaPlayerId: 17, status: null }],
      })
    ).status,
  ).toBe(200);
  const edited = await readDay();
  expect(edited.slots).toEqual(expect.arrayContaining([unset, moved, other]));
  expect(edited.availability).toMatchObject([{ nbaPlayerId: 42, status: "expected" }]);
  expect((await readDay(input.endDate)).slots).toContainEqual(user);
  await save({ ...update, expectedRevision: 4, opponentRoster: [] });
  expect((await readDay()).matchup.starterConflicts).toMatchObject([{ reason: "removed" }]);
  const clear = { side: "opponent", slotId: other.slotId, state: "empty" };
  expect((await patch({ expectedRevision: 5, slots: [clear] })).status).toBe(200);
  expect((await read()).starterConflicts).toEqual([]);
  expect((await readDay()).slots).toContainEqual(clear);
  expect(saved.slots).toEqual(expect.arrayContaining([user, other, empty]));
  expect(saved.availability[0]).toMatchObject(out);
});

it("rejects invalid dates, assignments, overrides and stale revisions without partial changes", async () => {
  const { app, patch, slot, readDay, user, other, empty } = await dailyFixture();
  expect((await patch({ slots: [user], availability: [out] })).status).toBe(200);
  const saved = await readDay();
  const change = { expectedRevision: 2, slots: [empty] };
  for (const invalid of ["2026-12-27", "2027-01-04", "2026-02-29", "2026-12-32", "2027-1-1"]) {
    expect((await app.request(dayPath(invalid))).status).toBe(400);
    expect((await patch(change, invalid)).status).toBe(400);
  }
  for (const invalid of [
    { revision: 4 },
    { slots: [] },
    { slots: [empty, empty] },
    { slots: [{ ...user, side: "away" }] },
    { slots: [{ ...other, nbaPlayerId: 17 }] },
    { slots: [{ ...user, nbaPlayerId: 42 }] },
    { slots: [{ ...user, slotId: slot("C") }] },
    { slots: [{ ...other, slotId: slot("F") }] },
    { slots: [{ ...empty, slotId: 999 }] },
    { slots: [{ ...empty, nbaPlayerId: 17 }] },
    { slots: [{ ...other, state: "unknown" }] },
    { slots: [{ ...user, slotId: slot("UTIL") }] },
    { slots: [other, { ...other, slotId: slot("G") }] },
    { availability: [out, out] },
    { availability: [{ ...out, status: "probable" }] },
    { availability: [{ ...out, displayName: "Fake" }] },
    { availability: [{ ...out, nbaPlayerId: 999 }] },
  ]) {
    const response = await patch({ ...change, ...invalid });
    expect(response.status, JSON.stringify(invalid)).toBe(400);
    expect(await response.json()).toMatchObject({ error: { code: "VALIDATION_ERROR" } });
  }
  expect((await patch({ slots: [empty] })).status).toBe(409);
  expect(await readDay()).toEqual(saved);
});

it("offers and verifies only teammates of matchup players, using the slate season", async () => {
  const requests: URL[] = [];
  const { app, readDay, patch, empty } = await dailyFixture(async (request) => {
    const url = new URL(request instanceof Request ? request.url : request);
    requests.push(url);
    return url.pathname.endsWith("commonallplayers") ? directoryResponse() : rosterResponse();
  });
  const picker = `${dayPath(input.endDate)}/teammates`;
  expect((await app.request(`${picker}/81`)).status).toBe(400);
  expect(requests).toHaveLength(0);
  expect(await (await app.request(`${picker}/17`)).json()).toMatchObject({
    teamId: null,
    players: [],
  });
  expect(await (await app.request(`${picker}/42`)).json()).toEqual({
    teamId: 100,
    teamAbbreviation: "BOS",
    players: [{ nbaPlayerId: 81, displayName: "Teammate" }],
  });
  const saved = await readDay();
  for (const invalid of [
    { teamId: 200 },
    { nbaPlayerId: 82 },
    { nbaPlayerId: 83 },
    { nbaPlayerId: 99 },
  ]) {
    expect(
      (await patch({ slots: [empty], availability: [{ ...teammate, ...invalid }] })).status,
    ).toBe(400);
  }
  expect(await readDay()).toEqual(saved);
  expect((await patch({ availability: [teammate] })).status).toBe(200);
  expect((await readDay()).availability).toEqual([{ ...teammate, displayName: "Teammate" }]);
  expect(requests.map((url) => url.searchParams.get("Season"))).toEqual(["2026-27", "2026-27"]);
  expect(requests[1]?.searchParams.get("TeamID")).toBe("100");
});

it("reopens and clears a teammate override offline without affecting another matchup", async () => {
  const { databasePath, create, patch, readDay, user } = await dailyFixture(async (request) => {
    const url = new URL(request instanceof Request ? request.url : request);
    return url.pathname.endsWith("commonallplayers") ? directoryResponse() : rosterResponse();
  });
  const otherId = "00000000-0000-4000-8000-000000000002";
  expect((await create({ ...input, id: otherId })).status).toBe(201);
  expect((await patch({ slots: [user], availability: [teammate] })).status).toBe(200);
  const original = await readDay();
  const offline = createApp(databasePath, { fetch: async () => Response.error() });
  try {
    expect(await (await offline.request(dayPath())).json()).toEqual(original);
    const cleared = await offline.request(
      dayPath(),
      write("PATCH", {
        expectedRevision: original.matchup.revision,
        availability: [{ nbaPlayerId: teammate.nbaPlayerId, status: null }],
      }),
    );
    expect(cleared.status).toBe(200);
    const saved = await readDay();
    expect(saved.availability).toEqual([]);
    expect(saved.slots).toEqual(original.slots);
    const other = await offline.request(`/api/matchups/${otherId}/days/${input.startDate}`);
    const separate = Schema.decodeUnknownSync(DailyLineupSchema)(await other.json());
    expect(separate.matchup.revision).toBe(1);
    expect(separate.slots.every((slot) => slot.state === "unset")).toBe(true);
    expect(separate.availability).toEqual([]);
  } finally {
    await offline.dispose();
  }
});

it("rechecks revision after teammate lookup if the opponent changed during the request", async () => {
  const { patch, save, readDay, user } = await dailyFixture(async (request) => {
    const url = new URL(request instanceof Request ? request.url : request);
    if (url.pathname.endsWith("commonallplayers")) return directoryResponse();
    const changed = await save({ ...update, opponentRoster: [] });
    expect(changed.status).toBe(200);
    return rosterResponse();
  });
  const result = await patch({ slots: [user], availability: [teammate] });
  expect(result.status).toBe(409);
  const current = await readDay();
  expect(current.matchup.revision).toBe(2);
  expect(current.slots).not.toContainEqual(user);
  expect(current.availability).toEqual([]);
});

it("leaves both inputs and the revision intact on NBA failure and on database rollback", async () => {
  const { patch, readDay, client, user, empty } = await dailyFixture();
  expect((await patch({ slots: [empty], availability: [out] })).status).toBe(200);
  const before = await readDay();
  const changes = { expectedRevision: 2, slots: [user] };
  expect((await patch({ ...changes, availability: [teammate] })).status).toBe(502);
  expect(await readDay()).toEqual(before);
  client.exec(`CREATE TRIGGER reject_override BEFORE INSERT ON matchup_availability
    BEGIN SELECT RAISE(ABORT, 'test failure'); END`);
  expect((await patch({ ...changes, availability: [{ ...out, status: "expected" }] })).status).toBe(
    500,
  );
  expect(await readDay()).toEqual(before);
});
