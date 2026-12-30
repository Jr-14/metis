import {
  type ComparisonList,
  ComparisonNoStartDecisionSchema,
  type ComparisonRecord,
  ComparisonRecordSchema,
  ComparisonRunRequestSchema,
  ComparisonRunResponseSchema,
  comparisonPageSize,
  type DailyLineup,
  DailyLineupSchema,
  defaultComparisonSeed,
  defaultComparisonTrialCount,
  isEligibleForSlot,
  type Matchup,
  MatchupSchema,
  nbaSeason,
  type Stat,
  statKeys,
} from "@metis/contracts";
import { Effect, Layer, Result, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetMatchup } from "./api";
import {
  ComparisonRunFailureSchema,
  GetComparison,
  GetComparisonHistory,
  GetSchedule,
  RunComparison,
} from "./comparison-api";
import { GetDay } from "./daily-api";

const RefreshComparisonHistory = Command.make(
  "matchups/RefreshComparisonHistory",
  { args: { id: Schema.String, offset: Schema.Number } },
  ({ id, offset }) =>
    GetComparisonHistory.invalidate({ id, offset }).pipe(Effect.as(Component.noop)),
);

const runModel = Schema.Struct({
  matchup: Schema.NullOr(MatchupSchema),
  day: Schema.NullOr(DailyLineupSchema),
  date: Schema.String,
  slotId: Schema.Number,
  firstCandidate: Schema.String,
  secondCandidate: Schema.String,
  thirdCandidate: Schema.String,
  historyOffset: Schema.Number,
  saved: Schema.NullOr(ComparisonRecordSchema),
  retryRequest: Schema.NullOr(ComparisonRunRequestSchema),
  noDecision: Schema.NullOr(ComparisonNoStartDecisionSchema),
  status: Schema.NullOr(Schema.String),
  error: Schema.NullOr(ComparisonRunFailureSchema),
});

const RunMessage = UiSchema.TaggedEnum({
  LoadedMatchup: { matchup: MatchupSchema },
  LoadedDay: { day: DailyLineupSchema },
  ChangedDate: { date: Schema.String },
  ChoseSlot: { slotId: Schema.Number },
  ChoseCandidate: {
    index: Schema.Literals([0, 1, 2]),
    playerId: Schema.String,
  },
  Submitted: {},
  Saved: {
    response: ComparisonRunResponseSchema,
  },
  Failed: {
    error: ComparisonRunFailureSchema,
    request: ComparisonRunRequestSchema,
  },
  ChangedHistoryPage: { offset: Schema.Number },
});

type RunModel = typeof runModel.Type;
type CandidateSelection = Pick<RunModel, "firstCandidate" | "secondCandidate" | "thirdCandidate">;

const selectedCandidates = (model: CandidateSelection) => [
  model.firstCandidate,
  model.secondCandidate,
  model.thirdCandidate,
];

const dateBefore = (date: string) => {
  const timestamp = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(timestamp)) return "";
  return new Date(timestamp - 86_400_000).toISOString().slice(0, 10);
};

const slotLabel = (
  matchup: { readonly template: { readonly scoringSlots: Matchup["template"]["scoringSlots"] } },
  slotId: number,
) => {
  const slot = matchup.template.scoringSlots.find(({ id }) => id === slotId);
  return slot ? `${slot.type} ${slot.ordinal}` : "Unknown slot";
};

const candidateOptions = (matchup: Matchup, day: DailyLineup | null, slotId: number) => {
  const slot = matchup.template.scoringSlots.find(({ id }) => id === slotId);
  if (!slot || !day || day.matchup.id !== matchup.id) return [];
  const assignedElsewhere = new Set(
    day.slots.flatMap((choice) =>
      choice.state === "assigned" && (choice.side !== "user" || choice.slotId !== slotId)
        ? [choice.nbaPlayerId]
        : [],
    ),
  );
  // The server permits the current starter in the selected slot, but not a
  // player already assigned to another scoring slot.
  return matchup.template.rosterPlayers.filter((player) => {
    if (!isEligibleForSlot(player, slot.type)) return false;
    return !assignedElsewhere.has(player.nbaPlayerId);
  });
};

const fillSelection = (
  matchup: Matchup,
  day: DailyLineup | null,
  slotId: number,
  current: CandidateSelection,
): CandidateSelection => {
  const options = candidateOptions(matchup, day, slotId);
  const available = new Set(options.map(({ nbaPlayerId }) => String(nbaPlayerId)));
  const next: string[] = [];
  for (const selected of selectedCandidates(current)) {
    if (selected && available.has(selected) && !next.includes(selected)) next.push(selected);
  }
  for (const { nbaPlayerId } of options) {
    const value = String(nbaPlayerId);
    if (next.length < 2 && !next.includes(value)) next.push(value);
    if (next.length >= 2) break;
  }
  return {
    firstCandidate: next[0] ?? "",
    secondCandidate: next[1] ?? "",
    thirdCandidate: next[2] ?? "",
  };
};

const updateSelection = (
  selection: CandidateSelection,
  index: 0 | 1 | 2,
  playerId: string,
): CandidateSelection => {
  const next = selectedCandidates(selection);
  next[index] = playerId;
  return {
    firstCandidate: next[0] ?? "",
    secondCandidate: next[1] ?? "",
    thirdCandidate: next[2] ?? "",
  };
};

const percent = (value: number) => `${(value * 100).toFixed(1)}%`;
const categoryLabels = ["FG%", "FT%", "3PM", "PTS", "REB", "AST", "STL", "BLK", "TO"] as const;

const namesFor = (record: ComparisonRecord) => {
  const players = new Map<number, string>();
  for (const player of record.snapshot.matchup.template.rosterPlayers) {
    players.set(player.nbaPlayerId, player.displayName);
  }
  for (const player of record.snapshot.matchup.opponentRoster) {
    players.set(player.nbaPlayerId, player.displayName);
  }
  return (id: number) => players.get(id) ?? `NBA ID ${id}`;
};

