import {
  MatchupDraftSchema,
  MatchupIdSchema,
  MatchupListSchema,
  MatchupSchema,
  type UpdateMatchup,
} from "@metis/contracts";
import { Effect, Schema } from "effect";
import { Command, Query } from "effect/ui";
import { requestJson } from "../api";

export class ListMatchups extends Query.Service<ListMatchups>()("matchups/List", {
  args: { offset: Schema.Number },
  success: MatchupListSchema,
  error: Schema.String,
  staleTime: 0,
}) {
  static readonly layer = this.toLayer(({ offset }) =>
    requestJson(`/api/matchups?offset=${offset}`, MatchupListSchema, { cache: "no-store" }).pipe(
      Effect.mapError(({ message }) => message),
    ),
  );
}

const readMatchup = (id: string) =>
  requestJson(`/api/matchups/${id}`, MatchupSchema, { cache: "no-store" });

export class GetMatchup extends Query.Service<GetMatchup>()("matchups/Get", {
  args: { id: MatchupIdSchema },
  success: MatchupSchema,
  error: Schema.String,
  staleTime: 0,
}) {
  static readonly layer = this.toLayer(({ id }) =>
    readMatchup(id).pipe(Effect.mapError(({ message }) => message)),
  );
}

const matchesDraft = Schema.toEquivalence(MatchupDraftSchema);

export const SaveFailure = Schema.Struct({ message: Schema.String, openLatest: Schema.Boolean });

export class SaveMatchup extends Command.Service<SaveMatchup>()("matchups/Save", {
  args: { id: MatchupIdSchema, revision: Schema.Number, draft: MatchupDraftSchema },
  success: MatchupSchema,
  error: SaveFailure,
}) {
  static readonly layer = this.toLayer(({ id, revision, draft }) => {
    const creating = revision === 0;
    const edits: UpdateMatchup = {
      expectedRevision: revision,
      opponentRoster: draft.opponentRoster,
      actuals: draft.actuals,
    };
    return requestJson(creating ? "/api/matchups" : `/api/matchups/${id}`, MatchupSchema, {
      method: creating ? "POST" : "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(creating ? { id, ...draft } : edits),
    }).pipe(
      Effect.catch(({ status, message }) => {
        if (status !== null && status < 500 && !(creating && status === 409)) {
          return Effect.fail({ message, openLatest: status === 409 });
        }
        return Effect.gen(function* () {
          const latest = yield* readMatchup(id).pipe(
            Effect.mapError(() => ({
              message:
                status === 409
                  ? message
                  : "We couldn't confirm whether your matchup was saved. Try saving again.",
              openLatest: false,
            })),
          );
          if (latest.id === id && latest.revision === revision + 1 && matchesDraft(latest, draft)) {
            return latest;
          }
          return yield* Effect.fail({
            message: "The saved matchup differs from your submission. Your edits are still here.",
            openLatest: true,
          });
        });
      }),
      Effect.tap(() =>
        Effect.sync(() => {
          if (creating) window.history.replaceState(null, "", `/matchups/${id}`);
        }),
      ),
    );
  });
}
