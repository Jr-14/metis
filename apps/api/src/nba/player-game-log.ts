import {
  DateTime,
  Effect,
  Option,
  Schema,
  type SchemaAST,
  SchemaGetter,
  SchemaIssue,
} from "effect";
import { NbaDataError } from "../errors";

const invalidValue = (input: string, options: SchemaAST.ParseOptions, message: string) =>
  Effect.fail(new SchemaIssue.InvalidValue({ message }, input, options));

const monthNumbers: Readonly<Record<string, string>> = {
  JAN: "01",
  FEB: "02",
  MAR: "03",
  APR: "04",
  MAY: "05",
  JUN: "06",
  JUL: "07",
  AUG: "08",
  SEP: "09",
  OCT: "10",
  NOV: "11",
  DEC: "12",
};

const normalizedGameDate = (input: string): string | undefined => {
  if (/^\d{4}-\d{2}-\d{2}$/.test(input)) return input;

  const match = /^([A-Z]{3})\s+(\d{1,2}),\s+(\d{4})$/i.exec(input);
  const month = match?.[1] ? monthNumbers[match[1].toUpperCase()] : undefined;
  const day = match?.[2];
  const year = match?.[3];
  return month && day && year ? `${year}-${month}-${day.padStart(2, "0")}` : undefined;
};

const parseCalendarDate = (input: string, options: SchemaAST.ParseOptions) => {
  const date = normalizedGameDate(input);
  const parsed = date ? DateTime.make(`${date}T00:00:00Z`) : Option.none();
  if (
    !date ||
    date.slice(0, 4) < "1900" ||
    Option.isNone(parsed) ||
    DateTime.formatIsoDateUtc(parsed.value) !== date
  ) {
    return invalidValue(input, options, "Expected a valid NBA calendar date.");
  }

  return Effect.succeed(date);
};

export const PlayerStatsAsOfDateSchema = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/, {
      message: "As-of date must use the YYYY-MM-DD format.",
    }),
  ),
  Schema.decode({
    decode: SchemaGetter.transformEffect(parseCalendarDate),
    encode: SchemaGetter.transform((date: string) => date),
  }),
);

const NbaGameDateSchema = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^(?:\d{4}-\d{2}-\d{2}|[A-Z]{3}\s+\d{1,2},\s+\d{4})$/i, {
      message: "Expected an NBA player game date.",
    }),
  ),
  Schema.decode({
    decode: SchemaGetter.transformEffect(parseCalendarDate),
    encode: SchemaGetter.transform((date: string) => date),
  }),
);

const SafeIntegerSchema = Schema.Union([Schema.Number, Schema.NumberFromString]).pipe(
  Schema.check(
    Schema.isInt({ message: "Expected an integer." }),
    Schema.isGreaterThanOrEqualTo(0, { message: "Expected a non-negative integer." }),
    Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER, {
      message: "Expected a safe integer.",
    }),
  ),
);

const PositiveIntegerSchema = SafeIntegerSchema.pipe(
  Schema.check(Schema.isGreaterThanOrEqualTo(1, { message: "Expected a positive integer." })),
);

const NonEmptyGameIdSchema = Schema.String.pipe(
  Schema.check(Schema.isNonEmpty({ message: "Expected a non-empty game ID." })),
);

const MinutesSchema = Schema.Union([
  Schema.String,
  Schema.Number.pipe(
    Schema.check(Schema.isGreaterThanOrEqualTo(0, { message: "Expected non-negative minutes." })),
  ),
  Schema.Null,
]);

const PlayerGameLogEntrySchema = Schema.Struct({
  playerId: PositiveIntegerSchema,
  gameId: NonEmptyGameIdSchema,
  gameDate: NbaGameDateSchema,
  minutes: MinutesSchema,
  fgm: SafeIntegerSchema,
  fga: SafeIntegerSchema,
  ftm: SafeIntegerSchema,
  fta: SafeIntegerSchema,
  // The NBA's FG3M is the 9-cat 3PM value.
  threePointersMade: SafeIntegerSchema,
  points: SafeIntegerSchema,
  rebounds: SafeIntegerSchema,
  assists: SafeIntegerSchema,
  steals: SafeIntegerSchema,
  blocks: SafeIntegerSchema,
  // The NBA's TOV is the 9-cat TO value.
  turnovers: SafeIntegerSchema,
});

export type PlayerGameLogEntry = typeof PlayerGameLogEntrySchema.Type;

export type PlayerStatVector = {
  readonly fgm: number;
  readonly fga: number;
  readonly ftm: number;
  readonly fta: number;
  readonly threePointersMade: number;
  readonly points: number;
  readonly rebounds: number;
  readonly assists: number;
  readonly steals: number;
  readonly blocks: number;
  readonly turnovers: number;
};

export type PlayerSeasonStats =
  | {
      readonly kind: "no-games";
      readonly playerId: number;
      readonly season: string;
      readonly asOfDate: string;
      readonly gamesPlayed: 0;
      readonly games: readonly [];
      readonly perGameAverages: null;
    }
  | {
      readonly kind: "available";
      readonly playerId: number;
      readonly season: string;
      readonly asOfDate: string;
      readonly gamesPlayed: number;
      readonly games: readonly PlayerGameLogEntry[];
      readonly perGameAverages: PlayerStatVector;
    };

