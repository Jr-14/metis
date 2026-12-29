import { isEligibleForSlot, type Matchup } from "@metis/contracts";

type OpponentSlot = {
  readonly date: string;
  readonly slotId: number;
  readonly nbaPlayerId: number | null;
};

/** Recheck saved assignments against the current roster, without rewriting lineup history. */
export const opponentStarterConflicts = (
  { template, opponentRoster }: Pick<Matchup, "template" | "opponentRoster">,
  assignments: readonly OpponentSlot[],
): Matchup["starterConflicts"] => {
  const slots = new Map(template.scoringSlots.map((slot) => [slot.id, slot.type]));
  const players = new Map(opponentRoster.map((player) => [player.nbaPlayerId, player]));
  const conflicts = [];
  for (const { date, slotId, nbaPlayerId } of assignments) {
    if (nbaPlayerId === null) continue;
    const player = players.get(nbaPlayerId);
    const slot = slots.get(slotId);
    if (!player) {
      conflicts.push({ date, slotId, nbaPlayerId, reason: "removed" as const });
    } else if (!slot || !isEligibleForSlot(player, slot)) {
      conflicts.push({ date, slotId, nbaPlayerId, reason: "ineligible" as const });
    }
  }
  return conflicts;
};
