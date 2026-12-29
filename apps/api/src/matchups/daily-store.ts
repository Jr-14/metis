import {
  type AvailabilityOverride,
  type DailyLineup,
  DailyLineupSchema,
  type LineupChoice,
  lineupSides,
  type MatchupDay,
  type UpdateDay,
} from "@metis/contracts";
import { and, asc, eq, inArray } from "drizzle-orm";
import { Schema } from "effect";
import { matchupAvailability as overrides, matchupLineupSlots as slots } from "../db/schema";
import { ValidationError } from "../errors";
import { slateDateProblem } from "./daily-rules";
import { opponentStarterConflicts } from "./starter-conflicts";
import { advanceRevision, type Database, readMatchupInputs } from "./store";

export const readDay = (db: Database, { id, date }: MatchupDay): DailyLineup => {
  const inputs = readMatchupInputs(db, id);
  const problem = slateDateProblem(inputs, date);
  if (problem) throw new ValidationError({ message: problem });
  const rows = db
    .select()
    .from(slots)
    .where(and(eq(slots.matchupId, id), inArray(slots.side, lineupSides), eq(slots.date, date)))
    .orderBy(asc(slots.slotId))
    .all();
  const matchup = {
    ...inputs,
    starterConflicts: opponentStarterConflicts(
      inputs,
      rows.filter((row) => row.side === "opponent"),
    ),
  };
  const choices = lineupSides.flatMap((side) => {
    const players = new Map(
      rows.filter((row) => row.side === side).map((row) => [row.slotId, row.nbaPlayerId]),
    );
    return matchup.template.scoringSlots.map(({ id: slotId }): LineupChoice => {
      const nbaPlayerId = players.get(slotId);
      if (nbaPlayerId === undefined) return { side, slotId, state: "unset" };
      if (nbaPlayerId === null) return { side, slotId, state: "empty" };
      return { side, slotId, state: "assigned", nbaPlayerId };
    });
  });
  const availability = db
    .select()
    .from(overrides)
    .where(and(eq(overrides.matchupId, id), eq(overrides.date, date)))
    .orderBy(asc(overrides.nbaPlayerId))
    .all();
  return Schema.decodeUnknownSync(DailyLineupSchema)({
    matchup,
    date,
    slots: choices,
    availability,
  });
};

export const writeDay = (
  db: Database,
  day: MatchupDay,
  edits: UpdateDay,
  confirmed: readonly AvailabilityOverride[],
) => {
  const { id: matchupId, date } = day;
  advanceRevision(db, matchupId, edits.expectedRevision);
  // Release all edited slots first, including both ends of a swap.
  for (const side of lineupSides) {
    const ids = edits.slots.filter((slot) => slot.side === side).map((slot) => slot.slotId);
    if (!ids.length) continue;
    db.delete(slots)
      .where(
        and(
          eq(slots.matchupId, matchupId),
          eq(slots.side, side),
          eq(slots.date, date),
          inArray(slots.slotId, ids),
        ),
      )
      .run();
  }
  const rows = edits.slots.flatMap((choice) =>
    choice.state === "unset"
      ? []
      : [
          {
            matchupId,
            date,
            side: choice.side,
            slotId: choice.slotId,
            nbaPlayerId: choice.state === "assigned" ? choice.nbaPlayerId : null,
          },
        ],
  );
  if (rows.length) db.insert(slots).values(rows).run();
  if (edits.availability.length) {
    db.delete(overrides)
      .where(
        and(
          eq(overrides.matchupId, matchupId),
          eq(overrides.date, date),
          inArray(
            overrides.nbaPlayerId,
            edits.availability.map((edit) => edit.nbaPlayerId),
          ),
        ),
      )
      .run();
    if (confirmed.length) {
      db.insert(overrides)
        .values(confirmed.map((entry) => ({ matchupId, date, ...entry })))
        .run();
    }
  }
  return readDay(db, day);
};
