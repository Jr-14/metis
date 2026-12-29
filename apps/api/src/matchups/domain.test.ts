import { expect, it } from "@effect/vitest";
import { MatchupDraftSchema, statKeys } from "@metis/contracts";
import { Result, Schema } from "effect";
import * as fc from "fast-check";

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
