import { Cache, Context, Duration, Effect, Exit, Layer, Schema } from "effect";
import { NbaDataError, type NbaFetchError } from "../errors";
import { NbaHttpClient, type NbaHttpClientOptions } from "./http-client";
import {
  calculatePlayerSeasonStats,
  decodePlayerGameLogs,
  type PlayerSeasonStats,
} from "./player-game-log";

export type NbaPlayerDirectoryEntry = {
  readonly personId: number;
  readonly displayFirstLast: string;
  readonly teamId: number | null;
  readonly teamAbbreviation: string | null;
};

export type NbaTeamRosterEntry = {
  readonly teamId: number;
  readonly playerId: number;
  readonly player: string;
};

type NbaServiceError = NbaFetchError | NbaDataError;
const lookupCachePolicy = {
  capacity: 128,
  timeToLive: (exit: Exit.Exit<unknown, NbaServiceError>) =>
    Exit.isSuccess(exit) ? Duration.minutes(1) : Duration.zero,
};

export type NbaServiceShape = {
  readonly getPlayerDirectory: (
    season: string,
  ) => Effect.Effect<ReadonlyArray<NbaPlayerDirectoryEntry>, NbaServiceError>;
  readonly searchPlayers: (
    season: string,
    query: string,
  ) => Effect.Effect<ReadonlyArray<NbaPlayerDirectoryEntry>, NbaServiceError>;
  readonly getTeamRoster: (
    teamId: number,
    season: string,
  ) => Effect.Effect<ReadonlyArray<NbaTeamRosterEntry>, NbaServiceError>;
  readonly getPlayerSeasonStats: (
    playerId: number,
    season: string,
    asOfDate: string,
  ) => Effect.Effect<PlayerSeasonStats, NbaServiceError>;
};

const dataError = (endpoint: string, message: string): NbaDataError =>
  new NbaDataError({ endpoint, message });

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

const PlayerNameSchema = Schema.Trim.pipe(
  Schema.check(Schema.isNonEmpty({ message: "Expected a non-empty player name." })),
);

const PlayerDirectoryRowSchema = Schema.Struct({
  PERSON_ID: PositiveIntegerSchema,
  DISPLAY_FIRST_LAST: PlayerNameSchema,
  TEAM_ID: Schema.optionalKey(Schema.NullOr(SafeIntegerSchema)),
  TEAM_ABBREVIATION: Schema.optionalKey(Schema.NullOr(Schema.Trim)),
});

const TeamRosterRowSchema = Schema.Struct({
  TeamID: PositiveIntegerSchema,
  PLAYER_ID: PositiveIntegerSchema,
  PLAYER: PlayerNameSchema,
});

const StatsResponseSchema = Schema.Struct({
  resultSets: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      headers: Schema.Array(Schema.String),
      rowSet: Schema.Array(Schema.Array(Schema.Unknown)),
    }),
  ),
});

const PlayerDirectoryHeaderIndexesSchema = Schema.Struct({
  PERSON_ID: Schema.Int,
  DISPLAY_FIRST_LAST: Schema.Int,
  TEAM_ID: Schema.Int,
  TEAM_ABBREVIATION: Schema.Int,
});

const TeamRosterHeaderIndexesSchema = Schema.Struct({
  TeamID: Schema.Int,
  PLAYER_ID: Schema.Int,
  PLAYER: Schema.Int,
});

const decodeNbaSchema = <S extends Schema.Constraint>(
  schema: S,
  input: unknown,
  endpoint: string,
  message: string,
): Effect.Effect<S["Type"], NbaDataError, S["DecodingServices"]> =>
  Schema.decodeUnknownEffect(schema)(input).pipe(
    Effect.mapError(() => dataError(endpoint, message)),
  );

const headerPositions = (headers: ReadonlyArray<string>): Record<string, unknown> => {
  const positions: Record<string, unknown> = {};
  headers.forEach((header, index) => {
    positions[header] = index;
  });
  return positions;
};

const decodePlayerDirectory = Effect.fnUntraced(function* (
  payload: unknown,
  endpoint: string,
): Effect.fn.Return<ReadonlyArray<NbaPlayerDirectoryEntry>, NbaDataError> {
  const response = yield* decodeNbaSchema(
    StatsResponseSchema,
    payload,
    endpoint,
    "The NBA response was malformed.",
  );
  const resultSet = response.resultSets.find((candidate) => candidate.name === "CommonAllPlayers");
  if (!resultSet) {
    return yield* Effect.fail(
      dataError(endpoint, "The NBA response did not contain CommonAllPlayers."),
    );
  }

  const indexes = yield* decodeNbaSchema(
    PlayerDirectoryHeaderIndexesSchema,
    headerPositions(resultSet.headers),
    endpoint,
    "CommonAllPlayers was missing required headers.",
  );
  const rows = yield* Effect.forEach(resultSet.rowSet, (row, index) =>
    decodeNbaSchema(
      PlayerDirectoryRowSchema,
      {
        PERSON_ID: row[indexes.PERSON_ID],
        DISPLAY_FIRST_LAST: row[indexes.DISPLAY_FIRST_LAST],
        ...(indexes.TEAM_ID < row.length ? { TEAM_ID: row[indexes.TEAM_ID] } : {}),
        ...(indexes.TEAM_ABBREVIATION < row.length
          ? { TEAM_ABBREVIATION: row[indexes.TEAM_ABBREVIATION] }
          : {}),
      },
      endpoint,
      `CommonAllPlayers row ${index + 1} was malformed.`,
    ),
  );

  return rows.map((row) => {
    const teamId =
      row.TEAM_ID === null || row.TEAM_ID === undefined || row.TEAM_ID === 0 ? null : row.TEAM_ID;
    return {
      personId: row.PERSON_ID,
      displayFirstLast: row.DISPLAY_FIRST_LAST,
      teamId,
      teamAbbreviation: teamId === null ? null : row.TEAM_ABBREVIATION || null,
    };
  });
});

