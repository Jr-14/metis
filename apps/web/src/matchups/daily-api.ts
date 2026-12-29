import {
  type DailyLineup,
  DailyLineupSchema,
  type DayInputs,
  DayInputsSchema,
  LineupChoiceSchema,
  type MatchupDay,
  MatchupDaySchema,
  TeammatesSchema,
  type UpdateDay,
} from "@metis/contracts";
import { Effect, Schema } from "effect";
import { Command, Query } from "effect/ui";
import { requestJson } from "../api";
import { SaveFailure } from "./api";

export const dayPath = (id: string, date: string) => `/matchups/${id}/days/${date}`;

const readDay = ({ id, date }: MatchupDay) =>
  requestJson(`/api${dayPath(id, date)}`, DailyLineupSchema, { cache: "no-store" });

export class GetDay extends Query.Service<GetDay>()("matchups/GetDay", {
  args: MatchupDaySchema.fields,
  success: DailyLineupSchema,
  error: Schema.String,
  staleTime: 0,
}) {
  static readonly layer = this.toLayer((day) =>
    readDay(day).pipe(Effect.mapError(({ message }) => message)),
  );
}

export class GetTeammates extends Query.Service<GetTeammates>()("matchups/GetTeammates", {
  args: { ...MatchupDaySchema.fields, playerId: Schema.Number },
  success: TeammatesSchema,
  error: Schema.String,
  staleTime: "1 minute",
}) {
  static readonly layer = this.toLayer(({ id, date, playerId }) =>
    requestJson(`/api${dayPath(id, date)}/teammates/${playerId}`, TeammatesSchema).pipe(
      Effect.mapError(({ message }) => message),
    ),
  );
}

const sameChoice = Schema.toEquivalence(LineupChoiceSchema);

// The editor retains the server's slot order. Overrides are keyed by player, even
// when the same player appears in more than one picker.
export const changesForDay = (saved: DailyLineup, draft: DayInputs): UpdateDay => {
  const previous = new Map(saved.availability.map((row) => [row.nbaPlayerId, row]));
  const availability = [];
  for (const { nbaPlayerId, status, teamId } of draft.availability) {
    const old = previous.get(nbaPlayerId);
    previous.delete(nbaPlayerId);
    if (old?.status !== status || old.teamId !== teamId) {
      availability.push({ nbaPlayerId, status, ...(teamId === null ? {} : { teamId }) });
    }
  }
  for (const nbaPlayerId of previous.keys()) availability.push({ nbaPlayerId, status: null });
  return {
    expectedRevision: saved.matchup.revision,
    slots: draft.slots.filter((slot, index) => {
      const old = saved.slots[index];
      return !old || !sameChoice(old, slot);
    }),
    availability,
  };
};

export const hasChanges = (saved: DailyLineup, draft: DayInputs) => {
  const changes = changesForDay(saved, draft);
  return changes.slots.length + changes.availability.length > 0;
};

export class SaveDay extends Command.Service<SaveDay>()("matchups/SaveDay", {
  args: { saved: DailyLineupSchema, draft: DayInputsSchema },
  success: DailyLineupSchema,
  error: SaveFailure,
}) {
  static readonly layer = this.toLayer(({ saved, draft }) => {
    const {
      matchup: { id, revision },
      date,
    } = saved;
    return requestJson(`/api${dayPath(id, date)}`, DailyLineupSchema, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(changesForDay(saved, draft)),
    }).pipe(
      Effect.catch(({ status, message }) => {
        if (status !== null && (status < 500 || status === 502)) {
          return Effect.fail({ message, openLatest: status === 409 });
        }
        return Effect.gen(function* () {
          const uncertain = {
            message: "We couldn't confirm whether this day was saved. Your edits are still here.",
            openLatest: true,
          };
          const latest = yield* readDay({ id, date }).pipe(Effect.mapError(() => uncertain));
          if (
            latest.matchup.id === id &&
            latest.date === date &&
            latest.matchup.revision === revision + 1 &&
            !hasChanges(latest, draft)
          ) {
            return latest;
          }
          return yield* Effect.fail(uncertain);
        });
      }),
    );
  });
}
