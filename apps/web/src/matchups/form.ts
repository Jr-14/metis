import { type Matchup, MatchupDraftSchema, type Stat, statKeys } from "@metis/contracts";
import { Record as Records, Schema } from "effect";
import { RosterDraftSchema } from "../roster-editor";

export const statLabels = {
  fgm: "FGM",
  fga: "FGA",
  ftm: "FTM",
  fta: "FTA",
  threePointersMade: "3PM",
  points: "PTS",
  rebounds: "REB",
  assists: "AST",
  steals: "STL",
  blocks: "BLK",
  turnovers: "TO",
} satisfies Record<Stat, string>;

export const StatSchema = Schema.Literals(statKeys);
const StatFields = Schema.Record(StatSchema, Schema.String);
export const FormSchema = Schema.Struct({
  startDate: Schema.String,
  endDate: Schema.String,
  opponentRoster: RosterDraftSchema,
  throughDate: Schema.String,
  user: StatFields,
  opponent: StatFields,
});
type Form = typeof FormSchema.Type;

export const blankTotals = {
  throughDate: "",
  user: Records.map(statLabels, () => ""),
  opponent: Records.map(statLabels, () => ""),
};

export const formFromMatchup = (saved: Matchup | null): Form => ({
  startDate: saved?.startDate ?? "",
  endDate: saved?.endDate ?? "",
  opponentRoster: saved?.opponentRoster ?? [],
  ...(!saved?.actuals
    ? blankTotals
    : {
        throughDate: saved.actuals.throughDate,
        user: Records.map(saved.actuals.user, String),
        opponent: Records.map(saved.actuals.opponent, String),
      }),
});

const CountInputs = Schema.Record(
  StatSchema,
  Schema.String.check(
    Schema.isPattern(/^\d+$/, {
      message: "Enter a whole number for every stat on both sides, including zeroes.",
    }),
  ).pipe(Schema.decodeTo(Schema.NumberFromString)),
);

const decodeForm = Schema.decodeUnknownResult(
  Schema.Struct({
    startDate: Schema.String.check(Schema.isNonEmpty({ message: "Enter a start date." })),
    endDate: Schema.String.check(Schema.isNonEmpty({ message: "Enter an end date." })),
    opponentRoster: RosterDraftSchema,
    actuals: Schema.NullOr(
      Schema.Struct({
        throughDate: Schema.String.check(
          Schema.isNonEmpty({ message: "Enter the totals-through date." }),
        ),
        user: CountInputs,
        opponent: CountInputs,
      }),
    ),
  }).pipe(Schema.decodeTo(MatchupDraftSchema)),
);

export const parseForm = ({
  startDate,
  endDate,
  opponentRoster,
  throughDate,
  user,
  opponent,
}: Form) => {
  const empty = !throughDate && statKeys.every((key) => user[key] === "" && opponent[key] === "");
  return decodeForm({
    startDate,
    endDate,
    opponentRoster,
    actuals: empty ? null : { throughDate, user, opponent },
  });
};