const leaderNames = (ids: readonly number[], name: (playerId: number) => string) =>
  ids.map(name).join(" and ");

const pairedEdge = (
  record: ComparisonRecord,
  leaderId: number | undefined,
  runnerUpId: number | undefined,
) => {
  if (leaderId === undefined || runnerUpId === undefined) return null;
  const pair = record.result.reference.pairs.find(
    ({ leftPlayerId, rightPlayerId }) =>
      (leftPlayerId === leaderId && rightPlayerId === runnerUpId) ||
      (leftPlayerId === runnerUpId && rightPlayerId === leaderId),
  );
  if (!pair) return null;
  const sign = pair.leftPlayerId === leaderId ? 1 : -1;
  return {
    estimate: pair.meanDifference * sign,
    standardError: pair.standardError,
    pair,
  };
};

const DecisionSummary = <M>(h: Html.H<M>, record: ComparisonRecord) => {
  const name = namesFor(record);
  const ranking = record.result.reference.ranking;
  const top = ranking[0];
  const second = ranking[1];
  const leaders = record.result.reference.leaders;
  const gap =
    top && second ? Math.max(0, top.expectedCategoryWins - second.expectedCategoryWins) : 0;
  const edge = pairedEdge(record, top?.playerId, second?.playerId);
  return h
    .section()
    .class("panel decision-summary")
    .children(
      h.p().class("section-kicker").children("Recommendation · all-questionable-play"),
      h
        .h2()
        .children(
          leaders.length > 1
            ? `Tied leaders: ${leaderNames(leaders, name)}`
            : `Start ${top ? name(top.playerId) : "—"}`,
        ),
      h
        .p()
        .class("decision-gap")
        .children(`${gap.toFixed(2)} expected category wins between first and second place.`),
      edge === null
        ? h.p().class("hint").children("The paired estimate is unavailable for this comparison.")
        : Math.abs(edge.estimate) <= (edge.standardError ?? 0)
          ? h
              .p()
              .class("notice")
              .children(
                `Sampling noise could change the ordering: the paired edge (${edge.estimate.toFixed(2)} category wins) is within one standard error (${edge.standardError?.toFixed(2) ?? "not defined"}).`,
              )
          : h
              .p()
              .class("hint")
              .children(
                `The paired all-play estimate favors ${name(top?.playerId ?? 0)} by ${Math.abs(edge.estimate).toFixed(2)} category wins (standard error ${edge.standardError?.toFixed(2) ?? "not defined"}). Availability scenarios below are separate and have no assigned probability.`,
              ),
      record.result.sitScenarios.some(({ changesLeaders }) => changesLeaders) &&
        h
          .p()
          .class("notice scenario-change")
          .children(
            "Availability can change the suggested starter in at least one one-sit scenario; see the unweighted scenarios below.",
          ),
    );
};

const CategoryOdds = <M>(h: Html.H<M>, record: ComparisonRecord) => {
  const name = namesFor(record);
  return h
    .section()
    .class("panel")
    .children(
      h.h2().children("Category contributions"),
      h
        .p()
        .class("hint")
        .children(
          "For each candidate, these are the simulated win, tie, and loss odds in all nine categories.",
        ),
      record.result.reference.ranking.map((ranking) =>
        h
          .div()
          .key(String(ranking.playerId))
          .class("category-card")
          .children(
            h
              .h3()
              .children(
                `${name(ranking.playerId)} · ${ranking.expectedCategoryWins.toFixed(2)} expected category wins`,
              ),
            h
              .table()
              .attr("aria-label", `${name(ranking.playerId)} category odds`)
              .children(
                h
                  .thead()
                  .children(
                    h
                      .tr()
                      .children(
                        h.th().attr("scope", "col").children("Category"),
                        h.th().attr("scope", "col").children("Win"),
                        h.th().attr("scope", "col").children("Tie"),
                        h.th().attr("scope", "col").children("Loss"),
                      ),
                  ),
                h.tbody().children(
                  categoryLabels.map((category) => {
                    const odds = ranking.categoryProbabilities[category];
                    return h
                      .tr()
                      .key(category)
                      .children(
                        h.th().attr("scope", "row").children(category),
                        h.td().children(percent(odds.win)),
                        h.td().children(percent(odds.tie)),
                        h.td().children(percent(odds.loss)),
                      );
                  }),
                ),
              ),
            h
              .div()
              .class("secondary-metrics")
              .children(
                h
                  .p()
                  .children(
                    h.strong().children("Overall matchup win odds "),
                    percent(ranking.matchupWinProbability),
                  ),
                h
                  .p()
                  .children(
                    h.strong().children("Win at least five categories "),
                    percent(ranking.atLeastFiveWinsProbability),
                  ),
              ),
          ),
      ),
      record.result.reference.pairs.map((pair) =>
        h
          .section()
          .key(`${pair.leftPlayerId}:${pair.rightPlayerId}`)
          .class("pair-contributions")
          .children(
            h
              .h3()
              .children(
                `Paired category contributions · ${name(pair.leftPlayerId)} vs ${name(pair.rightPlayerId)}`,
              ),
            h.ul().children(
              categoryLabels.map((category) =>
                h
                  .li()
                  .key(category)
                  .children(
                    h.strong().children(`${category} `),
                    `${pair.categoryContributions[category] >= 0 ? "+" : ""}${pair.categoryContributions[category].toFixed(2)}`,
                  ),
              ),
            ),
          ),
      ),
    );
};

