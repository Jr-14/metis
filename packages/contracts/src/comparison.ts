import { Effect, Schema } from "effect";
import { AvailabilityStatusSchema } from "./daily-lineup";
import { LeagueRosterPlayerSchema, LeagueTemplateSchema, ScoringSlotSchema } from "./league-setup";
import { ActualsSchema, CalendarDate, MatchupIdSchema } from "./matchup";

const PositiveInteger = Schema.Number.check(
  Schema.isInt({ message: "Expected a whole number." }),
  Schema.isGreaterThan(0, { message: "Expected a positive number." }),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER, { message: "Expected a safe integer." }),
);
const NonNegativeInteger = Schema.Number.check(
  Schema.isInt({ message: "Expected a whole number." }),
  Schema.isGreaterThanOrEqualTo(0, { message: "Expected a non-negative number." }),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER, { message: "Expected a safe integer." }),
);
const UnsignedSeed = Schema.Number.check(
  Schema.isInt({ message: "The seed must be an unsigned 32-bit integer." }),
  Schema.isBetween(
    { minimum: 0, maximum: 0xffff_ffff },
    { message: "The seed must be an unsigned 32-bit integer." },
  ),
);
const TrialCount = Schema.Number.check(
  Schema.isInt({ message: "The trial count must be a whole number." }),
  Schema.isBetween(
    { minimum: 1, maximum: 20_000 },
    { message: "The trial count must be between 1 and 20000." },
  ),
);

export const defaultComparisonSeed = 0;
export const defaultComparisonTrialCount = 2_000;

export const ComparisonRunRequestSchema = Schema.Struct({
  requestKey: MatchupIdSchema,
  expectedRevision: PositiveInteger,
  date: CalendarDate,
  slotId: PositiveInteger,
  candidateIds: Schema.Array(PositiveInteger).pipe(
    Schema.check(
      Schema.isMinLength(2, {
        message: "A comparison requires two or three distinct candidates.",
      }),
      Schema.isMaxLength(3, {
        message: "A comparison requires two or three distinct candidates.",
      }),
      Schema.isUnique({ message: "A comparison requires distinct candidates." }),
    ),
  ),
  seed: UnsignedSeed.pipe(Schema.withDecodingDefaultKey(Effect.succeed(defaultComparisonSeed))),
  trialCount: TrialCount.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(defaultComparisonTrialCount)),
  ),
});
export type ComparisonRunRequest = typeof ComparisonRunRequestSchema.Type;

const scheduleGameStatus = Schema.Literals([
  "scheduled",
  "in-progress",
  "final",
  "postponed",
  "cancelled",
]);

export const ComparisonScheduleGameSchema = Schema.Struct({
  gameDate: CalendarDate,
  gameId: Schema.String,
  gameDateTimeUTC: Schema.NullOr(Schema.String),
  homeTeamId: PositiveInteger,
  awayTeamId: PositiveInteger,
  gameStatus: Schema.NullOr(Schema.Int),
  gameStatusText: Schema.String,
  status: scheduleGameStatus,
});

const scheduleCutoff = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("unknown-coverage") }),
  Schema.Struct({ kind: Schema.Literal("no-scheduled-games") }),
  Schema.Struct({
    kind: Schema.Literal("scheduled"),
    firstTipoffUTC: Schema.String,
    locked: Schema.Boolean,
  }),
]);

export const ComparisonScheduleSlateSchema = Schema.Struct({
  gameDate: CalendarDate,
  coverage: Schema.Literals(["verified", "unknown"]),
  games: Schema.Array(ComparisonScheduleGameSchema),
  fantasyGames: Schema.Array(ComparisonScheduleGameSchema),
  cutoff: scheduleCutoff,
});

export const ScheduleRangeReadSchema = Schema.Struct({
  season: Schema.String,
  range: Schema.Struct({ startDate: CalendarDate, endDate: CalendarDate }),
  coverage: Schema.NullOr(Schema.Struct({ startDate: CalendarDate, endDate: CalendarDate })),
  slates: Schema.Array(ComparisonScheduleSlateSchema),
  teamGamesById: Schema.Record(Schema.String, Schema.Array(ComparisonScheduleGameSchema)),
});

