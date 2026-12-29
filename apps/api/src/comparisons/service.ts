import { randomUUID } from "node:crypto";
import {
  type ComparisonList,
  type ComparisonRecord,
  type ComparisonRunRequest,
  type ComparisonRunResponse,
  ComparisonSnapshotSchema,
  nbaSeason,
} from "@metis/contracts";
import { eq } from "drizzle-orm";
import { Context, Effect, Layer, Result, Schema } from "effect";
import { Persistence } from "../db/persistence";
import { matchups } from "../db/schema";
import {
  ComparisonActualsError,
  ComparisonDataGapError,
  ComparisonLateError,
  ComparisonNotFound,
  ComparisonRequestConflict,
  MatchupConflict,
  MatchupNotFound,
  type NbaDataError,
  type NbaFetchError,
  ScheduleUnavailableError,
  ServiceError,
  ValidationError,
} from "../errors";
import { lineupProblem, slateDateProblem } from "../matchups/daily-rules";
import { DailyLineupService } from "../matchups/daily-service";
import { MatchupService } from "../matchups/service";
import type { MatchupError } from "../matchups/store";
import type { PlayerSeasonStats } from "../nba/player-game-log";
import { type NbaPlayerDirectoryEntry, NbaService } from "../nba/service";
import type { ScheduleRangeRead } from "../schedule/domain";
import { ScheduleService } from "../schedule/service";
import { decisionProblem, type SlotDecision } from "./candidates";
import { seasonScores } from "./lineup-scoring";
import { prepareLineups, projectLineups } from "./lineups";
import {
  actualsProblem,
  admitSlate,
  earliestObservedTipoff,
  observeScheduledTipoffs,
  sameProjectionSchedule,
  scheduleRangeIsVerified,
} from "./rules";
import { simulateComparison } from "./simulation";
import {
  comparisonRequestFingerprint,
  ensureRevision,
  insertComparison,
  listComparisons,
  readComparison,
  resolveRetry,
} from "./store";

const lineupVersion = "fixed-context-season-average-v1";
const cutoffVersion = "earliest-observed-scheduled-tipoff-v1";
const scheduleRounds = 3;

type TeamMap = {
  readonly teamIds: ReadonlyMap<number, number | null>;
  readonly abbreviations: ReadonlyMap<number, string | null>;
};

const teamAssignments = (directory: readonly NbaPlayerDirectoryEntry[]): TeamMap => {
  const teamIds = new Map<number, number | null>();
  const abbreviations = new Map<number, string | null>();
  const ambiguousTeams = new Set<number>();
  const ambiguousAbbreviations = new Set<number>();
  for (const player of directory) {
    if (!teamIds.has(player.personId)) {
      teamIds.set(player.personId, player.teamId);
      abbreviations.set(player.personId, player.teamAbbreviation);
      continue;
    }
    if (!ambiguousTeams.has(player.personId) && teamIds.get(player.personId) !== player.teamId) {
      ambiguousTeams.add(player.personId);
      teamIds.set(player.personId, null);
    }
    if (
      !ambiguousAbbreviations.has(player.personId) &&
      abbreviations.get(player.personId) !== player.teamAbbreviation
    ) {
      ambiguousAbbreviations.add(player.personId);
      abbreviations.set(player.personId, null);
    }
  }
  return { teamIds, abbreviations };
};

const calendarDates = (startDate: string, endDate: string) => {
  const first = Date.parse(`${startDate}T00:00:00Z`);
  const last = Date.parse(`${endDate}T00:00:00Z`);
  const count = (last - first) / 86_400_000 + 1;
  return Array.from({ length: count }, (_, index) =>
    new Date(first + index * 86_400_000).toISOString().slice(0, 10),
  );
};

const scheduleUnavailable = () =>
  new ScheduleUnavailableError({
    message: "The NBA schedule cannot establish a complete, current slate for this comparison.",
  });

const storeEffect = <A>(operation: string, run: () => A) =>
  Effect.try({
    try: run,
    catch: (error) =>
      error instanceof MatchupConflict ||
      error instanceof MatchupNotFound ||
      error instanceof ComparisonNotFound ||
      error instanceof ComparisonRequestConflict
        ? error
        : new ServiceError({ message: `Could not ${operation} the saved comparison.` }),
  });

const assertSchedule = (schedule: ScheduleRangeRead, date: string, now: Date) => {
  if (!scheduleRangeIsVerified(schedule)) return { kind: "unavailable" as const };
  return admitSlate(schedule, date, now);
};

