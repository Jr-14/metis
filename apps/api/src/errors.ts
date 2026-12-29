import { Schema } from "effect";

export class ValidationError extends Schema.TaggedError<ValidationError>()("ValidationError", {
  message: Schema.String,
}) {}

export class ServiceError extends Schema.TaggedError<ServiceError>()("ServiceError", {
  message: Schema.String,
}) {}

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

export type ApiErrorResponse = {
  readonly status: 400 | 500 | 502 | 503;
  readonly body: {
    readonly error: {
      readonly code:
        | "VALIDATION_ERROR"
        | "NBA_UPSTREAM_ERROR"
        | "NBA_DATA_ERROR"
        | "SERVICE_ERROR"
        | "SCHEDULE_UNAVAILABLE";
      readonly message: string;
    };
  };
};

export const toApiErrorResponse = (error: unknown): ApiErrorResponse => {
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
