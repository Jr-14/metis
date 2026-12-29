import { DateTime, Option, Schema } from "effect";
import { LeagueTemplateSchema, RosterPlayersSchema } from "./league-setup";

export const statKeys = [
  "fgm",
  "fga",
  "ftm",
  "fta",
  "threePointersMade",
  "points",
  "rebounds",
  "assists",
  "steals",
  "blocks",
  "turnovers",
] as const;
export type Stat = (typeof statKeys)[number];

export const MatchupIdSchema = Schema.String.check(Schema.isUUID(4));
const PositiveInteger = Schema.Int.check(Schema.isGreaterThan(0));
export const CalendarDate = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/, { message: "Enter a date in YYYY-MM-DD format." }),
  Schema.makeFilter((date) => {
    const parsed = DateTime.make(`${date}T00:00:00Z`);
    if (
      date < "1900" ||
      Option.isNone(parsed) ||
      DateTime.formatIsoDateUtc(parsed.value) !== date
    ) {
      return "Enter a valid NBA calendar date.";
    }
  }),
);

const Count = Schema.Number.check(
  Schema.isInt({ message: "Enter a whole number for every stat." }),
  Schema.isGreaterThanOrEqualTo(0, { message: "Totals cannot be negative." }),
);
const Totals = Schema.Record(Schema.Literals(statKeys), Count).check(
  Schema.makeFilter((stats) => {
    if (stats.fgm > stats.fga) return "FGM cannot exceed FGA.";
    if (stats.ftm > stats.fta) return "FTM cannot exceed FTA.";
    if (stats.threePointersMade > stats.fgm) return "3PM cannot exceed FGM.";
  }),
);

export const ActualsSchema = Schema.Struct({
  throughDate: CalendarDate,
  user: Totals,
  opponent: Totals,
});
export type Actuals = typeof ActualsSchema.Type;

const dates = { startDate: CalendarDate, endDate: CalendarDate };
const editable = {
  opponentRoster: RosterPlayersSchema,
  actuals: Schema.NullOr(ActualsSchema),
};

export const matchupDateProblem = ({
  startDate,
  endDate,
  actuals,
}: {
  readonly startDate: string;
  readonly endDate: string;
  readonly actuals: Actuals | null;
}) => {
  if (startDate > endDate) return "The end date must be on or after the start date.";
  if (actuals === null) return;
  const firstThroughDate = DateTime.formatIsoDateUtc(
    DateTime.subtract(DateTime.makeUnsafe(`${startDate}T00:00:00Z`), { days: 1 }),
  );
  if (actuals.throughDate < firstThroughDate || actuals.throughDate > endDate) {
    return `Totals through must be between ${firstThroughDate} and ${endDate}.`;
  }
  if (
    actuals.throughDate < startDate &&
    statKeys.some((key) => actuals.user[key] !== 0 || actuals.opponent[key] !== 0)
  ) {
    return "Totals before the first matchup day must be zero for both teams.";
  }
};

export const MatchupDraftSchema = Schema.Struct({ ...dates, ...editable }).check(
  Schema.makeFilter(matchupDateProblem),
);
export type MatchupDraft = typeof MatchupDraftSchema.Type;

// A client-chosen ID lets the browser check a lost create response without creating a duplicate.
export const CreateMatchupSchema = Schema.Struct({
  id: MatchupIdSchema,
  ...dates,
  ...editable,
}).check(Schema.makeFilter(matchupDateProblem));
export type CreateMatchup = typeof CreateMatchupSchema.Type;

export const UpdateMatchupSchema = Schema.Struct({
  expectedRevision: PositiveInteger,
  ...editable,
});
export type UpdateMatchup = typeof UpdateMatchupSchema.Type;

export const StarterConflictSchema = Schema.Struct({
  date: CalendarDate,
  slotId: PositiveInteger,
  nbaPlayerId: PositiveInteger,
  reason: Schema.Literals(["removed", "ineligible"]),
});

const identity = { id: MatchupIdSchema, revision: PositiveInteger, ...dates };
export const MatchupSchema = Schema.Struct({
  ...identity,
  template: LeagueTemplateSchema,
  ...editable,
  starterConflicts: Schema.Array(StarterConflictSchema),
}).check(Schema.makeFilter(matchupDateProblem));
export type Matchup = typeof MatchupSchema.Type;

export const matchupPageSize = 20;
export const MatchupListSchema = Schema.Struct({
  matchups: Schema.Array(
    Schema.Struct({ ...identity, totalsThrough: Schema.NullOr(CalendarDate) }),
  ),
  hasMore: Schema.Boolean,
});
export type MatchupList = typeof MatchupListSchema.Type;
