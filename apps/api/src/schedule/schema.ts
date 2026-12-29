import {
  DateTime,
  Effect,
  Option,
  Schema,
  type SchemaAST,
  SchemaGetter,
  SchemaIssue,
} from "effect";

const invalidValue = (input: string, options: SchemaAST.ParseOptions, message: string) =>
  Effect.fail(new SchemaIssue.InvalidValue({ message }, input, options));

const normalizeCalendarDate = (input: string, options: SchemaAST.ParseOptions) => {
  const listedDate = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) 00:00:00$/.exec(input);
  const year = listedDate?.[3];
  const month = listedDate?.[1];
  const day = listedDate?.[2];
  const calendarDate =
    year && month && day ? `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}` : input;

  const parsed = DateTime.make(`${calendarDate}T00:00:00Z`);
  if (
    calendarDate.slice(0, 4) < "1900" ||
    Option.isNone(parsed) ||
    DateTime.formatIsoDateUtc(parsed.value) !== calendarDate
  ) {
    return invalidValue(input, options, "Expected a valid NBA calendar date.");
  }

  return Effect.succeed(calendarDate);
};

const CalendarDateSchema = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/, {
      message: "Expected an ISO calendar date.",
    }),
  ),
  Schema.decode({
    decode: SchemaGetter.transformEffect(normalizeCalendarDate),
    encode: SchemaGetter.transform((date: string) => date),
  }),
);

const ListedGameDateSchema = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{4} 00:00:00)$/, {
      message: "Expected an NBA-listed game date.",
    }),
  ),
  Schema.decode({
    decode: SchemaGetter.transformEffect(normalizeCalendarDate),
    encode: SchemaGetter.transform((date: string) => date),
  }),
);

const UtcTimestampSchema = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(
      /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|\+00:00)$/,
      { message: "Expected a UTC ISO timestamp." },
    ),
  ),
  Schema.decode({
    decode: SchemaGetter.transformEffect((input, options) => {
      const parsed = DateTime.make(input);
      if (
        input.slice(0, 4) < "1900" ||
        Option.isNone(parsed) ||
        DateTime.formatIsoDateUtc(parsed.value) !== input.slice(0, 10)
      ) {
        return invalidValue(input, options, "Expected a valid UTC ISO timestamp.");
      }

      return Effect.succeed(input);
    }),
    encode: SchemaGetter.transform((timestamp: string) => timestamp),
  }),
);

const PositiveTeamIdSchema = Schema.Number.pipe(
  Schema.check(
    Schema.isInt({ message: "Expected an integer team ID." }),
    Schema.isGreaterThan(0, { message: "Expected a positive team ID." }),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER, {
      message: "Expected a safe integer team ID.",
    }),
  ),
);

const TeamIdFromStringSchema = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^\d+$/, {
      message: "Expected a numeric team ID.",
    }),
  ),
  Schema.decodeTo(PositiveTeamIdSchema, {
    decode: SchemaGetter.transform((value: string) => Number(value)),
    encode: SchemaGetter.transform((value: number) => String(value)),
  }),
);

const TeamIdSchema = Schema.Union([PositiveTeamIdSchema, TeamIdFromStringSchema]);

const NbaGameSchema = Schema.Struct({
  gameId: Schema.String.pipe(
    Schema.check(
      Schema.isPattern(/^\d{10}$/, {
        message: "Expected a ten-digit NBA game ID.",
      }),
    ),
  ),
  gameDateTimeUTC: Schema.optionalKey(Schema.NullOr(UtcTimestampSchema)),
  gameStatus: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  gameStatusText: Schema.Trim,
  homeTeam: Schema.Struct({ teamId: TeamIdSchema }),
  awayTeam: Schema.Struct({ teamId: TeamIdSchema }),
});

export const NbaSchedulePayloadSchema = Schema.Struct({
  leagueSchedule: Schema.Struct({
    seasonYear: Schema.optionalKey(Schema.String),
    leagueId: Schema.optionalKey(Schema.String),
    gameDates: Schema.Array(
      Schema.Struct({
        gameDate: ListedGameDateSchema,
        games: Schema.Array(NbaGameSchema),
      }),
    ),
  }),
});

const SeasonSchema = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^\d{4}-\d{2}$/, {
      message: "Season must use the YYYY-YY format.",
    }),
  ),
);

type ScheduleRangeFields = {
  readonly season: string;
  readonly startDate: string;
  readonly endDate: string;
};

const epochDay = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;

export const ScheduleRangeSchema = Schema.Struct({
  season: SeasonSchema,
  startDate: CalendarDateSchema,
  endDate: CalendarDateSchema,
}).pipe(
  Schema.check(
    Schema.makeFilter<ScheduleRangeFields>((range) => {
      if (range.startDate > range.endDate) {
        return "The start date must not be after the end date.";
      }
      if (epochDay(range.endDate) - epochDay(range.startDate) > 365) {
        return "The inclusive date range must not exceed 366 days.";
      }
      return undefined;
    }),
  ),
);

export type NbaSchedulePayload = typeof NbaSchedulePayloadSchema.Type;
