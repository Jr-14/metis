import { LeagueSetupResponseSchema } from "@metis/contracts";
import { Effect, Result, Schema } from "effect";
import { Query } from "effect/ui";

const ErrorResponseSchema = Schema.Struct({
  error: Schema.Struct({
    code: Schema.String,
    message: Schema.String,
  }),
});

type RequestFailure = { readonly status: number | null; readonly message: string };

export const requestJson = Effect.fnUntraced(
  function* <S extends Schema.Constraint & { readonly DecodingServices: never }>(
    url: string,
    schema: S,
    init?: RequestInit,
  ): Effect.fn.Return<S["Type"], RequestFailure> {
    const { response, body } = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(url, { ...init, signal });
        const body: unknown = await response.json();
        return { response, body };
      },
      catch: () => ({ status: null, message: "The server response could not be read." }),
    });
    if (!response.ok) {
      const error = Schema.decodeUnknownResult(ErrorResponseSchema)(body);
      return yield* Effect.fail(
        Result.isSuccess(error)
          ? { status: response.status, message: error.success.error.message }
          : { status: null, message: `The request failed with status ${response.status}.` },
      );
    }
    return yield* Schema.decodeUnknownEffect(schema)(body).pipe(
      Effect.mapError(() => ({ status: null, message: "The server response was invalid." })),
    );
  },
  (request) =>
    request.pipe(
      Effect.timeoutOrElse({
        duration: "20 seconds",
        orElse: () => Effect.fail({ status: null, message: "The request timed out." }),
      }),
    ),
);

export const readLeagueSetup = () =>
  requestJson("/api/league-setup", LeagueSetupResponseSchema, { cache: "no-store" });

export class GetLeagueSetup extends Query.Service<GetLeagueSetup>()("league/GetLeagueSetup", {
  args: {},
  success: LeagueSetupResponseSchema,
  error: Schema.String,
  staleTime: "1 minute",
}) {
  static readonly layer = this.toLayer(() =>
    readLeagueSetup().pipe(Effect.mapError(({ message }) => message)),
  );
}