export const calculatePlayerSeasonStats = (
  playerId: number,
  season: string,
  asOfDate: string,
  playerGameLogs: ReadonlyArray<PlayerGameLogEntry>,
): PlayerSeasonStats => {
  const games = playerGameLogs.filter((game) => game.gameDate <= asOfDate);
  if (games.length === 0) {
    return {
      kind: "no-games",
      playerId,
      season,
      asOfDate,
      gamesPlayed: 0,
      games: [],
      perGameAverages: null,
    };
  }

  const average = (select: (game: PlayerGameLogEntry) => number) =>
    games.reduce((total, game) => total + select(game), 0) / games.length;

  return {
    kind: "available",
    playerId,
    season,
    asOfDate,
    gamesPlayed: games.length,
    games,
    perGameAverages: {
      fgm: average((game) => game.fgm),
      fga: average((game) => game.fga),
      ftm: average((game) => game.ftm),
      fta: average((game) => game.fta),
      threePointersMade: average((game) => game.threePointersMade),
      points: average((game) => game.points),
      rebounds: average((game) => game.rebounds),
      assists: average((game) => game.assists),
      steals: average((game) => game.steals),
      blocks: average((game) => game.blocks),
      turnovers: average((game) => game.turnovers),
    },
  };
};

const StatsResponseSchema = Schema.Struct({
  resultSets: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      headers: Schema.Array(Schema.String),
      rowSet: Schema.Array(Schema.Array(Schema.Unknown)),
    }),
  ),
});

const PlayerGameLogHeaderIndexesSchema = Schema.Struct({
  PLAYER_ID: Schema.Int,
  GAME_ID: Schema.Int,
  GAME_DATE: Schema.Int,
  MIN: Schema.Int,
  FGM: Schema.Int,
  FGA: Schema.Int,
  FTM: Schema.Int,
  FTA: Schema.Int,
  FG3M: Schema.Int,
  PTS: Schema.Int,
  REB: Schema.Int,
  AST: Schema.Int,
  STL: Schema.Int,
  BLK: Schema.Int,
  TOV: Schema.Int,
});

const requiredHeaders = new Set([
  "PLAYER_ID",
  "GAME_ID",
  "GAME_DATE",
  "MIN",
  "FGM",
  "FGA",
  "FTM",
  "FTA",
  "FG3M",
  "PTS",
  "REB",
  "AST",
  "STL",
  "BLK",
  "TOV",
]);

const decodeNbaSchema = <S extends Schema.Constraint>(
  schema: S,
  input: unknown,
  endpoint: string,
  message: string,
): Effect.Effect<S["Type"], NbaDataError, S["DecodingServices"]> =>
  Schema.decodeUnknownEffect(schema)(input).pipe(
    Effect.mapError(() => new NbaDataError({ endpoint, message })),
  );

const headerPositions = (headers: ReadonlyArray<string>): Record<string, unknown> => {
  const positions: Record<string, unknown> = {};
  headers.forEach((header, index) => {
    positions[header.trim().toUpperCase()] = index;
  });
  return positions;
};

const hasDuplicateRequiredHeader = (headers: ReadonlyArray<string>): boolean => {
  const seen = new Set<string>();
  for (const header of headers) {
    const normalized = header.trim().toUpperCase();
    if (requiredHeaders.has(normalized) && seen.has(normalized)) return true;
    seen.add(normalized);
  }
  return false;
};

export const decodePlayerGameLogs = (
  payload: unknown,
  requestedPlayerId: number,
  endpoint: string,
): Effect.Effect<ReadonlyArray<PlayerGameLogEntry>, NbaDataError> =>
  Effect.gen(function* () {
    const response = yield* decodeNbaSchema(
      StatsResponseSchema,
      payload,
      endpoint,
      "The NBA response was malformed.",
    );
    const resultSet = response.resultSets.find(
      (candidate) => candidate.name.toLowerCase() === "playergamelog",
    );
    if (!resultSet) {
      return yield* Effect.fail(
        new NbaDataError({
          endpoint,
          message: "The NBA response did not contain PlayerGameLog.",
        }),
      );
    }

    if (hasDuplicateRequiredHeader(resultSet.headers)) {
      return yield* Effect.fail(
        new NbaDataError({
          endpoint,
          message: "PlayerGameLog contained duplicate required headers.",
        }),
      );
    }

    const indexes = yield* decodeNbaSchema(
      PlayerGameLogHeaderIndexesSchema,
      headerPositions(resultSet.headers),
      endpoint,
      "PlayerGameLog was missing required headers.",
    );
    const rows = yield* Effect.forEach(resultSet.rowSet, (row, index) =>
      decodeNbaSchema(
        PlayerGameLogEntrySchema,
        {
          playerId: row[indexes.PLAYER_ID],
          gameId: row[indexes.GAME_ID],
          gameDate: row[indexes.GAME_DATE],
          minutes: row[indexes.MIN],
          fgm: row[indexes.FGM],
          fga: row[indexes.FGA],
          ftm: row[indexes.FTM],
          fta: row[indexes.FTA],
          threePointersMade: row[indexes.FG3M],
          points: row[indexes.PTS],
          rebounds: row[indexes.REB],
          assists: row[indexes.AST],
          steals: row[indexes.STL],
          blocks: row[indexes.BLK],
          turnovers: row[indexes.TOV],
        },
        endpoint,
        `PlayerGameLog row ${index + 1} was malformed.`,
      ),
    );

    const seenGameIds = new Set<string>();
    for (const row of rows) {
      if (row.playerId !== requestedPlayerId || seenGameIds.has(row.gameId)) {
        return yield* Effect.fail(
          new NbaDataError({
            endpoint,
            message: "PlayerGameLog contained a mismatched player or duplicate game.",
          }),
        );
      }
      seenGameIds.add(row.gameId);
    }

    return rows;
  });