const lineupsForSide = <M>(h: Html.H<M>, record: ComparisonRecord, side: "user" | "opponent") => {
  const name = namesFor(record);
  const starts: Array<{
    readonly gameDate: string;
    readonly slotId: number;
    readonly playerId: number;
    readonly gameIds: readonly string[];
    readonly kind: "manual" | "projected" | "candidate";
  }> = record.snapshot.lineups.fixed[side].map((start) => ({
    gameDate: start.gameDate,
    slotId: start.slotId,
    playerId: start.playerId,
    gameIds: start.gameIds,
    kind: start.source,
  }));
  if (side === "user") {
    starts.push(
      ...record.snapshot.lineups.candidates.map((candidate) => ({
        gameDate: candidate.gameDate,
        slotId: candidate.slotId,
        playerId: candidate.playerId,
        gameIds: candidate.gameIds,
        kind: "candidate" as const,
      })),
    );
  }
  starts.sort(
    (a, b) =>
      a.gameDate.localeCompare(b.gameDate) || a.slotId - b.slotId || a.playerId - b.playerId,
  );
  return h
    .section()
    .class("lineup-card")
    .children(
      h
        .h3()
        .children(
          side === "user" ? "Your saved/projected starters" : "Opponent saved/projected starters",
        ),
      starts.length === 0
        ? h.p().class("hint").children("No starters were saved or projected for this side.")
        : h
            .table()
            .attr(
              "aria-label",
              side === "user" ? "Your projected starters" : "Opponent projected starters",
            )
            .children(
              h
                .thead()
                .children(
                  h
                    .tr()
                    .children(
                      h.th().attr("scope", "col").children("NBA date"),
                      h.th().attr("scope", "col").children("Slot"),
                      h.th().attr("scope", "col").children("Player"),
                      h.th().attr("scope", "col").children("Input"),
                      h.th().attr("scope", "col").children("Games"),
                    ),
                ),
              h.tbody().children(
                starts.map((start) => {
                  const slot = record.snapshot.matchup.template.scoringSlots.find(
                    ({ id }) => id === start.slotId,
                  );
                  const kind =
                    start.kind === "manual"
                      ? "Saved starter"
                      : start.kind === "projected"
                        ? "Projected starter"
                        : "Candidate";
                  return h
                    .tr()
                    .key(`${start.gameDate}:${start.slotId}:${start.playerId}:${start.kind}`)
                    .children(
                      h.td().children(start.gameDate),
                      h.td().children(slot ? `${slot.type} ${slot.ordinal}` : String(start.slotId)),
                      h.td().children(name(start.playerId)),
                      h.td().children(kind),
                      h.td().children(String(start.gameIds.length)),
                    );
                }),
              ),
            ),
      side === "user" &&
        h
          .p()
          .class("hint")
          .children(
            `${record.snapshot.matchup.template.rosterPlayers.length} frozen user-roster players.`,
          ),
    );
};

const LineupEvidence = <M>(h: Html.H<M>, record: ComparisonRecord) =>
  h
    .section()
    .class("panel")
    .children(
      h.h2().children("Projected starters"),
      h
        .p()
        .class("hint")
        .children(
          "Manual assignments are saved starters. Unset scoring slots are filled by the saved projection; the selected slot is shown with each candidate.",
        ),
      h
        .div()
        .class("lineup-grid")
        .children(lineupsForSide(h, record, "user"), lineupsForSide(h, record, "opponent")),
    );

const ScenarioEvidence = <M>(h: Html.H<M>, record: ComparisonRecord) => {
  const name = namesFor(record);
  return h
    .section()
    .class("panel")
    .children(
      h.h2().children("Availability scenarios"),
      h
        .p()
        .class("hint")
        .children(
          "The reference assumes all questionable players play. One-sit scenarios are unweighted what-ifs: they have no assigned play probability and do not combine multiple absences.",
        ),
      h
        .section()
        .class("scenario-card")
        .children(
          h.h3().children("All questionable players play"),
          h
            .p()
            .children(`Suggested starter: ${leaderNames(record.result.reference.leaders, name)}.`),
          h.ul().children(
            record.result.reference.ranking.map((ranking) =>
              h
                .li()
                .key(String(ranking.playerId))
                .children(
                  `${name(ranking.playerId)} · ${ranking.expectedCategoryWins.toFixed(2)} expected category wins`,
                ),
            ),
          ),
        ),
      record.result.sitScenarios.length === 0
        ? h
            .p()
            .class("empty-state")
            .children("No questionable starters were recorded, so there are no one-sit scenarios.")
        : record.result.sitScenarios.map((scenario) =>
            h
              .section()
              .key(`${scenario.sit.gameDate}:${scenario.sit.playerId}`)
              .class(`scenario-card${scenario.changesLeaders ? " scenario-change" : ""}`)
              .children(
                h
                  .h3()
                  .children(`If ${name(scenario.sit.playerId)} sits · ${scenario.sit.gameDate}`),
                scenario.changesLeaders
                  ? h
                      .p()
                      .class("scenario-flip")
                      .children(
                        `Suggested starter changes to ${leaderNames(scenario.leaders, name)}.`,
                      )
                  : h
                      .p()
                      .children(`Suggested starter stays ${leaderNames(scenario.leaders, name)}.`),
                h.ul().children(
                  scenario.ranking.map((ranking) =>
                    h
                      .li()
                      .key(String(ranking.playerId))
                      .children(
                        `${name(ranking.playerId)} · ${ranking.expectedCategoryWins.toFixed(2)} expected category wins`,
                      ),
                  ),
                ),
              ),
          ),
    );
};

const projectionLabels = [
  ["fgm", "FGM"],
  ["fga", "FGA"],
  ["ftm", "FTM"],
  ["fta", "FTA"],
  ["threePointersMade", "3PM"],
  ["points", "PTS"],
  ["rebounds", "REB"],
  ["assists", "AST"],
  ["steals", "STL"],
  ["blocks", "BLK"],
  ["turnovers", "TO"],
  ["fieldGoalPercentage", "FG%"],
  ["freeThrowPercentage", "FT%"],
] as const;

