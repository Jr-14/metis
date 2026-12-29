import { Schema } from "effect";

export const scoringSlotTypes = ["PG", "SG", "G", "SF", "PF", "F", "C", "UTIL"] as const;
export const yahooPositions = ["PG", "SG", "SF", "PF", "C"] as const;

export const ScoringSlotTypeSchema = Schema.Literals(scoringSlotTypes);
export type ScoringSlotType = typeof ScoringSlotTypeSchema.Type;

export const YahooPositionSchema = Schema.Literals(yahooPositions);
export type YahooPosition = typeof YahooPositionSchema.Type;

const PositiveSafeIntegerSchema = Schema.Number.pipe(
  Schema.check(
    Schema.isInt({ message: "Expected a whole number." }),
    Schema.isGreaterThanOrEqualTo(1, { message: "Expected a positive number." }),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER, {
      message: "Expected a safe integer.",
    }),
  ),
);

const SlotCountSchema = Schema.Number.pipe(
  Schema.check(
    Schema.isInt({ message: "Slot counts must be whole numbers." }),
    Schema.isBetween(
      { minimum: 0, maximum: 20 },
      { message: "Slot counts must be between 0 and 20." },
    ),
  ),
);

const SlotCapacitySchema = Schema.Number.pipe(
  Schema.check(
    Schema.isInt({ message: "Roster capacity must be a whole number." }),
    Schema.isBetween(
      { minimum: 0, maximum: 20 },
      { message: "Roster capacity must be between 0 and 20." },
    ),
  ),
);

const PlayerNameSchema = Schema.Trim.pipe(
  Schema.check(
    Schema.isNonEmpty({ message: "Player name cannot be empty." }),
    Schema.isMaxLength(120, { message: "Player name is too long." }),
  ),
);

const SlotCountsBaseSchema = Schema.Struct({
  PG: SlotCountSchema,
  SG: SlotCountSchema,
  G: SlotCountSchema,
  SF: SlotCountSchema,
  PF: SlotCountSchema,
  F: SlotCountSchema,
  C: SlotCountSchema,
  UTIL: SlotCountSchema,
});

export const ScoringSlotCountsSchema = SlotCountsBaseSchema.pipe(
  Schema.check(
    Schema.makeFilter((counts) => {
      const total = scoringSlotTypes.reduce((sum, type) => sum + counts[type], 0);
      return total >= 1 && total <= 40
        ? undefined
        : "A league must have between 1 and 40 scoring slots.";
    }),
  ),
);
export type ScoringSlotCounts = typeof ScoringSlotCountsSchema.Type;

export const defaultScoringSlotCounts: ScoringSlotCounts = {
  PG: 1,
  SG: 1,
  G: 1,
  SF: 1,
  PF: 1,
  F: 1,
  C: 2,
  UTIL: 2,
};

export const LeagueRosterPlayerSchema = Schema.Struct({
  nbaPlayerId: PositiveSafeIntegerSchema,
  displayName: PlayerNameSchema,
  positions: Schema.Array(YahooPositionSchema).pipe(
    Schema.check(
      Schema.isMinLength(1, { message: "Choose at least one Yahoo position." }),
      Schema.isMaxLength(yahooPositions.length, {
        message: "A player cannot have more Yahoo positions than there are position codes.",
      }),
      Schema.isUnique({ message: "Yahoo positions must not be repeated." }),
    ),
  ),
});
export type LeagueRosterPlayer = typeof LeagueRosterPlayerSchema.Type;

const RosterPlayerInputSchema = Schema.Struct({
  ...LeagueRosterPlayerSchema.fields,
  displayName: PlayerNameSchema.check(
    Schema.makeFilter((name) =>
      name.includes("\0") ? "Player name cannot contain a null character." : undefined,
    ),
  ),
});

export const RosterPlayersSchema = Schema.Array(RosterPlayerInputSchema).pipe(
  Schema.check(
    Schema.isMaxLength(100, { message: "A roster cannot contain more than 100 players." }),
  ),
  Schema.check(
    Schema.makeFilter((players) => {
      const ids = players.map((player) => player.nbaPlayerId);
      return new Set(ids).size === ids.length
        ? undefined
        : "Each NBA player may appear only once on the roster.";
    }),
  ),
);

export const LeagueSetupDraftSchema = Schema.Struct({
  scoringSlotCounts: ScoringSlotCountsSchema,
  benchCount: SlotCapacitySchema,
  injuredListCount: SlotCapacitySchema,
  rosterPlayers: RosterPlayersSchema,
});
export type LeagueSetupDraft = typeof LeagueSetupDraftSchema.Type;