const noStartDecision = (date: string): ComparisonRunResponse => ({
  kind: "no-start-decision",
  date,
  message: `The NBA slate on ${date} is verified and has no games to start.`,
});

type ComparisonWorkflowError =
  | MatchupError
  | NbaDataError
  | NbaFetchError
  | ScheduleUnavailableError
  | ComparisonActualsError
  | ComparisonDataGapError
  | ComparisonLateError
  | ComparisonNotFound
  | ComparisonRequestConflict
  | ServiceError;

type ComparisonServiceShape = {
  readonly run: (
    matchupId: string,
    input: ComparisonRunRequest,
  ) => Effect.Effect<ComparisonRunResponse, ComparisonWorkflowError>;
  readonly list: (
    matchupId: string,
    offset: number,
  ) => Effect.Effect<ComparisonList, ComparisonWorkflowError>;
  readonly read: (
    matchupId: string,
    comparisonId: string,
  ) => Effect.Effect<ComparisonRecord, ComparisonWorkflowError>;
};

export class ComparisonService extends Context.Service<ComparisonService, ComparisonServiceShape>()(
  "metis/comparisons/ComparisonService",
) {
  static layer(dependencies: { readonly now?: () => Date } = {}) {
    const now = dependencies.now ?? (() => new Date());
    return Layer.effect(
      ComparisonService,
      Effect.gen(function* () {
        const { db } = yield* Persistence;
        const matchupService = yield* MatchupService;
        const dailyLineups = yield* DailyLineupService;
        const nba = yield* NbaService;
        const scheduleService = yield* ScheduleService;
        const run: ComparisonServiceShape["run"] = Effect.fnUntraced(function* (matchupId, input) {
          let observedTipoffs = new Map<string, string>();
          const admitAt = (schedule: ScheduleRangeRead, currentTime: Date) => {
            const current = assertSchedule(schedule, input.date, currentTime);
            if (current.kind !== "ready") return current;
            observedTipoffs = observeScheduledTipoffs(observedTipoffs, current.slate);
            const firstTipoffUTC = earliestObservedTipoff(observedTipoffs);
            if (!firstTipoffUTC) return { kind: "unavailable" as const };
            if (currentTime.getTime() >= Date.parse(firstTipoffUTC)) {
              return { kind: "late" as const, slate: current.slate };
            }
            return { ...current, firstTipoffUTC };
          };
          const fingerprint = comparisonRequestFingerprint(input);
          const existing = yield* storeEffect("read", () =>
            resolveRetry(db, matchupId, input.requestKey, fingerprint),
          );
          if (existing) return { kind: "saved", comparison: existing, created: false };

          const matchup = yield* matchupService.read(matchupId);
          if (matchup.revision !== input.expectedRevision) {
            return yield* new MatchupConflict({
              message: "This matchup changed. Reload before running a comparison.",
            });
          }
          const dateProblem = slateDateProblem(matchup, input.date);
          if (dateProblem) return yield* new ValidationError({ message: dateProblem });
          const inputProblem = actualsProblem(matchup.actuals, input.date);
          if (inputProblem) return yield* new ComparisonActualsError({ message: inputProblem });

          const firstDay = yield* dailyLineups.read({ id: matchupId, date: input.date });
          if (firstDay.matchup.revision !== input.expectedRevision) {
            return yield* new MatchupConflict({
              message: "This matchup changed. Reload the lineups before running a comparison.",
            });
          }
          const conflict = lineupProblem(firstDay, firstDay.slots);
          if (conflict) return yield* new ValidationError({ message: conflict });
          const decision: SlotDecision = { slotId: input.slotId, candidateIds: input.candidateIds };
          const candidateProblem = decisionProblem(firstDay, decision);
          if (candidateProblem) return yield* new ValidationError({ message: candidateProblem });

          const season = nbaSeason(input.date);
          const decisionSchedule = yield* scheduleService.read({
            season,
            startDate: input.date,
            endDate: input.date,
          });
          const initialAdmission = admitAt(decisionSchedule, now());
          if (initialAdmission.kind === "unavailable") return yield* scheduleUnavailable();
          if (initialAdmission.kind === "late") {
            return yield* new ComparisonLateError({
              message: "A comparison must be frozen before the first scheduled NBA tipoff.",
            });
          }
          if (initialAdmission.kind === "empty") return noStartDecision(input.date);

          const range = { season, startDate: matchup.startDate, endDate: matchup.endDate };
          let schedule = yield* scheduleService.read(range);
          let admission = admitAt(schedule, now());
          if (admission.kind === "unavailable") return yield* scheduleUnavailable();
          if (admission.kind === "late") {
            return yield* new ComparisonLateError({
              message: "The schedule cutoff passed before comparison inputs could be frozen.",
            });
          }
          if (admission.kind === "empty") return noStartDecision(input.date);

          const dayByDate = new Map([[input.date, firstDay]]);
          for (const date of calendarDates(matchup.startDate, matchup.endDate)) {
            if (date === input.date) continue;
            const day = yield* dailyLineups.read({ id: matchupId, date });
            if (day.matchup.revision !== input.expectedRevision) {
              return yield* new MatchupConflict({
                message: "This matchup changed while its lineups were being collected.",
              });
            }
            const problem = lineupProblem(day, day.slots);
            if (problem) return yield* new ValidationError({ message: `${date}: ${problem}` });
            dayByDate.set(date, day);
          }

          const directory = yield* nba.getPlayerDirectory(season);
          const teams = teamAssignments(directory);
          const asOfDate = new Date(Date.parse(`${input.date}T00:00:00Z`) - 86_400_000)
            .toISOString()
            .slice(0, 10);
          const historyCache = new Map<number, PlayerSeasonStats>();
          const planForSchedule = Effect.fnUntraced(function* (currentSchedule: ScheduleRangeRead) {
            const days = currentSchedule.slates.map((slate) => {
              const lineup = dayByDate.get(slate.gameDate);
              if (!lineup) throw new RangeError(`Missing lineup for ${slate.gameDate}.`);
              return { lineup, games: slate.fantasyGames };
            });
            const prepared = prepareLineups(
              { date: input.date, slotId: input.slotId, candidateIds: input.candidateIds },
              days,
              teams.teamIds,
            );
            if (Result.isFailure(prepared)) {
              const { playerId, side, gameDate } = prepared.failure;
              return yield* new ComparisonDataGapError({
                playerId,
                side,
                gameDate,
                reason: "team",
                message: `NBA ID ${playerId} needs a confirmed NBA team for the ${side} lineup on ${gameDate}.`,
              });
            }

            const stats = yield* Effect.forEach(
              prepared.success.historyIds,
              (playerId) => {
                const cached = historyCache.get(playerId);
                if (cached) return Effect.succeed(cached);
                return nba
                  .getPlayerSeasonStats(playerId, season, asOfDate)
                  .pipe(
                    Effect.tap((value) => Effect.sync(() => historyCache.set(playerId, value))),
                  );
              },
              { concurrency: 4 },
            );
            const histories = [];
            for (const player of stats) {
              if (player.kind === "available") {
                histories.push(player);
              } else {
                const need = prepared.success.required.get(player.playerId);
                if (need) {
                  return yield* new ComparisonDataGapError({
                    playerId: need.playerId,
                    side: need.side,
                    gameDate: need.gameDate,
                    reason: "history",
                    message: `NBA ID ${need.playerId} needs current-season history for the ${need.side} lineup on ${need.gameDate}.`,
                  });
                }
              }
            }
            const projected = projectLineups(prepared.success, seasonScores(histories));
            const actuals = matchup.actuals;
            if (!actuals) {
              return yield* new ComparisonActualsError({
                message: `Save matchup totals through ${asOfDate} before running this comparison.`,
              });
            }
            return {
              projected,
              input: {
                ...projected,
                actuals: { user: actuals.user, opponent: actuals.opponent },
                histories,
              },
            };
          });

          let plan = yield* planForSchedule(schedule);
          let frozenSchedule: ScheduleRangeRead | undefined;
          let frozenAt: Date | undefined;
          for (let round = 0; round < scheduleRounds; round++) {
            const latest = yield* scheduleService.read(range);
            admission = admitAt(latest, now());
            if (admission.kind === "unavailable") return yield* scheduleUnavailable();
            if (admission.kind === "late") {
              return yield* new ComparisonLateError({
                message:
                  "The first scheduled NBA tipoff passed before comparison inputs were frozen.",
              });
            }
            if (admission.kind === "empty") return noStartDecision(input.date);

            if (sameProjectionSchedule(schedule, latest)) {
              const freezeTime = now();
              const freezeAdmission = admitAt(latest, freezeTime);
              if (freezeAdmission.kind === "unavailable") return yield* scheduleUnavailable();
              if (freezeAdmission.kind === "late") {
                return yield* new ComparisonLateError({
                  message:
                    "The first scheduled NBA tipoff passed before comparison inputs were frozen.",
                });
              }
              if (freezeAdmission.kind === "empty") return noStartDecision(input.date);
              admission = freezeAdmission;
              frozenSchedule = latest;
              frozenAt = freezeTime;
              break;
            }
            if (round === scheduleRounds - 1) return yield* scheduleUnavailable();
            schedule = latest;
            plan = yield* planForSchedule(schedule);
          }
          if (!frozenSchedule || !frozenAt || admission.kind !== "ready") {
            return yield* scheduleUnavailable();
          }

          const slot = matchup.template.scoringSlots.find(({ id }) => id === input.slotId);
          if (!slot) return yield* new ValidationError({ message: "Choose a user scoring slot." });
          const roster = matchup.template.rosterPlayers;
          const candidatePlayers = input.candidateIds.flatMap((id) => {
            const player = roster.find(({ nbaPlayerId }) => nbaPlayerId === id);
            return player ? [player] : [];
          });
          const result = yield* Effect.try({
            try: () =>
              simulateComparison(plan.input, { seed: input.seed, trialCount: input.trialCount }),
            catch: () =>
              new ServiceError({ message: "The comparison simulation could not finish." }),
          });
          const snapshot = yield* Schema.decodeUnknownEffect(ComparisonSnapshotSchema)({
            schemaVersion: 1,
            decision: {
              matchupId,
              matchupRevision: input.expectedRevision,
              decisionDate: input.date,
              frozenAt: frozenAt.toISOString(),
              firstTipoffUTC: admission.firstTipoffUTC,
            },
            rules: {
              season,
              actualsAsOfDate: asOfDate,
              cutoffVersion,
              lineupVersion,
              modelVersion: result.modelVersion,
              scoringVersion: result.scoringVersion,
              seed: input.seed,
              trialCount: input.trialCount,
            },
            matchup: {
              startDate: matchup.startDate,
              endDate: matchup.endDate,
              template: matchup.template,
              opponentRoster: matchup.opponentRoster,
              actuals: matchup.actuals,
            },
            teamAssignments: [
              ...new Set([
                ...matchup.template.rosterPlayers.map(({ nbaPlayerId }) => nbaPlayerId),
                ...matchup.opponentRoster.map(({ nbaPlayerId }) => nbaPlayerId),
              ]),
            ]
              .sort((a, b) => a - b)
              .map((nbaPlayerId) => ({
                nbaPlayerId,
                teamId: teams.teamIds.get(nbaPlayerId) ?? null,
                teamAbbreviation: teams.abbreviations.get(nbaPlayerId) ?? null,
              })),
            schedule: frozenSchedule,
            candidate: { slot, players: candidatePlayers },
            lineups: {
              fixed: plan.projected.fixed,
              candidates: plan.projected.candidates,
            },
            availability: plan.input.availability,
            scenarios: [
              { kind: "all-questionable-play" },
              ...result.sitScenarios.map(({ sit }) => ({ kind: "sit" as const, ...sit })),
            ],
            histories: plan.input.histories,
          }).pipe(
            Effect.mapError(
              () => new ServiceError({ message: "The comparison snapshot could not be frozen." }),
            ),
          );

          const newId = randomUUID();
          const stored = yield* storeEffect("save", () =>
            db.transaction(
              (tx) => {
                const retry = resolveRetry(tx, matchupId, input.requestKey, fingerprint);
                if (retry) return { kind: "saved" as const, comparison: retry, created: false };
                const current = tx
                  .select({ revision: matchups.revision })
                  .from(matchups)
                  .where(eq(matchups.id, matchupId))
                  .get();
                if (!current) throw new MatchupNotFound();
                ensureRevision(current, input.expectedRevision);
                const comparison = insertComparison(tx, {
                  id: newId,
                  matchupId,
                  requestKey: input.requestKey,
                  requestFingerprint: fingerprint,
                  matchupRevision: input.expectedRevision,
                  decisionDate: input.date,
                  slotId: input.slotId,
                  candidateIds: input.candidateIds,
                  createdAt: now(),
                  snapshot,
                  result,
                });
                return { kind: "saved" as const, comparison, created: true };
              },
              { behavior: "immediate" },
            ),
          );
          return stored;
        });

        const list: ComparisonServiceShape["list"] = (matchupId, offset) =>
          matchupService
            .read(matchupId)
            .pipe(
              Effect.flatMap(() =>
                storeEffect("list", () => listComparisons(db, matchupId, offset)),
              ),
            );
        const read: ComparisonServiceShape["read"] = (matchupId, comparisonId) =>
          storeEffect("read", () => readComparison(db, matchupId, comparisonId));

        return ComparisonService.of({ run, list, read });
      }),
    );
  }
}
