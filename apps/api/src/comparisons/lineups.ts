import {
  type DailyLineup,
  isEligibleForSlot,
  type LineupSide,
  lineupSides,
} from "@metis/contracts";
import { Result } from "effect";
import { matchupPlayers } from "../matchups/daily-rules";
import type { ScheduleSlateRead } from "../schedule/domain";
import { assignSlots } from "./assignment";
import type { SlotDecision } from "./candidates";
import type { Availability, PlayerDate } from "./forecast";

type PlanningDay = {
  readonly lineup: DailyLineup;
  readonly games: ScheduleSlateRead["fantasyGames"];
};
type ScheduledPlayer = PlayerDate & { readonly gameIds: readonly string[] };
type Starter = ScheduledPlayer & {
  readonly slotId: number;
  readonly source: "manual" | "projected";
};
type Candidate = ScheduledPlayer & {
  readonly slotId: number;
  readonly source: "candidate";
};
type EligiblePlayer = ScheduledPlayer & { readonly slotIds: readonly number[] };
type Pool = { readonly side: LineupSide; readonly players: readonly EligiblePlayer[] };
type ProjectionNeed = PlayerDate & { readonly side: LineupSide };

/** Determine who can contribute before fetching any histories. Questionables play here. */
export const prepareLineups = (
  decision: SlotDecision & { readonly date: string },
  days: readonly PlanningDay[],
  teams: ReadonlyMap<number, number | null>,
) => {
  const manual: Record<LineupSide, Starter[]> = { user: [], opponent: [] };
  const candidates: Candidate[] = [];
  const pools: Pool[] = [];
  const availability: Availability[] = [];
  const required = new Map<number, ProjectionNeed>();

  for (const { lineup, games } of days) {
    const { date: gameDate, matchup, slots } = lineup;
    const decisionDay = gameDate === decision.date;
    const out = new Set<number>();
    for (const { nbaPlayerId: playerId, status } of lineup.availability) {
      availability.push({ playerId, gameDate, status });
      if (status === "out") out.add(playerId);
    }
    for (const side of lineupSides) {
      const roster = side === "user" ? matchup.template.rosterPlayers : matchup.opponentRoster;
      const saved = new Map<number, number>();
      const unset = new Set<number>();
      for (const choice of slots) {
        if (choice.side !== side) continue;
        if (decisionDay && side === "user" && choice.slotId === decision.slotId) continue;
        if (choice.state === "assigned") saved.set(choice.nbaPlayerId, choice.slotId);
        if (choice.state === "unset") unset.add(choice.slotId);
      }
      const open = matchup.template.scoringSlots
        .filter((slot) => unset.has(slot.id))
        .sort((a, b) => a.id - b.id);
      const players: EligiblePlayer[] = [];
      for (const player of roster) {
        const playerId = player.nbaPlayerId;
        const reserved = decisionDay && decision.candidateIds.includes(playerId);
        if (reserved && side !== "user") continue;
        const slotId = saved.get(playerId);
        const slotIds = open
          .filter((slot) => isEligibleForSlot(player, slot.type))
          .map((s) => s.id);
        if (!reserved && slotId === undefined && !slotIds.length) continue;

        const team = teams.get(playerId);
        const need = { playerId, gameDate, side };
        if (!team && games.length && !out.has(playerId)) return Result.fail(need);
        const gameIds = games
          .filter((game) => game.homeTeamId === team || game.awayTeamId === team)
          .map((game) => game.gameId);
        const playing = gameIds.length > 0 && !out.has(playerId);
        if (playing && !required.has(playerId)) required.set(playerId, need);
        const start = { playerId, gameDate, gameIds };
        if (reserved) {
          candidates.push({ ...start, slotId: decision.slotId, source: "candidate" });
        } else if (slotId !== undefined) {
          manual[side].push({ ...start, slotId, source: "manual" });
        } else if (playing) {
          players.push({ ...start, slotIds });
        }
      }
      if (players.length) pools.push({ side, players });
    }
  }
  // Use one population across dates, sides and scenarios, even for players
  // with an off day. Without automatic starts we only need the actual starters.
  const first = days[0];
  const reference = first && pools.length ? matchupPlayers(first.lineup.matchup) : required;
  return Result.succeed({
    decisionDate: decision.date,
    candidates: candidates.sort((a, b) => a.playerId - b.playerId),
    manual,
    availability,
    required,
    historyIds: [...reference.keys()].sort((a, b) => a - b),
    pools,
  });
};

type PreparedLineups = Result.Result.Success<ReturnType<typeof prepareLineups>>;

/** Fixed starts and the alternatives for the one decision slot feed every scenario. */
export const projectLineups = (
  { decisionDate, candidates, manual, pools, availability }: PreparedLineups,
  scores: ReadonlyMap<number, number>,
) => {
  const fixed = { user: [...manual.user], opponent: [...manual.opponent] };
  for (const { side, players } of pools) {
    const eligible = players.map((player) => {
      const score = scores.get(player.playerId);
      if (score === undefined) throw new RangeError(`Missing score for player ${player.playerId}.`);
      return { ...player, score };
    });
    for (const [slotId, { playerId, gameDate, gameIds }] of assignSlots(eligible)) {
      fixed[side].push({ slotId, playerId, gameDate, gameIds, source: "projected" });
    }
  }
  for (const side of lineupSides) {
    fixed[side].sort((a, b) => a.gameDate.localeCompare(b.gameDate) || a.slotId - b.slotId);
  }
  return { decisionDate, candidates, fixed, availability };
};
