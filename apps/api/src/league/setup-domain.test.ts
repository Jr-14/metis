import { assert, describe, it } from "@effect/vitest";
import { isEligibleForSlot, LeagueSetupDraftSchema, ScoringSlotTypeSchema } from "@metis/contracts";
import { Result, Schema } from "effect";

const standardDraft = {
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

describe("league setup rules", () => {
  it("checks guard, forward, and utility eligibility using Yahoo positions", () => {
    const multiPositionPlayer = { positions: ["PG", "SF"] as const };

    assert.isTrue(isEligibleForSlot(multiPositionPlayer, "PG"));
    assert.isTrue(isEligibleForSlot(multiPositionPlayer, "G"));
    assert.isTrue(isEligibleForSlot(multiPositionPlayer, "SF"));
    assert.isTrue(isEligibleForSlot(multiPositionPlayer, "F"));
    assert.isTrue(isEligibleForSlot(multiPositionPlayer, "UTIL"));
    assert.isFalse(isEligibleForSlot(multiPositionPlayer, "SG"));
    assert.isFalse(isEligibleForSlot(multiPositionPlayer, "PF"));
    assert.isFalse(isEligibleForSlot(multiPositionPlayer, "C"));
  });

  it("rejects duplicate NBA IDs, invalid counts, and unrecognized Yahoo positions", () => {
    const firstPlayer = standardDraft.rosterPlayers[0];
    if (firstPlayer === undefined) {
      throw new Error("The test fixture needs a roster player.");
    }
    const duplicateRoster = {
      ...standardDraft,
      rosterPlayers: [...standardDraft.rosterPlayers, { ...firstPlayer }],
    };
    const fractionalCount = {
      ...standardDraft,
      scoringSlotCounts: { ...standardDraft.scoringSlotCounts, PG: 1.5 },
    };
    const unrecognizedPosition = {
      ...standardDraft,
      rosterPlayers: [{ ...firstPlayer, positions: ["G"] }],
    };
    const duplicatePosition = {
      ...standardDraft,
      rosterPlayers: [{ ...firstPlayer, positions: ["PG", "PG"] }],
    };

    assert.isTrue(
      Result.isFailure(Schema.decodeUnknownResult(LeagueSetupDraftSchema)(duplicateRoster)),
    );
    assert.isTrue(
      Result.isFailure(Schema.decodeUnknownResult(LeagueSetupDraftSchema)(fractionalCount)),
    );
    assert.isTrue(
      Result.isFailure(Schema.decodeUnknownResult(LeagueSetupDraftSchema)(unrecognizedPosition)),
    );
    assert.isTrue(
      Result.isFailure(Schema.decodeUnknownResult(LeagueSetupDraftSchema)(duplicatePosition)),
    );
  });

  it("does not recognize bench or injured-list as scoring slot types", () => {
    assert.isTrue(Result.isFailure(Schema.decodeUnknownResult(ScoringSlotTypeSchema)("BN")));
    assert.isTrue(Result.isFailure(Schema.decodeUnknownResult(ScoringSlotTypeSchema)("IL")));
  });
});
