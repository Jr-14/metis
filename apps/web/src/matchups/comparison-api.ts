import {
  ComparisonListSchema,
  ComparisonRecordSchema,
  ComparisonRunRequestSchema,
  ComparisonRunResponseSchema,
  MatchupIdSchema,
  ScheduleRangeReadSchema,
} from "@metis/contracts";
import { Effect, Schema } from "effect";
import { Command, Query } from "effect/ui";
import { requestJson } from "../api";

export class GetComparisonHistory extends Query.Service<GetComparisonHistory>()(
  "matchups/GetComparisonHistory",
  {
    args: { id: MatchupIdSchema, offset: Schema.Number },
    success: ComparisonListSchema,
    error: Schema.String,
    staleTime: 0,
  },
) {
  static readonly layer = this.toLayer(({ id, offset }) =>
    requestJson(`/api/matchups/${id}/comparisons?offset=${offset}`, ComparisonListSchema, {
      cache: "no-store",
    }).pipe(Effect.mapError(({ message }) => message)),
  );
}

export class GetComparison extends Query.Service<GetComparison>()("matchups/GetComparison", {
  args: { id: MatchupIdSchema, comparisonId: MatchupIdSchema },
  success: ComparisonRecordSchema,
  error: Schema.String,
  staleTime: 0,
}) {
  static readonly layer = this.toLayer(({ id, comparisonId }) =>
    requestJson(`/api/matchups/${id}/comparisons/${comparisonId}`, ComparisonRecordSchema, {
      cache: "no-store",
    }).pipe(Effect.mapError(({ message }) => message)),
  );
}

export class GetSchedule extends Query.Service<GetSchedule>()("matchups/GetSchedule", {
  args: { season: Schema.String, startDate: Schema.String, endDate: Schema.String },
  success: ScheduleRangeReadSchema,
  error: Schema.String,
  staleTime: 0,
}) {
  static readonly layer = this.toLayer(({ season, startDate, endDate }) => {
    const query = new URLSearchParams({ season, startDate, endDate });
    return requestJson(`/api/schedule?${query}`, ScheduleRangeReadSchema, {
      cache: "no-store",
    }).pipe(Effect.mapError(({ message }) => message));
  });
}

export const ComparisonRunFailureSchema = Schema.Struct({
  message: Schema.String,
  outcomeUnknown: Schema.Boolean,
});

export class RunComparison extends Command.Service<RunComparison>()("matchups/RunComparison", {
  args: { id: MatchupIdSchema, request: ComparisonRunRequestSchema },
  success: ComparisonRunResponseSchema,
  error: ComparisonRunFailureSchema,
}) {
  static readonly layer = this.toLayer(({ id, request }) => {
    const send = () =>
      requestJson(`/api/matchups/${id}/comparisons`, ComparisonRunResponseSchema, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      });

    return send().pipe(
      Effect.catch(({ status, message }) => {
        if (status !== null && status < 500) {
          return Effect.fail({ message, outcomeUnknown: false });
        }

        // A repeated request key and identical body are idempotent at the API.
        // Use that guarantee to reconcile a response lost after the atomic write.
        return send().pipe(
          Effect.mapError((retry) =>
            retry.status !== null && retry.status < 500
              ? { message: retry.message, outcomeUnknown: false }
              : {
                  message:
                    "We couldn't confirm whether the comparison was saved. Retrying will reuse the same inputs.",
                  outcomeUnknown: true,
                },
          ),
        );
      }),
    );
  });
}
