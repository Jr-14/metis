import { Context, Effect, Layer, Semaphore } from "effect";
import { NbaDataError, NbaFetchError } from "../errors";

export const defaultNbaApiBaseUrl = "https://nba-swagger-proxy.jr-jemerson14.workers.dev/api";

export type NbaHttpClientOptions = {
  readonly baseUrl?: string;
  readonly fetch?: typeof fetch;
  readonly maxConcurrency?: number;
};

export type NbaHttpClientShape = {
  readonly getJson: (
    endpoint: string,
    parameters: Readonly<Record<string, string>>,
  ) => Effect.Effect<unknown, NbaFetchError | NbaDataError>;
};

export class NbaHttpClient extends Context.Service<NbaHttpClient, NbaHttpClientShape>()(
  "metis/NbaHttpClient",
) {
  static layer(options: NbaHttpClientOptions = {}) {
    const baseUrl = options.baseUrl ?? process.env.NBA_API_BASE_URL ?? defaultNbaApiBaseUrl;
    const fetchImplementation = options.fetch ?? globalThis.fetch;
    const maxConcurrency = Math.max(1, Math.floor(options.maxConcurrency ?? 4));
    const semaphore = Semaphore.makeUnsafe(maxConcurrency);

    const getJson: NbaHttpClientShape["getJson"] = (endpoint, parameters) =>
      semaphore.withPermit(
        Effect.gen(function* () {
          const url = new URL(`${baseUrl.replace(/\/+$/, "")}/${endpoint.replace(/^\/+/, "")}`);
          for (const [key, value] of Object.entries(parameters)) {
            url.searchParams.set(key, value);
          }

          const response = yield* Effect.tryPromise({
            try: () =>
              fetchImplementation(url, {
                method: "GET",
                headers: { accept: "application/json" },
              }),
            catch: () =>
              new NbaFetchError({
                endpoint,
                message: "The NBA data source could not be reached.",
              }),
          });

          if (!response.ok) {
            return yield* Effect.fail(
              new NbaFetchError({
                endpoint,
                message: `The NBA data source returned HTTP ${response.status}.`,
              }),
            );
          }

          return yield* Effect.tryPromise({
            try: () => response.json() as Promise<unknown>,
            catch: () =>
              new NbaDataError({
                endpoint,
                message: "The NBA data source returned invalid JSON.",
              }),
          });
        }),
      );

    return Layer.succeed(NbaHttpClient, NbaHttpClient.of({ getJson }));
  }
}
