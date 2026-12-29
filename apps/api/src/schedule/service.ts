import { Context, Effect, Layer, Schema } from "effect";
import { ScheduleUnavailableError, ValidationError } from "../errors";
import { NbaHttpClient, type NbaHttpClientOptions } from "../nba/http-client";
import { readScheduleRange, type ScheduleRangeRead } from "./domain";
import { normalizeNbaSchedule } from "./nba-adapter";
import { fetchNbaSchedule } from "./nba-client";
import { NbaSchedulePayloadSchema, ScheduleRangeSchema } from "./schema";

const rangeErrorMessage =
  "Provide a valid NBA season and an inclusive date range of at most 366 days.";
const scheduleErrorMessage = "The NBA schedule response could not establish reliable coverage.";

export type ScheduleServiceDependencies = {
  readonly fetchSchedule?: (season: string) => Effect.Effect<unknown, ScheduleUnavailableError>;
  readonly now?: () => Date;
};

export class ScheduleService extends Context.Service<
  ScheduleService,
  {
    readonly read: (
      input: unknown,
    ) => Effect.Effect<ScheduleRangeRead, ValidationError | ScheduleUnavailableError>;
  }
>()("metis/ScheduleService") {
  static layer(dependencies: ScheduleServiceDependencies & NbaHttpClientOptions = {}) {
    return ScheduleService.layerFromHttpClient(dependencies).pipe(
      Layer.provide(NbaHttpClient.layer(dependencies)),
    );
  }

  static layerFromHttpClient(dependencies: ScheduleServiceDependencies = {}) {
    const now = dependencies.now ?? (() => new Date());

    return Layer.effect(
      ScheduleService,
      Effect.gen(function* () {
        const http = yield* NbaHttpClient;
        const fetchSchedule =
          dependencies.fetchSchedule ??
          ((season: string) =>
            fetchNbaSchedule(http, season).pipe(
              Effect.mapError(
                () =>
                  new ScheduleUnavailableError({
                    message: "The NBA schedule is currently unavailable.",
                  }),
              ),
            ));

        return ScheduleService.of({
          read: (input) =>
            Effect.gen(function* () {
              const range = yield* Schema.decodeUnknownEffect(ScheduleRangeSchema)(input).pipe(
                Effect.mapError(() => new ValidationError({ message: rangeErrorMessage })),
              );

              const payload = yield* fetchSchedule(range.season);
              const decodedPayload = yield* Schema.decodeUnknownEffect(NbaSchedulePayloadSchema)(
                payload,
              ).pipe(
                Effect.mapError(
                  () => new ScheduleUnavailableError({ message: scheduleErrorMessage }),
                ),
              );
              const normalized = normalizeNbaSchedule(decodedPayload, range.season);
              if (!normalized.ok) {
                return yield* Effect.fail(
                  new ScheduleUnavailableError({
                    message: scheduleErrorMessage,
                  }),
                );
              }

              const currentTime = now();
              if (!Number.isFinite(currentTime.getTime())) {
                return yield* Effect.fail(
                  new ScheduleUnavailableError({
                    message: "The schedule cutoff could not be established.",
                  }),
                );
              }

              return readScheduleRange(normalized.schedule, range, currentTime);
            }),
        });
      }),
    );
  }
}