const projectionValue = (
  key: (typeof projectionLabels)[number][0],
  value: {
    readonly definedTrials: number;
    readonly mean: number | null;
    readonly sampleStandardDeviation: number | null;
  },
) => {
  if (value.mean === null) return `Not defined · n=${value.definedTrials}`;

  const isPercentage = key === "fieldGoalPercentage" || key === "freeThrowPercentage";
  const mean = isPercentage ? percent(value.mean) : value.mean.toFixed(2);
  const standardDeviation =
    value.sampleStandardDeviation === null
      ? "not defined"
      : isPercentage
        ? `${(value.sampleStandardDeviation * 100).toFixed(1)} percentage points`
        : value.sampleStandardDeviation.toFixed(2);
  return `${mean} (SD ${standardDeviation} · n=${value.definedTrials})`;
};

const projectionTable = <M>(
  h: Html.H<M>,
  label: string,
  projection: ComparisonRecord["result"]["reference"]["ranking"][number]["projection"],
) =>
  h
    .section()
    .class("projection-card")
    .children(
      h.h3().children(label),
      h
        .table()
        .attr("aria-label", `${label} outcome variability`)
        .children(
          h
            .thead()
            .children(
              h
                .tr()
                .children(
                  h.th().attr("scope", "col").children("Stat"),
                  h.th().attr("scope", "col").children("Mean · sample SD · defined trials"),
                ),
            ),
          h.tbody().children(
            projectionLabels.map(([key, stat]) =>
              h
                .tr()
                .key(key)
                .children(
                  h.th().attr("scope", "row").children(stat),
                  h.td().children(projectionValue(key, projection[key])),
                ),
            ),
          ),
        ),
    );

const OutcomeVariability = <M>(h: Html.H<M>, record: ComparisonRecord) => {
  const name = namesFor(record);
  return h
    .details()
    .class("panel variability")
    .children(
      h.summary().children("Outcome variability · projection detail and paired spread"),
      h
        .p()
        .class("hint")
        .children(
          "Means, sample standard deviations, and defined-trial counts describe simulated outcomes, not guaranteed production.",
        ),
      record.result.reference.ranking.map((ranking) =>
        projectionTable(h, name(ranking.playerId), ranking.projection),
      ),
      projectionTable(h, "Opponent projection", record.result.reference.opponentProjection),
      h.h3().children("Paired category-win spread · all-play"),
      record.result.reference.pairs.map((pair) =>
        h
          .section()
          .key(`${pair.leftPlayerId}:${pair.rightPlayerId}`)
          .class("pair-spread")
          .children(
            h.h3().children(`${name(pair.leftPlayerId)} vs ${name(pair.rightPlayerId)}`),
            h
              .p()
              .children(
                `Mean paired difference ${pair.meanDifference.toFixed(2)} category wins · sample SD ${pair.sampleStandardDeviation === null ? "not defined" : pair.sampleStandardDeviation.toFixed(2)} · standard error ${pair.standardError === null ? "not defined" : pair.standardError.toFixed(2)} · ${pair.trialCount} paired trials.`,
              ),
          ),
      ),
    );
};

const ActualTotals = <M>(h: Html.H<M>, record: ComparisonRecord) => {
  const { actuals } = record.snapshot.matchup;
  const totals = actuals;
  const labels: Readonly<Record<Stat, string>> = {
    fgm: "FGM",
    fga: "FGA",
    ftm: "FTM",
    fta: "FTA",
    threePointersMade: "3PM",
    points: "PTS",
    rebounds: "REB",
    assists: "AST",
    steals: "STL",
    blocks: "BLK",
    turnovers: "TO",
  };
  return h
    .table()
    .attr("aria-label", `Saved actual totals through ${actuals.throughDate}`)
    .children(
      h
        .thead()
        .children(
          h
            .tr()
            .children(
              h.th().attr("scope", "col").children("Stat"),
              h.th().attr("scope", "col").children("Your saved totals"),
              h.th().attr("scope", "col").children("Opponent saved totals"),
            ),
        ),
      h.tbody().children(
        statKeys.map((key) =>
          h
            .tr()
            .key(key)
            .children(
              h.th().attr("scope", "row").children(labels[key]),
              h.td().children(String(totals.user[key])),
              h.td().children(String(totals.opponent[key])),
            ),
        ),
      ),
    );
};

const FrozenInputs = <M>(h: Html.H<M>, record: ComparisonRecord) => {
  const snapshot = record.snapshot;
  const name = namesFor(record);
  const slot = `${snapshot.candidate.slot.type} ${snapshot.candidate.slot.ordinal}`;
  return h
    .details()
    .class("panel frozen-inputs")
    .children(
      h.summary().children("Frozen comparison inputs and model"),
      h
        .dl()
        .class("input-facts")
        .children(
          h.dt().children("Decision date"),
          h.dd().children(snapshot.decision.decisionDate),
          h.dt().children("Saved matchup version"),
          h.dd().children(String(record.matchupRevision)),
          h.dt().children("Scheduled cutoff"),
          h.dd().children(snapshot.decision.firstTipoffUTC),
          h.dt().children("Inputs frozen at"),
          h.dd().children(snapshot.decision.frozenAt),
          h.dt().children("Scoring slot"),
          h.dd().children(slot),
          h.dt().children("Compared candidates"),
          h.dd().children(record.candidateIds.map(name).join(", ")),
          h.dt().children("Actual totals through"),
          h.dd().children(snapshot.matchup.actuals.throughDate),
          h.dt().children("Simulation"),
          h
            .dd()
            .children(
              `${snapshot.rules.modelVersion} · ${snapshot.rules.trialCount} trials · seed ${snapshot.rules.seed}`,
            ),
          h.dt().children("Scoring version"),
          h.dd().children(snapshot.rules.scoringVersion),
          h.dt().children("Frozen availability overrides"),
          h
            .dd()
            .children(
              snapshot.availability.length === 0
                ? "None"
                : snapshot.availability
                    .map(
                      ({ playerId, gameDate, status }) =>
                        `${name(playerId)} ${status} · ${gameDate}`,
                    )
                    .join("; "),
            ),
          h.dt().children("Frozen player histories"),
          h
            .dd()
            .children(
              `${snapshot.histories.length} players · ${snapshot.histories.reduce((total, history) => total + history.games.length, 0)} eligible game-log rows`,
            ),
        ),
      ActualTotals(h, record),
      h
        .details()
        .class("raw-snapshot")
        .children(
          h.summary().children("Show exact frozen snapshot JSON"),
          h.pre().children(JSON.stringify(snapshot, null, 2)),
        ),
    );
};

