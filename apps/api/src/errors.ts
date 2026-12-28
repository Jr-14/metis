import { Schema } from "effect";

export class ValidationError extends Schema.TaggedError<ValidationError>()("ValidationError", {
  message: Schema.String,
}) {}

export class ServiceError extends Schema.TaggedError<ServiceError>()("ServiceError", {
  message: Schema.String,
}) {}

export type ApiErrorResponse = {
  readonly status: 400 | 500;
  readonly body: {
    readonly error: {
      readonly code: "VALIDATION_ERROR" | "SERVICE_ERROR";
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