const playerStatVector = Schema.Struct({
  fgm: Schema.Number,
  fga: Schema.Number,
  ftm: Schema.Number,
  fta: Schema.Number,
  threePointersMade: Schema.Number,
  points: Schema.Number,
  rebounds: Schema.Number,
  assists: Schema.Number,
  steals: Schema.Number,
  blocks: Schema.Number,
  turnovers: Schema.Number,
});

const playerGame = Schema.Struct({
  playerId: PositiveInteger,
  gameId: Schema.String,
  gameDate: CalendarDate,
  minutes: Schema.Union([Schema.String, Schema.Number, Schema.Null]),
  fgm: NonNegativeInteger,
  fga: NonNegativeInteger,
  ftm: NonNegativeInteger,
  fta: NonNegativeInteger,
  threePointersMade: NonNegativeInteger,
  points: NonNegativeInteger,
  rebounds: NonNegativeInteger,
  assists: NonNegativeInteger,
  steals: NonNegativeInteger,
  blocks: NonNegativeInteger,
  turnovers: NonNegativeInteger,
});

const history = Schema.Struct({
  kind: Schema.Literal("available"),
  playerId: PositiveInteger,
  season: Schema.String,
  asOfDate: CalendarDate,
  gamesPlayed: PositiveInteger,
  games: Schema.Array(playerGame),
  perGameAverages: playerStatVector,
});

const start = Schema.Struct({
  slotId: PositiveInteger,
  playerId: PositiveInteger,
  gameDate: CalendarDate,
  gameIds: Schema.Array(Schema.String),
  source: Schema.Literals(["manual", "projected"]),
});
const candidateStart = Schema.Struct({
  slotId: PositiveInteger,
  playerId: PositiveInteger,
  gameDate: CalendarDate,
  gameIds: Schema.Array(Schema.String),
  source: Schema.Literal("candidate"),
});
const playerDateAvailability = Schema.Struct({
  playerId: PositiveInteger,
  gameDate: CalendarDate,
  status: AvailabilityStatusSchema,
});
const scenario = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("all-questionable-play") }),
  Schema.Struct({
    kind: Schema.Literal("sit"),
    playerId: PositiveInteger,
    gameDate: CalendarDate,
  }),
]);

const projectionStat = Schema.Struct({
  definedTrials: Schema.Number,
  mean: Schema.NullOr(Schema.Number),
  sampleStandardDeviation: Schema.NullOr(Schema.Number),
});
const projection = Schema.Struct({
  fgm: projectionStat,
  fga: projectionStat,
  ftm: projectionStat,
  fta: projectionStat,
  threePointersMade: projectionStat,
  points: projectionStat,
  rebounds: projectionStat,
  assists: projectionStat,
  steals: projectionStat,
  blocks: projectionStat,
  turnovers: projectionStat,
  fieldGoalPercentage: projectionStat,
  freeThrowPercentage: projectionStat,
});
const categoryProbabilities = Schema.Struct({
  win: Schema.Number,
  tie: Schema.Number,
  loss: Schema.Number,
});
const categoryOutcomes = Schema.Struct({
  "FG%": categoryProbabilities,
  "FT%": categoryProbabilities,
  "3PM": categoryProbabilities,
  PTS: categoryProbabilities,
  REB: categoryProbabilities,
  AST: categoryProbabilities,
  STL: categoryProbabilities,
  BLK: categoryProbabilities,
  TO: categoryProbabilities,
});
const ranking = Schema.Struct({
  playerId: PositiveInteger,
  expectedCategoryWins: Schema.Number,
  matchupWinProbability: Schema.Number,
  atLeastFiveWinsProbability: Schema.Number,
  categoryProbabilities: categoryOutcomes,
  projection,
});
const pair = Schema.Struct({
  leftPlayerId: PositiveInteger,
  rightPlayerId: PositiveInteger,
  trialCount: PositiveInteger,
  meanDifference: Schema.Number,
  categoryContributions: Schema.Struct({
    "FG%": Schema.Number,
    "FT%": Schema.Number,
    "3PM": Schema.Number,
    PTS: Schema.Number,
    REB: Schema.Number,
    AST: Schema.Number,
    STL: Schema.Number,
    BLK: Schema.Number,
    TO: Schema.Number,
  }),
  sampleStandardDeviation: Schema.NullOr(Schema.Number),
  standardError: Schema.NullOr(Schema.Number),
});
const evaluatedScenario = Schema.Struct({
  ranking: Schema.Array(ranking),
  leaders: Schema.Array(PositiveInteger),
  pairs: Schema.Array(pair),
  opponentProjection: projection,
});
const referenceResult = Schema.Struct({
  kind: Schema.Literal("all-questionable-play"),
  ...evaluatedScenario.fields,
});
const sitResult = Schema.Struct({
  sit: Schema.Struct({ playerId: PositiveInteger, gameDate: CalendarDate }),
  changesLeaders: Schema.Boolean,
  ...evaluatedScenario.fields,
});

