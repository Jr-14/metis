import { Schema } from "effect";

export class ValidationError extends Schema.TaggedError<ValidationError>()("ValidationError", {
  message: Schema.String,
}) {}

export class ServiceError extends Schema.TaggedError<ServiceError>()("ServiceError", {
  message: Schema.String,
}) {}

export class MatchupNotFound extends Schema.TaggedError<MatchupNotFound>()("MatchupNotFound", {}) {}

export class MatchupConflict extends Schema.TaggedError<MatchupConflict>()("MatchupConflict", {
  message: Schema.String,
}) {}

export class LeagueSetupRequired extends Schema.TaggedError<LeagueSetupRequired>()(
  "LeagueSetupRequired",
  {},
) {}

export class NbaFetchError extends Schema.TaggedError<NbaFetchError>()("NbaFetchError", {
  endpoint: Schema.String,
  message: Schema.String,
}) {}

export class NbaDataError extends Schema.TaggedError<NbaDataError>()("NbaDataError", {
  endpoint: Schema.String,
  message: Schema.String,
}) {}

export class ScheduleUnavailableError extends Schema.TaggedError<ScheduleUnavailableError>()(
  "ScheduleUnavailableError",
  {
    message: Schema.String,
  },
) {}

export class ComparisonActualsError extends Schema.TaggedError<ComparisonActualsError>()(
  "ComparisonActualsError",
  { message: Schema.String },
) {}

export class ComparisonLateError extends Schema.TaggedError<ComparisonLateError>()(
  "ComparisonLateError",
  { message: Schema.String },
) {}

export class ComparisonDataGapError extends Schema.TaggedError<ComparisonDataGapError>()(
  "ComparisonDataGapError",
  {
    message: Schema.String,
    playerId: Schema.Number,
    side: Schema.Literals(["user", "opponent"]),
    gameDate: Schema.String,
    reason: Schema.Literals(["team", "history"]),
  },
) {}

export class ComparisonNotFound extends Schema.TaggedError<ComparisonNotFound>()(
  "ComparisonNotFound",
  {},
) {}

export class ComparisonRequestConflict extends Schema.TaggedError<ComparisonRequestConflict>()(
  "ComparisonRequestConflict",
  { message: Schema.String },
) {}

export type ApiErrorResponse = {
  readonly status: 400 | 404 | 409 | 500 | 502 | 503;
  readonly body: {
    readonly error: {
      readonly code:
        | "VALIDATION_ERROR"
        | "MATCHUP_NOT_FOUND"
        | "MATCHUP_CONFLICT"
        | "LEAGUE_SETUP_REQUIRED"
        | "NBA_UPSTREAM_ERROR"
        | "NBA_DATA_ERROR"
        | "SERVICE_ERROR"
        | "SCHEDULE_UNAVAILABLE"
        | "COMPARISON_ACTUALS_REQUIRED"
        | "COMPARISON_LATE"
        | "COMPARISON_DATA_GAP"
        | "COMPARISON_NOT_FOUND"
        | "COMPARISON_REQUEST_CONFLICT";
      readonly message: string;
    };
  };
};

export const toApiErrorResponse = (error: unknown): ApiErrorResponse => {
  if (error instanceof MatchupNotFound) {
    return {
      status: 404,
      body: { error: { code: "MATCHUP_NOT_FOUND", message: "Matchup not found." } },
    };
  }

  if (error instanceof MatchupConflict) {
    return { status: 409, body: { error: { code: "MATCHUP_CONFLICT", message: error.message } } };
  }

  if (error instanceof LeagueSetupRequired) {
    return {
      status: 409,
      body: {
        error: {
          code: "LEAGUE_SETUP_REQUIRED",
          message: "Save your Yahoo league setup before creating a matchup.",
        },
      },
    };
  }

  if (error instanceof ValidationError) {
    return {
      status: 400,
      body: {
        error: {
          code: "VALIDATION_ERROR",
          message: error.message,
        },
      },
    };
  }

  if (error instanceof NbaFetchError) {
    return {
      status: 502,
      body: {
        error: {
          code: "NBA_UPSTREAM_ERROR",
          message: error.message,
        },
      },
    };
  }

  if (error instanceof NbaDataError) {
    return {
      status: 502,
      body: {
        error: {
          code: "NBA_DATA_ERROR",
          message: error.message,
        },
      },
    };
  }

  if (error instanceof ScheduleUnavailableError) {
    return {
      status: 503,
      body: {
        error: {
          code: "SCHEDULE_UNAVAILABLE",
          message: error.message,
        },
      },
    };
  }

  if (error instanceof ComparisonActualsError) {
    return {
      status: 409,
      body: { error: { code: "COMPARISON_ACTUALS_REQUIRED", message: error.message } },
    };
  }

  if (error instanceof ComparisonLateError) {
    return {
      status: 409,
      body: { error: { code: "COMPARISON_LATE", message: error.message } },
    };
  }

  if (error instanceof ComparisonDataGapError) {
    return {
      status: 409,
      body: { error: { code: "COMPARISON_DATA_GAP", message: error.message } },
    };
  }

  if (error instanceof ComparisonNotFound) {
    return {
      status: 404,
      body: { error: { code: "COMPARISON_NOT_FOUND", message: "Comparison not found." } },
    };
  }

  if (error instanceof ComparisonRequestConflict) {
    return {
      status: 409,
      body: { error: { code: "COMPARISON_REQUEST_CONFLICT", message: error.message } },
    };
  }

  return {
    status: 500,
    body: {
      error: {
        code: "SERVICE_ERROR",
        message:
          error instanceof ServiceError ? error.message : "An unexpected service error occurred.",
      },
    },
  };
};
