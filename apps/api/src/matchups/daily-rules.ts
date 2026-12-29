import {
  type AvailabilityOverride,
  type DailyLineup,
  isEligibleForSlot,
  type LineupChoice,
  lineupSides,
  type UpdateDay,
} from "@metis/contracts";
import { Result } from "effect";

type Matchup = DailyLineup["matchup"];

export const slateDateProblem = (
  { startDate, endDate }: Pick<Matchup, "startDate" | "endDate">,
  date: string,
) =>
  date < startDate || date > endDate
    ? `Choose an NBA slate date between ${startDate} and ${endDate}.`
    : undefined;

// Check the final assignments together so a move or swap can be saved in one edit.
// A pre-existing invalid opponent start stays visible until that slot is corrected.
export const lineupProblem = (
  { matchup, slots }: Pick<DailyLineup, "matchup" | "slots">,
  edits: readonly LineupChoice[],
) => {
  const { template, opponentRoster } = matchup;
  for (const side of lineupSides) {
    const roster = side === "user" ? template.rosterPlayers : opponentRoster;
    const assignments = new Map(
      slots.filter((slot) => slot.side === side).map((slot) => [slot.slotId, slot]),
    );
    for (const edit of edits) {
      if (edit.side !== side) continue;
      const slot = template.scoringSlots.find(({ id }) => id === edit.slotId);
      if (!slot) return "Choose a scoring slot from this matchup.";
      if (edit.state === "assigned") {
        const player = roster.find(({ nbaPlayerId }) => nbaPlayerId === edit.nbaPlayerId);
        if (!player) return `NBA ID ${edit.nbaPlayerId} is not on the ${side} roster.`;
        if (!isEligibleForSlot(player, slot.type)) {
          return `${player.displayName} is not eligible for ${slot.type} ${slot.ordinal}.`;
        }
      }
      assignments.set(edit.slotId, edit);
    }
    const starters = new Set<number>();
    for (const choice of assignments.values()) {
      if (choice.state !== "assigned") continue;
      if (starters.has(choice.nbaPlayerId)) {
        return `NBA ID ${choice.nbaPlayerId} can start only once per side on this date.`;
      }
      starters.add(choice.nbaPlayerId);
    }
  }
};

export const matchupPlayers = ({ template, opponentRoster }: Matchup) =>
  new Map(
    [...template.rosterPlayers, ...opponentRoster].map((player) => [player.nbaPlayerId, player]),
  );

export const planOverrides = (
  { matchup, availability }: DailyLineup,
  edits: UpdateDay["availability"],
) => {
  const players = matchupPlayers(matchup);
  const confirmed: AvailabilityOverride[] = [];
  const teamIds = new Set<number>();
  for (const { nbaPlayerId, status, teamId } of edits) {
    if (status === null) {
      if (teamId !== undefined || !availability.some((row) => row.nbaPlayerId === nbaPlayerId)) {
        return Result.fail("Choose an existing override to clear.");
      }
      continue;
    }
    const player = players.get(nbaPlayerId);
    if (player && teamId === undefined) {
      confirmed.push({ nbaPlayerId, status, teamId: null, displayName: player.displayName });
    } else if (!player && teamId !== undefined) {
      teamIds.add(teamId);
    } else {
      return Result.fail("Choose a matchup player or pick a teammate from a relevant NBA team.");
    }
  }
  return Result.succeed({ confirmed, teamIds });
};

type TeamAssignment = { readonly personId: number; readonly teamId: number | null };
type TeamPlayer = { readonly teamId: number; readonly playerId: number; readonly player: string };

export const relevantTeams = (matchup: Matchup, directory: readonly TeamAssignment[]) => {
  const players = matchupPlayers(matchup);
  return new Set(
    directory.flatMap(({ personId, teamId }) =>
      players.has(personId) && teamId !== null ? [teamId] : [],
    ),
  );
};

// A roster response must identify the requested team. Exclude fantasy players
// and anyone the current directory places on a different team.
export const teammatesOnTeam = (
  matchup: Matchup,
  directory: readonly TeamAssignment[],
  teamId: number,
  roster: readonly TeamPlayer[],
) => {
  const fantasyPlayers = matchupPlayers(matchup);
  const teams = new Map(directory.map((player) => [player.personId, player.teamId]));
  const names = new Map<number, string>();
  for (const member of roster) {
    const id = member.playerId;
    if (member.teamId !== teamId || fantasyPlayers.has(id)) continue;
    if (teams.has(id) && teams.get(id) !== teamId) continue;
    names.set(id, member.player);
  }
  return Array.from(names, ([nbaPlayerId, displayName]) => ({ nbaPlayerId, displayName })).sort(
    (a, b) => a.displayName.localeCompare(b.displayName, "en") || a.nbaPlayerId - b.nbaPlayerId,
  );
};
