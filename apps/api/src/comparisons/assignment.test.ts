import { expect, it } from "@effect/vitest";
import * as fc from "fast-check";
import type { PlayerStatVector } from "../player-stats";
import { assignSlots } from "./assignment";
import { seasonScores } from "./lineup-scoring";

const average = (playerId: number, stats: Partial<PlayerStatVector>) => ({
  playerId,
  perGameAverages: {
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
    ...stats,
  },
});

it("weights each category equally, reverses TO and gives constant categories zero weight", () => {
  const allNine = average(1, {
    fgm: 4,
    fga: 8,
    ftm: 3,
    fta: 4,
    threePointersMade: 1,
    points: 12,
    rebounds: 2,
    assists: 1,
    steals: 1,
    blocks: 1,
  });
  const other = average(2, { fga: 8, fta: 4, turnovers: 1 });
  expect([...seasonScores([other, allNine])]).toEqual([
    [1, 9],
    [2, -9],
  ]);
  expect([
    ...seasonScores([average(1, { points: 30, turnovers: 1 }), average(2, {})]).values(),
  ]).toEqual([0, 0]);
  expect(seasonScores([allNine]).get(1)).toBe(0);
});

it("values makes above the pooled FG and FT rates, including shooting volume", () => {
  for (const shot of ["fg", "ft"] as const) {
    const shooter = (id: number, made: number, attempts: number) =>
      average(id, { [`${shot}m`]: made, [`${shot}a`]: attempts });
    // The pool shoots 10/20. Excess makes are 0.5, 3 and -3.5 respectively.
    const scores = seasonScores([shooter(1, 1, 1), shooter(2, 8, 10), shooter(3, 1, 9)]);
    const deviation = Math.sqrt((0.25 + 9 + 12.25) / 3);
    expect(scores.get(1)).toBeCloseTo(0.5 / deviation);
    expect(scores.get(2)).toBeCloseTo(3 / deviation);
    expect(scores.get(3)).toBeCloseTo(-3.5 / deviation);
  }
});

it("moves a flexible starter for a negative-score specialist and breaks ties by NBA ID", () => {
  const players = [
    { playerId: 4, slotIds: [1], score: -2 },
    { playerId: 3, slotIds: [1], score: -2 },
    { playerId: 2, slotIds: [1, 2], score: 3 },
  ];
  const starts = assignSlots(players);
  expect(starts.get(1)?.playerId).toBe(3);
  expect(starts.get(2)?.playerId).toBe(2);
});

it("matches exhaustive search on tiny eligibility graphs, independent of roster order", () => {
  const roster = fc.array(
    fc.record({ slotIds: fc.subarray([1, 2, 3, 4]), score: fc.integer({ min: -5, max: 5 }) }),
    { maxLength: 6 },
  );
  fc.assert(
    fc.property(roster, (rows) => {
      const players = rows.map((row, i) => ({ ...row, playerId: i + 1 }));
      let best = { starts: 0, score: 0 };
      const search = (index: number, used: number[], score: number) => {
        const player = players[index];
        if (!player) {
          if (used.length > best.starts || (used.length === best.starts && score > best.score)) {
            best = { starts: used.length, score };
          }
          return;
        }
        search(index + 1, used, score);
        for (const id of player.slotIds) {
          if (!used.includes(id)) search(index + 1, [...used, id], score + player.score);
        }
      };
      search(0, [], 0);
      const result = assignSlots(players);
      expect(assignSlots([...players].reverse())).toEqual(result);
      const starters = [...result.values()];
      expect(new Set(starters.map((player) => player.playerId)).size).toBe(result.size);
      for (const [id, player] of result) expect(player.slotIds).toContain(id);
      expect({ starts: result.size, score: starters.reduce((sum, p) => sum + p.score, 0) }).toEqual(
        best,
      );
    }),
    { seed: 100026, numRuns: 150 },
  );
});