export const ComparisonResultSchema = Schema.Struct({
  modelVersion: Schema.String,
  seed: UnsignedSeed,
  scoringVersion: Schema.String,
  trialCount: PositiveInteger,
  reference: referenceResult,
  sitScenarios: Schema.Array(sitResult),
});
export type ComparisonResult = typeof ComparisonResultSchema.Type;

export const ComparisonSnapshotSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  decision: Schema.Struct({
    matchupId: MatchupIdSchema,
    matchupRevision: PositiveInteger,
    decisionDate: CalendarDate,
    frozenAt: Schema.String,
    firstTipoffUTC: Schema.String,
  }),
  rules: Schema.Struct({
    season: Schema.String,
    actualsAsOfDate: CalendarDate,
    cutoffVersion: Schema.String,
    lineupVersion: Schema.String,
    modelVersion: Schema.String,
    scoringVersion: Schema.String,
    seed: UnsignedSeed,
    trialCount: PositiveInteger,
  }),
  matchup: Schema.Struct({
    startDate: CalendarDate,
    endDate: CalendarDate,
    template: LeagueTemplateSchema,
    opponentRoster: Schema.Array(LeagueRosterPlayerSchema),
    actuals: ActualsSchema,
  }),
  teamAssignments: Schema.Array(
    Schema.Struct({
      nbaPlayerId: PositiveInteger,
      teamId: Schema.NullOr(PositiveInteger),
      teamAbbreviation: Schema.NullOr(Schema.String),
    }),
  ),
  schedule: ScheduleRangeReadSchema,
  candidate: Schema.Struct({
    slot: ScoringSlotSchema,
    players: Schema.Array(LeagueRosterPlayerSchema),
  }),
  lineups: Schema.Struct({
    fixed: Schema.Struct({
      user: Schema.Array(start),
      opponent: Schema.Array(start),
    }),
    candidates: Schema.Array(candidateStart),
  }),
  availability: Schema.Array(playerDateAvailability),
  scenarios: Schema.Array(scenario),
  histories: Schema.Array(history),
});
export type ComparisonSnapshot = typeof ComparisonSnapshotSchema.Type;

export const ComparisonRecordSchema = Schema.Struct({
  id: MatchupIdSchema,
  matchupId: MatchupIdSchema,
  matchupRevision: PositiveInteger,
  decisionDate: CalendarDate,
  slotId: PositiveInteger,
  candidateIds: Schema.Array(PositiveInteger),
  createdAt: Schema.String,
  snapshot: ComparisonSnapshotSchema,
  result: ComparisonResultSchema,
});
export type ComparisonRecord = typeof ComparisonRecordSchema.Type;

export const ComparisonSummarySchema = Schema.Struct({
  id: MatchupIdSchema,
  matchupId: MatchupIdSchema,
  decisionDate: CalendarDate,
  slot: ScoringSlotSchema,
  candidates: Schema.Array(
    Schema.Struct({ nbaPlayerId: PositiveInteger, displayName: Schema.String }),
  ),
  ranking: Schema.Array(ranking),
  createdAt: Schema.String,
});
export type ComparisonSummary = typeof ComparisonSummarySchema.Type;

export const ComparisonListSchema = Schema.Struct({
  comparisons: Schema.Array(ComparisonSummarySchema),
  hasMore: Schema.Boolean,
});
export type ComparisonList = typeof ComparisonListSchema.Type;

export const ComparisonNoStartDecisionSchema = Schema.Struct({
  kind: Schema.Literal("no-start-decision"),
  date: CalendarDate,
  message: Schema.String,
});

export const ComparisonRunResponseSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("saved"),
    comparison: ComparisonRecordSchema,
    created: Schema.Boolean,
  }),
  ComparisonNoStartDecisionSchema,
]);
export type ComparisonRunResponse = typeof ComparisonRunResponseSchema.Type;

export const comparisonPageSize = 20;
