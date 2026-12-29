import { expect, it } from "@effect/vitest";
import {
  type DailyLineup,
  type LineupChoice,
  MatchupDraftSchema,
  statKeys,
} from "@metis/contracts";
import { Result, Schema } from "effect";
import * as fc from "fast-check";
import { lineupProblem } from "./daily-rules";

const decode = Schema.decodeUnknownResult(MatchupDraftSchema);
const zero = Object.fromEntries(statKeys.map((key) => [key, 0]));

it("accepts dated zeroes from the day before the matchup through its inclusive end", () => {
  const day = 86_400_000;
  const isoDate = (epochDay: number) => new Date(epochDay * day).toISOString().slice(0, 10);
  fc.assert(
    fc.property(
      fc.integer({ min: 18_000, max: 24_000 }),
      fc.integer({ min: 1, max: 14 }),
      (start, days) => {
        const draft = {
          startDate: isoDate(start),
          endDate: isoDate(start + days - 1),
          opponentRoster: [],
        };
        for (const offset of [-2, -1, 0, days - 1, days]) {
          const actuals = { throughDate: isoDate(start + offset), user: zero, opponent: zero };
          const result = decode({ ...draft, actuals });
          expect(Result.isSuccess(result)).toBe(offset >= -1 && offset < days);
          if (Result.isSuccess(result)) expect(result.success.actuals).toEqual(actuals);
        }
      },
    ),
    { seed: 8, numRuns: 50 },
  );
});

it("checks the final starters per side regardless of the order of a move or swap", () => {
  const players = [1, 2, 3].map((nbaPlayerId) => ({
    nbaPlayerId,
    displayName: `Guard ${nbaPlayerId}`,
    positions: ["SG"] as const,
  }));
  const matchup: DailyLineup["matchup"] = {
    id: "00000000-0000-4000-8000-000000000001",
    revision: 1,
    startDate: "2026-12-28",
    endDate: "2027-01-03",
    template: {
      scoringSlots: players.map(({ nbaPlayerId: id }) => ({ id, type: "G", ordinal: id })),
      rosterPlayers: players,
    },
    opponentRoster: players,
    starterConflicts: [],
  };
  const slots: LineupChoice[] = [
    { side: "user", slotId: 1, state: "assigned", nbaPlayerId: 1 },
    { side: "user", slotId: 2, state: "assigned", nbaPlayerId: 2 },
    { side: "user", slotId: 3, state: "assigned", nbaPlayerId: 3 },
    { side: "opponent", slotId: 1, state: "assigned", nbaPlayerId: 1 },
  ];
  const state = fc.oneof(fc.constantFrom("empty", "unset"), fc.integer({ min: 1, max: 3 }));
  fc.assert(
    fc.property(fc.tuple(state, state), ([a, b]) => {
      const edits = [a, b].map(
        (value, i): LineupChoice =>
          value === "empty" || value === "unset"
            ? { side: "user", slotId: i + 1, state: value }
            : { side: "user", slotId: i + 1, state: "assigned", nbaPlayerId: value },
      );
      const valid = a !== 3 && b !== 3 && !(a === b && (a === 1 || a === 2));
      for (const order of [edits, [...edits].reverse()]) {
        expect(lineupProblem({ matchup, slots }, order) === undefined).toBe(valid);
      }
    }),
    { seed: 9, numRuns: 60 },
  );
});
