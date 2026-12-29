import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assert, describe, it } from "@effect/vitest";
import {
  type LeagueSetupDraft,
  LeagueSetupResponseSchema,
  scoringSlotTypes,
} from "@metis/contracts";
import { Schema } from "effect";
import { createApp } from "../app";
import { applyMigrations } from "../db/migrate";
import { openDatabase } from "../db/persistence";

const makeMigratedApp = () => {
  const directory = mkdtempSync(join(tmpdir(), "metis-league-setup-"));
  const databasePath = join(directory, "metis.sqlite");
  const database = openDatabase(databasePath);
  try {
    applyMigrations(database);
  } finally {
    database.close();
  }

  return {
    app: createApp(databasePath),
    databasePath,
    cleanup: () => rmSync(directory, { force: true, recursive: true }),
  };
};

const standardDraft: LeagueSetupDraft = {
  scoringSlotCounts: {
    PG: 1,
    SG: 1,
    G: 1,
    SF: 1,
    PF: 1,
    F: 1,
    C: 2,
    UTIL: 2,
  },
  benchCount: 3,
  injuredListCount: 1,
  rosterPlayers: [
    {
      nbaPlayerId: 201,
      displayName: "Example Player",
      positions: ["PG", "SF"],
    },
  ],
};

const decodeResponse = async (response: Response) =>
  Schema.decodeUnknownSync(LeagueSetupResponseSchema)(await response.json());

const saveDraft = (app: ReturnType<typeof createApp>, draft: unknown) =>
  app.request("/api/league-setup", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(draft),
  });

describe("league setup API", () => {
  it("saves and reloads a complete template while preserving repeated slot identities", async () => {
    const { app, cleanup } = makeMigratedApp();
    try {
      const initialResponse = await app.request("/api/league-setup");
      assert.strictEqual(initialResponse.status, 200);
      assert.deepStrictEqual(await decodeResponse(initialResponse), { template: null });

      const firstSave = await saveDraft(app, standardDraft);
      assert.strictEqual(firstSave.status, 200);
      const firstTemplate = (await decodeResponse(firstSave)).template;
      assert.isNotNull(firstTemplate);
      if (firstTemplate === null) {
        return;
      }

      assert.strictEqual(firstTemplate.scoringSlots.length, 10);
      assert.deepStrictEqual(
        firstTemplate.scoringSlots.map((slot) => slot.type),
        ["PG", "SG", "G", "SF", "PF", "F", "C", "C", "UTIL", "UTIL"],
      );
      assert.strictEqual(firstTemplate.benchCount, 3);
      assert.strictEqual(firstTemplate.injuredListCount, 1);
      assert.deepStrictEqual(firstTemplate.rosterPlayers, standardDraft.rosterPlayers);

      const secondDraft: LeagueSetupDraft = {
        ...standardDraft,
        scoringSlotCounts: { ...standardDraft.scoringSlotCounts, C: 3, UTIL: 1 },
        rosterPlayers: [
          {
            nbaPlayerId: 201,
            displayName: "Example Player",
            positions: ["SF", "PF"],
          },
          {
            nbaPlayerId: 202,
            displayName: "Example Center",
            positions: ["C"],
          },
        ],
      };
      const secondSave = await saveDraft(app, secondDraft);
      assert.strictEqual(secondSave.status, 200);
      const secondTemplate = (await decodeResponse(secondSave)).template;
      assert.isNotNull(secondTemplate);
      if (secondTemplate === null) {
        return;
      }

      for (const oldSlot of firstTemplate.scoringSlots) {
        const retainedSlot = secondTemplate.scoringSlots.find(
          (slot) => slot.type === oldSlot.type && slot.ordinal === oldSlot.ordinal,
        );
        if (oldSlot.type === "UTIL" && oldSlot.ordinal === 2) {
          assert.isUndefined(retainedSlot);
        } else {
          assert.strictEqual(retainedSlot?.id, oldSlot.id);
        }
      }
      assert.strictEqual(secondTemplate.scoringSlots.filter((slot) => slot.type === "C").length, 3);
      assert.deepStrictEqual(secondTemplate.rosterPlayers, secondDraft.rosterPlayers);

      const reloaded = await decodeResponse(await app.request("/api/league-setup"));
      assert.deepStrictEqual(reloaded, { template: secondTemplate });
      assert.isTrue(
        secondTemplate.scoringSlots.every((slot) => scoringSlotTypes.includes(slot.type)),
      );
    } finally {
      await app.dispose();
      cleanup();
    }
  });

  it("rejects duplicate NBA IDs, invalid positions, invalid counts, and malformed JSON", async () => {
    const { app, cleanup } = makeMigratedApp();
    try {
      const originalSave = await saveDraft(app, standardDraft);
      const originalTemplate = (await decodeResponse(originalSave)).template;
      assert.isNotNull(originalTemplate);

      const invalidDrafts: Array<unknown> = [
        {
          ...standardDraft,
          rosterPlayers: [...standardDraft.rosterPlayers, { ...standardDraft.rosterPlayers[0] }],
        },
        {
          ...standardDraft,
          rosterPlayers: [{ ...standardDraft.rosterPlayers[0], positions: ["G"] }],
        },
        {
          ...standardDraft,
          rosterPlayers: [{ ...standardDraft.rosterPlayers[0], positions: ["PG", "PG"] }],
        },
        {
          ...standardDraft,
          rosterPlayers: [{ ...standardDraft.rosterPlayers[0], displayName: "\0Example Player" }],
        },
        {
          ...standardDraft,
          scoringSlotCounts: { ...standardDraft.scoringSlotCounts, PG: 1.5 },
        },
      ];

      for (const draft of invalidDrafts) {
        const response = await saveDraft(app, draft);
        assert.strictEqual(response.status, 400);
      }

      const malformedJson = await app.request("/api/league-setup", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: "{",
      });
      assert.strictEqual(malformedJson.status, 400);

      const reloadedTemplate = (await decodeResponse(await app.request("/api/league-setup")))
        .template;
      assert.deepStrictEqual(reloadedTemplate, originalTemplate);
    } finally {
      await app.dispose();
      cleanup();
    }
  });

  it("rolls back all changes if a roster write fails after updating the slots", async () => {
    const { app, databasePath, cleanup } = makeMigratedApp();
    try {
      const originalSave = await saveDraft(app, standardDraft);
      assert.strictEqual(originalSave.status, 200);
      const original = await decodeResponse(originalSave);

      const database = openDatabase(databasePath);
      try {
        database.exec(`
          CREATE TRIGGER reject_roster_positions BEFORE INSERT ON league_roster_positions
          BEGIN
            SELECT RAISE(ABORT, 'Test roster position failure');
          END
        `);
      } finally {
        database.close();
      }

      const response = await saveDraft(app, {
        ...standardDraft,
        scoringSlotCounts: { ...standardDraft.scoringSlotCounts, PG: 2 },
        benchCount: 4,
        rosterPlayers: [{ nbaPlayerId: 202, displayName: "Example Center", positions: ["C"] }],
      });
      assert.strictEqual(response.status, 500);
      assert.deepStrictEqual(
        await decodeResponse(await app.request("/api/league-setup")),
        original,
      );
    } finally {
      await app.dispose();
      cleanup();
    }
  });
});
