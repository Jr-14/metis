type EligibleStarter = {
  readonly playerId: number;
  readonly score: number;
  readonly slotIds: readonly number[];
};

const starterPriority = (a: EligibleStarter, b: EligibleStarter) =>
  b.score - a.score || a.playerId - b.playerId;

/**
 * A player's value is independent of the slot. In priority order, accept each
 * player if an augmenting path can keep all earlier starters. Matchable player
 * sets form a transversal matroid, so this maximizes total score at maximum
 * cardinality. Even a negative score gets a start if there's room.
 */
export const assignSlots = <T extends EligibleStarter>(players: readonly T[]) => {
  const assigned = new Map<number, T>();
  const place = (player: T, visited: Set<number>): boolean => {
    for (const slotId of player.slotIds) {
      if (!assigned.has(slotId)) {
        assigned.set(slotId, player);
        return true;
      }
    }
    for (const slotId of player.slotIds) {
      if (visited.has(slotId)) continue;
      visited.add(slotId);
      const starter = assigned.get(slotId);
      if (starter && place(starter, visited)) {
        assigned.set(slotId, player);
        return true;
      }
    }
    return false;
  };

  for (const player of [...players].sort(starterPriority)) {
    place(player, new Set());
  }
  return assigned;
};
