import { type DailyLineup, isEligibleForSlot } from "@metis/contracts";

export type SlotDecision = {
  readonly slotId: number;
  readonly candidateIds: readonly number[];
};

export const candidateIdsProblem = (ids: readonly number[]) => {
  if (ids.length < 2 || ids.length > 3 || new Set(ids).size !== ids.length) {
    return "A comparison requires two or three distinct candidates.";
  }
};

export const decisionProblem = (
  { matchup, slots }: DailyLineup,
  { slotId, candidateIds }: SlotDecision,
) => {
  const { scoringSlots, rosterPlayers } = matchup.template;
  const slot = scoringSlots.find((slot) => slot.id === slotId);
  if (!slot) return "Choose a user scoring slot from this matchup.";
  const problem = candidateIdsProblem(candidateIds);
  if (problem) return problem;
  for (const id of candidateIds) {
    const player = rosterPlayers.find((player) => player.nbaPlayerId === id);
    if (!player) return `NBA ID ${id} is not on the user roster.`;
    if (!isEligibleForSlot(player, slot.type)) {
      return `${player.displayName} is not eligible for ${slot.type} ${slot.ordinal}.`;
    }
    const assignedElsewhere = slots.some(
      (choice) =>
        choice.state === "assigned" &&
        choice.nbaPlayerId === id &&
        (choice.side !== "user" || choice.slotId !== slotId),
    );
    if (assignedElsewhere) return `${player.displayName} is already assigned to another slot.`;
  }
};
