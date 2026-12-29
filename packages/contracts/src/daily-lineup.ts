import { Effect, Schema } from "effect";
import { LeagueTemplateSchema } from "./league-setup";
import { CalendarDate, MatchupIdSchema, MatchupSchema } from "./matchup";

const Id = Schema.Int.check(Schema.isGreaterThan(0));
export const MatchupDaySchema = Schema.Struct({ id: MatchupIdSchema, date: CalendarDate });
export type MatchupDay = typeof MatchupDaySchema.Type;

export const lineupSides = ["user", "opponent"] as const;
export type LineupSide = (typeof lineupSides)[number];
const slot = { side: Schema.Literals(lineupSides), slotId: Id };
export const LineupChoiceSchema = Schema.Union([
  Schema.Struct({ ...slot, state: Schema.Literals(["unset", "empty"]) }),
  Schema.Struct({ ...slot, state: Schema.Literal("assigned"), nbaPlayerId: Id }),
]);
export type LineupChoice = typeof LineupChoiceSchema.Type;

export const availabilityStatuses = ["expected", "out", "questionable"] as const;
export const AvailabilityStatusSchema = Schema.Literals(availabilityStatuses);
export type AvailabilityStatus = typeof AvailabilityStatusSchema.Type;

const PlayerSchema = Schema.Struct({ nbaPlayerId: Id, displayName: Schema.NonEmptyString });
export const TeammatesSchema = Schema.Struct({
  teamId: Schema.NullOr(Id),
  teamAbbreviation: Schema.NullOr(Schema.String),
  players: Schema.Array(PlayerSchema),
});

export const AvailabilityOverrideSchema = Schema.Struct({
  ...PlayerSchema.fields,
  status: AvailabilityStatusSchema,
  teamId: Schema.NullOr(Id),
});
export type AvailabilityOverride = typeof AvailabilityOverrideSchema.Type;

export const DayInputsSchema = Schema.Struct({
  slots: Schema.Array(LineupChoiceSchema),
  availability: Schema.Array(AvailabilityOverrideSchema),
});
export type DayInputs = typeof DayInputsSchema.Type;

export const DailyLineupSchema = Schema.Struct({
  matchup: Schema.Struct({
    id: MatchupIdSchema,
    revision: Id,
    startDate: CalendarDate,
    endDate: CalendarDate,
    template: Schema.Struct({
      scoringSlots: LeagueTemplateSchema.fields.scoringSlots,
      rosterPlayers: LeagueTemplateSchema.fields.rosterPlayers,
    }),
    opponentRoster: MatchupSchema.fields.opponentRoster,
    starterConflicts: MatchupSchema.fields.starterConflicts,
  }),
  date: CalendarDate,
  ...DayInputsSchema.fields,
});
export type DailyLineup = typeof DailyLineupSchema.Type;

// PATCH includes only the choices that changed. A null status removes an override.
export const UpdateDaySchema = Schema.Struct({
  expectedRevision: Id,
  slots: Schema.Array(LineupChoiceSchema)
    .check(Schema.isMaxLength(80))
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
  availability: Schema.Array(
    Schema.Struct({
      nbaPlayerId: Id,
      status: Schema.NullOr(AvailabilityStatusSchema),
      teamId: Schema.optionalKey(Id),
    }),
  )
    .check(Schema.isMaxLength(1000))
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed([]))),
}).check(
  Schema.makeFilter(({ slots, availability }) => {
    if (!slots.length && !availability.length) return "Choose at least one change to save.";
    if (new Set(slots.map(({ side, slotId }) => `${side}:${slotId}`)).size !== slots.length) {
      return "Edit each scoring slot only once per side.";
    }
    if (new Set(availability.map(({ nbaPlayerId }) => nbaPlayerId)).size !== availability.length) {
      return "Choose only one availability status per player.";
    }
  }),
);
export type UpdateDay = typeof UpdateDaySchema.Type;