export const ScoringSlotSchema = Schema.Struct({
  id: PositiveSafeIntegerSchema,
  type: ScoringSlotTypeSchema,
  ordinal: PositiveSafeIntegerSchema,
});
export type ScoringSlot = typeof ScoringSlotSchema.Type;

const LeagueTemplateBaseSchema = Schema.Struct({
  scoringSlots: Schema.Array(ScoringSlotSchema),
  benchCount: SlotCapacitySchema,
  injuredListCount: SlotCapacitySchema,
  rosterPlayers: Schema.Array(LeagueRosterPlayerSchema),
});

export const LeagueTemplateSchema = LeagueTemplateBaseSchema.pipe(
  Schema.check(
    Schema.makeFilter((template) => {
      const ids = template.scoringSlots.map((slot) => slot.id);
      const identities = template.scoringSlots.map((slot) => `${slot.type}:${slot.ordinal}`);
      const playerIds = template.rosterPlayers.map((player) => player.nbaPlayerId);
      const hasUniqueSlotIds = new Set(ids).size === ids.length;
      const hasUniqueSlotOrdinals = new Set(identities).size === identities.length;
      const hasUniquePlayers = new Set(playerIds).size === playerIds.length;
      const hasContiguousOrdinals = scoringSlotTypes.every((type) => {
        const ordinals = template.scoringSlots
          .filter((slot) => slot.type === type)
          .map((slot) => slot.ordinal)
          .sort((left, right) => left - right);
        return ordinals.every((ordinal, index) => ordinal === index + 1);
      });

      return hasUniqueSlotIds &&
        hasUniqueSlotOrdinals &&
        hasUniquePlayers &&
        hasContiguousOrdinals &&
        template.scoringSlots.length >= 1 &&
        template.scoringSlots.length <= 40
        ? undefined
        : "The saved league template is inconsistent.";
    }),
  ),
);
export type LeagueTemplate = typeof LeagueTemplateSchema.Type;

export const LeagueSetupResponseSchema = Schema.Struct({
  template: Schema.NullOr(LeagueTemplateSchema),
});
export type LeagueSetupResponse = typeof LeagueSetupResponseSchema.Type;

const NbaPlayerIdSchema = PositiveSafeIntegerSchema;

export const NbaPlayerDirectoryEntrySchema = Schema.Struct({
  personId: NbaPlayerIdSchema,
  displayFirstLast: PlayerNameSchema,
  teamId: Schema.NullOr(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0))),
  teamAbbreviation: Schema.NullOr(Schema.Trim),
});
export type NbaPlayerDirectoryEntry = typeof NbaPlayerDirectoryEntrySchema.Type;

export const PlayerSearchResponseSchema = Schema.Struct({
  season: Schema.String,
  query: Schema.String,
  players: Schema.Array(NbaPlayerDirectoryEntrySchema),
});
export type PlayerSearchResponse = typeof PlayerSearchResponseSchema.Type;

export const nbaSeason = (date: string): string => {
  const startYear = Number(date.slice(0, 4)) - (date.slice(5, 7) < "10" ? 1 : 0);
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
};

export const eligiblePositionsBySlot: Readonly<
  Record<ScoringSlotType, ReadonlyArray<YahooPosition>>
> = {
  PG: ["PG"],
  SG: ["SG"],
  G: ["PG", "SG"],
  SF: ["SF"],
  PF: ["PF"],
  F: ["SF", "PF"],
  C: ["C"],
  UTIL: yahooPositions,
};

/**
 * Shared by lineup assignment and candidate validation. Yahoo eligibility is
 * the source of truth; NBA position is intentionally not considered.
 */
export const isEligibleForSlot = (
  player: Pick<LeagueRosterPlayer, "positions">,
  slotType: ScoringSlotType,
): boolean =>
  player.positions.some((position) => eligiblePositionsBySlot[slotType].includes(position));

export const getScoringSlotCounts = (
  template: Pick<LeagueTemplate, "scoringSlots">,
): ScoringSlotCounts => {
  const count = (type: ScoringSlotType) =>
    template.scoringSlots.filter((slot) => slot.type === type).length;
  return {
    PG: count("PG"),
    SG: count("SG"),
    G: count("G"),
    SF: count("SF"),
    PF: count("PF"),
    F: count("F"),
    C: count("C"),
    UTIL: count("UTIL"),
  };
};