const decodeTeamRoster = Effect.fnUntraced(function* (
  payload: unknown,
  endpoint: string,
): Effect.fn.Return<ReadonlyArray<NbaTeamRosterEntry>, NbaDataError> {
  const response = yield* decodeNbaSchema(
    StatsResponseSchema,
    payload,
    endpoint,
    "The NBA response was malformed.",
  );
  const resultSet = response.resultSets.find((candidate) => candidate.name === "CommonTeamRoster");
  if (!resultSet) {
    return yield* Effect.fail(
      dataError(endpoint, "The NBA response did not contain CommonTeamRoster."),
    );
  }

  const indexes = yield* decodeNbaSchema(
    TeamRosterHeaderIndexesSchema,
    headerPositions(resultSet.headers),
    endpoint,
    "CommonTeamRoster was missing required headers.",
  );
  const rows = yield* Effect.forEach(resultSet.rowSet, (row, index) =>
    decodeNbaSchema(
      TeamRosterRowSchema,
      {
        TeamID: row[indexes.TeamID],
        PLAYER_ID: row[indexes.PLAYER_ID],
        PLAYER: row[indexes.PLAYER],
      },
      endpoint,
      `CommonTeamRoster row ${index + 1} was malformed.`,
    ),
  );

  return rows.map((row) => ({
    teamId: row.TeamID,
    playerId: row.PLAYER_ID,
    player: row.PLAYER,
  }));
});

export class NbaService extends Context.Service<NbaService, NbaServiceShape>()("metis/NbaService") {
  static layer(options: NbaHttpClientOptions = {}) {
    return NbaService.layerFromHttpClient().pipe(Layer.provide(NbaHttpClient.layer(options)));
  }

  static layerFromHttpClient() {
    return Layer.effect(
      NbaService,
      Effect.gen(function* () {
        const http = yield* NbaHttpClient;
        const playerDirectories = yield* Cache.makeWith(
          (season: string) =>
            http
              .getJson("/stats/commonallplayers", {
                LeagueID: "00",
                Season: season,
                IsOnlyCurrentSeason: "1",
              })
              .pipe(
                Effect.flatMap((payload) =>
                  decodePlayerDirectory(payload, "/stats/commonallplayers"),
                ),
              ),
          lookupCachePolicy,
        );
        const teamRosters = yield* Cache.makeWith(
          ({ teamId, season }: { readonly teamId: number; readonly season: string }) =>
            http
              .getJson("/stats/commonteamroster", {
                TeamID: String(teamId),
                Season: season,
                LeagueID: "00",
              })
              .pipe(
                Effect.flatMap((payload) => decodeTeamRoster(payload, "/stats/commonteamroster")),
              ),
          lookupCachePolicy,
        );
        const playerGameLogs = yield* Cache.makeWith(
          ({ playerId, season }: { readonly playerId: number; readonly season: string }) =>
            http
              .getJson("/stats/playergamelog", {
                PlayerID: String(playerId),
                LeagueID: "00",
                Season: season,
                SeasonType: "Regular Season",
              })
              .pipe(
                Effect.flatMap((payload) =>
                  decodePlayerGameLogs(payload, playerId, "/stats/playergamelog"),
                ),
              ),
          lookupCachePolicy,
        );

        return NbaService.of({
          getPlayerDirectory: (season) => Cache.get(playerDirectories, season),
          searchPlayers: (season, query) =>
            Cache.get(playerDirectories, season).pipe(
              Effect.map((players) => {
                const normalizedQuery = query.trim().toLowerCase();
                return players.filter((player) =>
                  player.displayFirstLast.toLowerCase().includes(normalizedQuery),
                );
              }),
            ),
          getTeamRoster: (teamId, season) => Cache.get(teamRosters, { teamId, season }),
          getPlayerSeasonStats: (playerId, season, asOfDate) =>
            Cache.get(playerGameLogs, { playerId, season }).pipe(
              Effect.map((games) => calculatePlayerSeasonStats(playerId, season, asOfDate, games)),
            ),
        });
      }),
    );
  }
}