const ComparisonEvidence = <M>(h: Html.H<M>, record: ComparisonRecord) =>
  h
    .div()
    .class("comparison-evidence")
    .children(
      DecisionSummary(h, record),
      CategoryOdds(h, record),
      LineupEvidence(h, record),
      ScenarioEvidence(h, record),
      OutcomeVariability(h, record),
      FrozenInputs(h, record),
    );

export const ComparisonRunPage = Html.component({
  name: "ComparisonRunPage",
  props: Schema.Struct({ id: Schema.String, initialDate: Schema.String }),
  model: runModel,
  message: RunMessage,
  queries: {
    matchup: {
      query: GetMatchup,
      args: ({ props, model }) => (model.matchup ? undefined : { id: props.id }),
      onChange: (result) =>
        AsyncResult.isSuccess(result)
          ? RunMessage.LoadedMatchup({ matchup: result.value })
          : undefined,
    },
    day: {
      query: GetDay,
      args: ({ props, model }) =>
        model.matchup && model.date ? { id: props.id, date: model.date } : undefined,
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? RunMessage.LoadedDay({ day: result.value }) : undefined,
      dropPrevious: true,
    },
    schedule: {
      query: GetSchedule,
      args: ({ model }) =>
        model.matchup && model.date
          ? {
              season: nbaSeason(model.date),
              startDate: model.date,
              endDate: model.date,
            }
          : undefined,
      dropPrevious: true,
    },
    history: {
      query: GetComparisonHistory,
      args: ({ props, model }) => ({ id: props.id, offset: model.historyOffset }),
      dropPrevious: true,
    },
  },
})
  .make({
    init: ({ props }) => ({
      matchup: null,
      day: null,
      date: props.initialDate,
      slotId: 0,
      firstCandidate: "",
      secondCandidate: "",
      thirdCandidate: "",
      historyOffset: 0,
      saved: null,
      retryRequest: null,
      noDecision: null,
      status: null,
      error: null,
    }),
    update: {
      LoadedMatchup: ($, { matchup }) => {
        const date = $.model.date || matchup.startDate;
        const firstSlot = matchup.template.scoringSlots[0]?.id ?? 0;
        return $.evolve({ matchup, date, slotId: firstSlot });
      },
      LoadedDay: ($, { day }) => {
        if (day.matchup.id !== $.props.id || day.date !== $.model.date) return $.model;
        const matchup = $.model.matchup;
        if (!matchup) return $.evolve({ day });
        const selection = fillSelection(matchup, day, $.model.slotId, $.model);
        return $.evolve({ day, ...selection });
      },
      ChangedDate: ($, { date }) =>
        $.evolve({ date, day: null, retryRequest: null, status: null, error: null }),
      ChoseSlot: ($, { slotId }) => {
        const matchup = $.model.matchup;
        if (!matchup) return $.model;
        return $.evolve({
          slotId,
          ...fillSelection(matchup, $.model.day, slotId, $.model),
          retryRequest: null,
          error: null,
          status: null,
        });
      },
      ChoseCandidate: ($, { index, playerId }) =>
        $.evolve({
          ...updateSelection($.model, index, playerId),
          retryRequest: null,
          error: null,
          status: null,
        }),
      Submitted: ($) => {
        const matchup = $.model.matchup;
        const ids = selectedCandidates($.model).filter(Boolean).map(Number);
        if (!matchup) return $.model;
        const matchesRetry =
          $.model.retryRequest !== null &&
          $.model.retryRequest.expectedRevision === matchup.revision &&
          $.model.retryRequest.date === $.model.date &&
          $.model.retryRequest.slotId === $.model.slotId &&
          $.model.retryRequest.candidateIds.length === ids.length &&
          $.model.retryRequest.candidateIds.every((id, index) => id === ids[index]);
        const requestResult = Schema.decodeUnknownResult(ComparisonRunRequestSchema)({
          requestKey: matchesRetry ? $.model.retryRequest.requestKey : crypto.randomUUID(),
          expectedRevision: matchup.revision,
          date: $.model.date,
          slotId: $.model.slotId,
          candidateIds: ids,
          seed: defaultComparisonSeed,
          trialCount: defaultComparisonTrialCount,
        });
        if (Result.isFailure(requestResult)) {
          return $.evolve({
            error: {
              message:
                ids.length < 2 || ids.length > 3 || new Set(ids).size !== ids.length
                  ? "Choose two or three different eligible candidates."
                  : requestResult.failure.message,
              outcomeUnknown: false,
            },
            status: null,
          });
        }
        const request = requestResult.success;
        return $.evolve({
          status: "Running comparison…",
          error: null,
          retryRequest: request,
        }).run(
          RunComparison.make({ id: matchup.id, request }).pipe(
            Command.match({
              onSuccess: (response) => RunMessage.Saved({ response }),
              onFailure: (error) => RunMessage.Failed({ error, request }),
            }),
          ),
        );
      },
      Saved: ($, { response }) =>
        response.kind === "saved"
          ? $.evolve({
              saved: response.comparison,
              retryRequest: null,
              noDecision: null,
              status: "Comparison saved. Its result is fixed to the inputs shown below.",
              error: null,
            }).run(
              RefreshComparisonHistory.make({
                id: $.props.id,
                offset: $.model.historyOffset,
              }),
            )
          : $.evolve({
              saved: null,
              retryRequest: null,
              noDecision: response,
              status: response.message,
              error: null,
            }),
      Failed: ($, { error, request }) => $.evolve({ error, retryRequest: request, status: null }),
      ChangedHistoryPage: ($, { offset }) => $.evolve({ historyOffset: Math.max(0, offset) }),
    },
    view: (h, model) => {
      const matchupResult = h.queries.matchup;
      const matchup = model.matchup;
      if (!matchup) {
        return h
          .main()
          .children(
            h.header().class("page-header").children(h.h1().children("Start/sit comparison")),
            AsyncResult.isFailure(matchupResult)
              ? h
                  .p()
                  .class("notice error")
                  .attr("role", "alert")
                  .children(
                    "Could not load saved matchup inputs. ",
                    h.a().attr("href", "").children("Retry loading"),
                  )
              : h.p().attr("role", "status").children("Loading saved matchup inputs…"),
          );
      }
      const dateIsInMatchup = model.date >= matchup.startDate && model.date <= matchup.endDate;
      const day =
        model.day?.matchup.id === matchup.id && model.day.date === model.date ? model.day : null;
      const dayQuery = h.queries.day;
      const scheduleQuery = h.queries.schedule;
      const scheduleResult = AsyncResult.isSuccess(scheduleQuery) ? scheduleQuery.value : null;
      const slate = scheduleResult?.slates.find(({ gameDate }) => gameDate === model.date) ?? null;
      const options = candidateOptions(matchup, day, model.slotId);
      const selectedIds = selectedCandidates(model).filter(Boolean);
      const uniqueCandidates =
        selectedIds.length >= 2 &&
        selectedIds.length <= 3 &&
        new Set(selectedIds).size === selectedIds.length &&
        selectedIds.every((candidate) =>
          options.some(({ nbaPlayerId }) => String(nbaPlayerId) === candidate),
        );
      const actualsValid =
        matchup.actuals !== null && matchup.actuals.throughDate === dateBefore(model.date);
      const cutoffReady =
        slate?.coverage === "verified" &&
        slate.fantasyGames.length > 0 &&
        slate.cutoff.kind === "scheduled" &&
        !slate.cutoff.locked;
      const running = h.isRunning(RunComparison);
      const canRun =
        !running &&
        dateIsInMatchup &&
        day !== null &&
        actualsValid &&
        uniqueCandidates &&
        cutoffReady;
      const header = h
        .header()
        .class("page-header")
        .children(
          h.a().attr("href", `/matchups/${matchup.id}`).children("Back to matchup"),
          h.p().class("eyebrow").children("Metis · saved inputs only"),
          h.h1().children("Start/sit comparison"),
          h
            .p()
            .class("intro")
            .children(
              `${matchup.startDate} – ${matchup.endDate} · matchup version ${matchup.revision}`,
            ),
        );
      const candidateField = (index: 0 | 1 | 2, label: string, current: string) =>
        h
          .label()
          .class("count-field")
          .children(
            label,
            h.select
              .attr("aria-label", label)
              .value(current)
              .on("change", ({ value }) => RunMessage.ChoseCandidate({ index, playerId: value }))
              .children(
                h
                  .option()
                  .attr("value", "")
                  .children(index === 2 ? "No third candidate" : "Choose a candidate"),
                options.map(({ nbaPlayerId, displayName, positions }) => {
                  const value = String(nbaPlayerId);
                  const isUsedElsewhere = selectedCandidates(model).some(
                    (other, otherIndex) => otherIndex !== index && other === value,
                  );
                  return h
                    .option()
                    .key(value)
                    .attr("value", value)
                    .disabled(isUsedElsewhere)
                    .children(`${displayName} · ${positions.join("/")}`);
                }),
              ),
          );
      const inputs = h
        .section()
        .class("panel comparison-controls")
        .children(
          h.h2().children("Choose a decision"),
          h
            .p()
            .class("hint")
            .children(
              "A comparison uses the current saved matchup and saved daily lineups. Save edits first; no unsaved draft is included.",
            ),
          h
            .div()
            .class("capacity-grid")
            .children(
              h
                .label()
                .class("count-field")
                .children(
                  "NBA slate date",
                  h.input
                    .attr("type", "date")
                    .attrs({ min: matchup.startDate, max: matchup.endDate })
                    .value(model.date)
                    .on("input", ({ value }) => RunMessage.ChangedDate({ date: value })),
                ),
              h
                .label()
                .class("count-field")
                .children(
                  "Scoring slot",
                  h.select
                    .attr("aria-label", "Scoring slot")
                    .value(String(model.slotId))
                    .on("change", ({ value }) => RunMessage.ChoseSlot({ slotId: Number(value) }))
                    .children(
                      matchup.template.scoringSlots.map((slot) =>
                        h
                          .option()
                          .key(String(slot.id))
                          .attr("value", String(slot.id))
                          .children(`${slot.type} ${slot.ordinal}`),
                      ),
                    ),
                ),
            ),
          h
            .p()
            .class("notice")
            .children(
              h.strong().children(`NBA slate ${model.date} · `),
              AsyncResult.isSuccess(scheduleQuery) && slate?.cutoff.kind === "scheduled"
                ? `scheduled cutoff ${slate.cutoff.firstTipoffUTC}${slate.cutoff.locked ? " · passed" : " · not passed"}`
                : AsyncResult.isSuccess(scheduleQuery) &&
                    slate?.cutoff.kind === "no-scheduled-games"
                  ? "no scheduled games"
                  : AsyncResult.isSuccess(scheduleQuery) &&
                      slate?.cutoff.kind === "unknown-coverage"
                    ? "schedule coverage is unknown"
                    : "checking scheduled cutoff…",
              h
                .span()
                .children(
                  matchup.actuals
                    ? ` · totals through ${matchup.actuals.throughDate}`
                    : " · no saved totals",
                ),
            ),
          h
            .div()
            .class("candidate-grid")
            .children(
              candidateField(0, "Candidate 1", model.firstCandidate),
              candidateField(1, "Candidate 2", model.secondCandidate),
              candidateField(2, "Candidate 3 (optional)", model.thirdCandidate),
            ),
          h
            .p()
            .class("hint")
            .children(
              `Eligible for ${slotLabel(matchup, model.slotId)}: ${
                options.length
                  ? options.map(({ displayName }) => displayName).join(", ")
                  : "no eligible roster players"
              }. Select two or three; a fourth candidate is not supported.`,
            ),
          AsyncResult.isInitial(dayQuery) &&
            h.p().attr("role", "status").children("Loading saved daily lineup…"),
          AsyncResult.isFailure(dayQuery) &&
            h
              .p()
              .class("notice error")
              .attr("role", "alert")
              .children(
                "Could not load saved daily lineup inputs. ",
                h.a().attr("href", "").children("Retry loading"),
              ),
          !dateIsInMatchup &&
            h
              .p()
              .class("notice error")
              .attr("role", "alert")
              .children("Choose an NBA slate date inside this matchup."),
          !actualsValid &&
            h
              .p()
              .class("notice error")
              .attr("role", "alert")
              .children(
                matchup.actuals
                  ? `Saved totals must be through ${dateBefore(model.date)} to run this date; they currently end ${matchup.actuals.throughDate}. Save corrected actual totals first.`
                  : `Save both teams’ totals through ${dateBefore(model.date)} before running a comparison.`,
              ),
          AsyncResult.isInitial(scheduleQuery) &&
            h.p().attr("role", "status").children("Checking the NBA schedule and cutoff…"),
          AsyncResult.isFailure(scheduleQuery) &&
            h
              .p()
              .class("notice error")
              .attr("role", "alert")
              .children(
                "The NBA schedule is unavailable, so a new ranking is blocked. ",
                h.a().attr("href", "").children("Retry schedule"),
              ),
          AsyncResult.isSuccess(scheduleQuery) &&
            slate?.coverage === "unknown" &&
            h
              .p()
              .class("notice error")
              .attr("role", "alert")
              .children(
                "Schedule coverage is unknown. Metis cannot verify this slate or its cutoff, so the comparison is blocked.",
              ),
          AsyncResult.isSuccess(scheduleQuery) &&
            slate?.coverage === "verified" &&
            slate.fantasyGames.length === 0 &&
            h
              .p()
              .class("notice")
              .attr("role", "status")
              .children(
                `The verified slate on ${model.date} has no NBA fantasy games. There is no start decision to run.`,
              ),
          slate?.cutoff.kind === "scheduled" &&
            slate.cutoff.locked &&
            h
              .p()
              .class("notice error")
              .attr("role", "alert")
              .children(
                `The scheduled cutoff passed at ${slate.cutoff.firstTipoffUTC}. New comparisons are blocked; saved history remains available.`,
              ),
          model.status && h.p().attr("role", "status").children(model.status),
          model.error &&
            h.p().class("notice error").attr("role", "alert").children(model.error.message),
          h.button
            .class("primary-button")
            .disabled(!canRun)
            .on("click", RunMessage.Submitted())
            .children(running ? "Running comparison…" : "Run comparison"),
        );
      return h
        .main()
        .class("comparison-page")
        .children(
          header,
          inputs,
          model.saved &&
            h
              .p()
              .class("notice")
              .children(
                "Saved result: ",
                h
                  .a()
                  .attr("href", `/matchups/${model.saved.matchupId}/comparisons/${model.saved.id}`)
                  .children(
                    `${model.saved.decisionDate} · ${model.saved.snapshot.candidate.slot.type} ${model.saved.snapshot.candidate.slot.ordinal} · open immutable detail`,
                  ),
              ),
          model.saved && ComparisonEvidence(h, model.saved),
          historyPanel(
            h,
            AsyncResult.isSuccess(h.queries.history) ? h.queries.history.value : null,
            AsyncResult.isInitial(h.queries.history),
            AsyncResult.isFailure(h.queries.history),
            matchup.id,
            model.historyOffset,
            (offset) => RunMessage.ChangedHistoryPage({ offset }),
          ),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(
        GetMatchup.layer,
        GetDay.layer,
        GetSchedule.layer,
        GetComparisonHistory.layer,
        RunComparison.layer,
      ),
    ),
  );

const detailModel = Schema.Struct({
  record: Schema.NullOr(ComparisonRecordSchema),
  historyOffset: Schema.Number,
});

const DetailMessage = UiSchema.TaggedEnum({
  Loaded: { record: ComparisonRecordSchema },
  ChangedHistoryPage: { offset: Schema.Number },
});

const historyPanel = <M>(
  h: Html.H<M>,
  value: ComparisonList | null,
  loading: boolean,
  failed: boolean,
  id: string,
  offset: number,
  pageChange: (offset: number) => M,
) => {
  return h
    .section()
    .class("panel comparison-history")
    .children(
      h.h2().children("Saved comparison history"),
      h
        .p()
        .class("hint")
        .children("Saved results remain available after tipoff and use their frozen inputs."),
      loading
        ? h.p().attr("role", "status").children("Loading comparison history…")
        : failed
          ? h
              .p()
              .class("notice error")
              .attr("role", "alert")
              .children(
                "Comparison history could not be loaded. ",
                h.a().attr("href", "").children("Retry loading"),
              )
          : !value || value.comparisons.length === 0
            ? h.p().class("empty-state").children("No saved comparisons yet.")
            : h.div().children(
                h
                  .ul()
                  .class("comparison-history-list")
                  .children(
                    value.comparisons.map((comparison) => {
                      const leaders = comparison.ranking.filter(
                        (candidate) =>
                          candidate.expectedCategoryWins ===
                          comparison.ranking[0]?.expectedCategoryWins,
                      );
                      const leaderLabel = leaders
                        .map(
                          ({ playerId }) =>
                            comparison.candidates.find(
                              ({ nbaPlayerId }) => nbaPlayerId === playerId,
                            )?.displayName ?? `NBA ID ${playerId}`,
                        )
                        .join(" and ");
                      return h
                        .li()
                        .key(comparison.id)
                        .children(
                          h
                            .a()
                            .attr("href", `/matchups/${id}/comparisons/${comparison.id}`)
                            .children(
                              h
                                .strong()
                                .children(
                                  `${comparison.decisionDate} · ${comparison.slot.type} ${comparison.slot.ordinal}`,
                                ),
                              h
                                .span()
                                .children(
                                  `${comparison.candidates.map(({ displayName }) => displayName).join(" vs ")} · ${leaders.length > 1 ? `tied leaders: ${leaderLabel}` : `suggested: ${leaderLabel}`}`,
                                ),
                              h.span().children(`Saved ${comparison.createdAt}`),
                            ),
                        );
                    }),
                  ),
                (offset > 0 || value.hasMore) &&
                  h
                    .div()
                    .class("pagination")
                    .children(
                      h.button
                        .disabled(offset === 0)
                        .on("click", pageChange(Math.max(0, offset - comparisonPageSize)))
                        .children("Newer comparisons"),
                      h.button
                        .disabled(!value.hasMore)
                        .on("click", pageChange(offset + comparisonPageSize))
                        .children("Older comparisons"),
                    ),
              ),
    );
};

export const SavedComparisonPage = Html.component({
  name: "SavedComparisonPage",
  props: Schema.Struct({ id: Schema.String, comparisonId: Schema.String }),
  model: detailModel,
  message: DetailMessage,
  queries: {
    comparison: {
      query: GetComparison,
      args: ({ props, model }) =>
        model.record ? undefined : { id: props.id, comparisonId: props.comparisonId },
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? DetailMessage.Loaded({ record: result.value }) : undefined,
    },
    matchup: {
      query: GetMatchup,
      args: ({ props, model }) => (model.record ? { id: props.id } : undefined),
    },
    history: {
      query: GetComparisonHistory,
      args: ({ props, model }) => ({ id: props.id, offset: model.historyOffset }),
      dropPrevious: true,
    },
  },
})
  .make({
    init: () => ({ record: null, historyOffset: 0 }),
    update: {
      Loaded: ($, { record }) => $.evolve({ record }),
      ChangedHistoryPage: ($, { offset }) => $.evolve({ historyOffset: Math.max(0, offset) }),
    },
    view: (h, model) => {
      const result = h.queries.comparison;
      const record = model.record;
      if (!record) {
        return h.main().children(
          h
            .header()
            .class("page-header")
            .children(
              h.a().attr("href", `/matchups/${h.props.id}`).children("Back to matchup"),
              h.h1().children("Saved comparison"),
            ),
          AsyncResult.isFailure(result)
            ? h
                .p()
                .class("notice error")
                .attr("role", "alert")
                .children(
                  "Could not open this saved comparison. ",
                  h.a().attr("href", "").children("Retry loading"),
                )
            : h.p().attr("role", "status").children("Loading saved comparison…"),
        );
      }
      const matchupResult = h.queries.matchup;
      const currentMatchup = AsyncResult.isSuccess(matchupResult) ? matchupResult.value : null;
      return h
        .main()
        .class("comparison-page")
        .children(
          h
            .header()
            .class("page-header")
            .children(
              h.a().attr("href", `/matchups/${record.matchupId}`).children("Back to matchup"),
              h.p().class("eyebrow").children("Immutable saved result"),
              h.h1().children("Comparison detail"),
              h
                .p()
                .class("intro")
                .children(
                  `${record.decisionDate} · ${record.snapshot.candidate.slot.type} ${record.snapshot.candidate.slot.ordinal} · saved ${record.createdAt}`,
                ),
            ),
          currentMatchup && currentMatchup.revision !== record.matchupRevision
            ? h
                .p()
                .class("notice")
                .attr("role", "status")
                .children(
                  `The current matchup is version ${currentMatchup.revision}; this result uses the frozen version ${record.matchupRevision}.`,
                )
            : currentMatchup
              ? h
                  .p()
                  .class("notice")
                  .children(
                    `This comparison uses the current saved matchup version ${record.matchupRevision}.`,
                  )
              : AsyncResult.isFailure(matchupResult)
                ? h
                    .p()
                    .class("notice")
                    .children(
                      "The current matchup could not be checked. The saved snapshot and result remain available.",
                    )
                : h.p().attr("role", "status").children("Checking current matchup version…"),
          ComparisonEvidence(h, record),
          historyPanel(
            h,
            AsyncResult.isSuccess(h.queries.history) ? h.queries.history.value : null,
            AsyncResult.isInitial(h.queries.history),
            AsyncResult.isFailure(h.queries.history),
            record.matchupId,
            model.historyOffset,
            (offset) => DetailMessage.ChangedHistoryPage({ offset }),
          ),
        );
    },
  })
  .pipe(
    Component.provide(
      Layer.mergeAll(GetComparison.layer, GetMatchup.layer, GetComparisonHistory.layer),
    ),
  );
