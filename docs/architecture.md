# Metis v1 architecture

Metis answers one replayable question: given what was known before the first NBA tipoff, which
eligible player should start in one Yahoo lineup slot? The browser, saved comparisons, and
historical evaluation use the same decision logic. The [v1 tracking issue][v1] defines product scope
and links the delivery work.

## Functional core, Effect shell

Keep one Node.js/TypeScript API and the existing Vite browser app. Organize API modules by feature:
league setup, matchups, and comparisons. Put lineup eligibility and assignment, forecasting,
simulation, and scoring in ordinary TypeScript functions that take validated data and explicit
simulation settings. Keep a small forecasting seam so the benchmark, sampler, and later models
reuse the same lineup rules and category scorer.

Hono handles HTTP; Effect composes validation, the NBA client, clock, and persistence. Wire runtime
dependencies through Layers. Use typed failures for conditions callers can act on. The NBA adapter
owns upstream payloads and normalizes them before the core sees them. Share Effect schemas for API
contracts the browser and server both use. Version saved snapshot schemas independently of those
contracts. SQLite access stays in the Effect persistence service, with Drizzle and checked-in
migrations.

## Admit, freeze, evaluate, save

1. Resolve a completed request key before checking the current matchup revision, cutoff, or NBA
   data. Return the saved result for the same request, or a conflict for a key reused with different
   inputs. For a new request, load a coherent set of inputs at the expected matchup revision.
2. Verify that the decision date is within the matchup and that actuals include totals through the
   immediately preceding date on the NBA slate calendar, even if that date had no games. Establish
   the cutoff before gathering the remaining NBA evidence. Use the NBA's listed slate date for game
   assignment and the UTC timestamp of the first league-wide scheduled tipoff for the cutoff.
   Determine which games count for fantasy projection separately.
3. Reuse schedule and history across alternatives. Bound NBA concurrency and retries. At freeze
   time, request the schedule from the NBA proxy again. In v1, a valid proxy response is
   authoritative even if served from cache, which can miss a late change that moves tipoff earlier.
   If the response cannot establish the slate and cutoff, block the run. If it changes projection
   inputs, reconcile the evidence and lineup plans before freezing; block the run if reconciliation
   cannot finish before the cutoff. Use that schedule for both admission and evaluation. Check the
   clock at freeze time: at or after the listed scheduled tipoff, the comparison is locked even
   if the game is delayed. A run frozen before the cutoff may finish afterward.
4. Freeze the matchup revision, decision time and cutoff, matchup dates and rules, both rosters and
   NBA team assignments, schedule, actual totals and their totals-through date, eligible game logs
   through the preceding NBA date, lineups, candidate slot and players, and dated availability
   scenarios. Record the snapshot schema version, model and scoring versions, seed, and trial count.
5. Evaluate the frozen inputs and save the snapshot and result atomically. Keep network calls and
   simulation outside the SQLite write transaction. Start with one request/response workflow and
   measure its latency before adding a worker or job infrastructure.

A verified empty slate means there is no same-day start decision. A confirmed team off day or
manual `out` means zero production. An unverified schedule or missing team or history needed for a
projection blocks the run with a reason.

**Open** reads the original snapshot and result. **Replay** recomputes the result from that
snapshot with the saved versions and settings, without fetching mutable inputs. **Evaluate** can
run a different model against the same frozen pregame evidence. Keep postgame observations
separate from the decision snapshot.

## One change per alternative

Honor assigned starters and explicitly empty slots. Fill unset slots for both sides together:
maximize legal starts, then use a transparent season-average 9-cat score and stable tiebreaker.
Do not use a player who is out or has a confirmed off day to fill an unset slot that can be filled
with a playing starter. Compare two or three distinct, rostered, Yahoo-eligible candidates for the
selected slot. Reject a candidate already assigned to another scoring slot that day. Reserve all
candidates from the other automatic assignments on that day only. Reuse the assignments outside
the selected slot across candidates and scenarios.

[`planLineups`](../apps/api/src/comparisons/lineup-service.ts) reads both sides at the requested
matchup revision from the decision date through matchup end. It returns `fixed` starts labeled
`manual` or `projected` and a separate `candidates` list for the selected user slot. Each start
includes its slot, listed date, NBA player ID and scheduled fantasy game IDs. Dated overrides
remain separate, so a saved starter who is out keeps their assignment and contributes zero.

For automatic starts, use one season-average line per distinct player with history on either
roster, through the day before the decision. For FG% and FT%, pool the per-game makes and
attempts to get a reference rate. Each player's contribution is `makes − rate × attempts`.
Negate turnovers and use the other six per-game counts directly. Sum the nine population
z-scores, giving zero weight to categories with no variation. Missing team or history for a
potential starter blocks planning; an eligible player cannot lose an open slot by default
because their data is missing.

On each side and date, consider scheduled players in descending score order, breaking ties by
lower NBA player ID. Try open eligible slots in slot ID order, moving earlier starters to
other eligible slots if needed to fit another player. This maximizes starts first, then the
sum of their scores, including when filling the last slot requires a negative score.

Use two season-to-date reference methods:

- **Season-average point benchmark:** Aggregate each player's historical per-game averages into
  one projected matchup outcome. Use those averages for lineup projection and retain the
  deterministic outcome as a benchmark.
- **Unweighted historical sampler:** For v1 decision odds, sample complete eligible historical stat
  lines uniformly. The lines preserve relationships within a player's production and retain the
  season averages in expectation. In each scenario and trial, draw each `(NBA player ID, game ID)`
  once and reuse that outcome for every alternative that includes it.

Use the all-questionables-play scenario as a labeled reference. In each alternative scenario, assume
one relevant questionable fantasy player sits on a specific slate date and keep the other
assumptions fixed. Save teammate availability overrides for later models that can use them to
adjust projections. Report which scenarios change the recommendation and explain that the
scenarios have no assigned probabilities and cover individual absences.

Calculate FG% and FT% from combined makes and attempts before rounding. In either shooting category,
two sides with zero attempts tie; a side with attempts wins against one without. Reward fewer
turnovers and count a tie as half a category win. Rank by expected category wins and show tied
leaders. Report matchup win odds (`P(categories won > categories lost)`) and the chance of winning
at least five categories as distinct secondary measures.

### Replaying the baselines

[`simulateComparison` and `seasonAverageBenchmark`](../apps/api/src/comparisons/simulation.ts)
take the same validated assignments. Supply all fixed starts on both sides, then the two or three
choices for the user's decision slot separately. An empty list of game IDs means a confirmed off
day. Preserve the order of each player's eligible history rows in the snapshot.

`uniform-whole-game-v1` uses an unsigned 32-bit seed and `pure-rand` 8.4.2's Mersenne Twister
and uniform integer sampler. Each trial draws with replacement in ascending player ID, then
string game ID order. The sit scenarios reuse that trial's draws so only the specified absence
changes. A change in the set of leaders includes entering or leaving a tie. `season-average-v1`
scores a single outcome using exact fractional averages; its zeroes and ones indicate the
outcome of that benchmark. Both use the `nine-category-v1` scorer.

Every pair reports the lower player ID minus the higher, even if the ranking changes. The sample
standard deviation measures trial-to-trial variation; dividing it by the square root of the trial
count gives the standard error of the estimated gap. Projection summaries exclude actuals and
count only defined values for each shooting ratio. The mean is `null` with no defined trials;
the sample standard deviation is `null` with fewer than two.

## Make the result explain itself

See [UI design principles](ui-design.md) for the browser experience requirements.

Lead with the recommended starter or tied leaders, the gap in expected category wins, and what
could change the recommendation. Return category contributions from the scorer: the difference in
`P(win) + 0.5 × P(tie)` for each category adds up to the headline gap. Distinguish sampling error in
that paired estimate from outcome variability and from uncertainty about whether a player will
play. Put the full category table and projected lineups underneath.

Use Effect UI Queries for reads and Commands for saves and explicit comparison runs. Preserve
edits on failure, show actionable blocking states, and identify which saved inputs a result used
after the live matchup has been edited.

## Correctness and model evaluation

- **Core tests:** Hand-check shooting, turnovers, ties, and rank explanations. Use `fast-check` for
  invariants such as stable results when candidates are reordered and equal shared player-game
  outcomes across alternatives. Generate valid domain inputs for scoring properties; fuzz malformed
  inputs and reordered headers at the NBA boundary. Keep the seed and shrunk counterexample for
  failed properties.
- **Integration tests:** Use recorded NBA responses, an injectable clock, and isolated SQLite with
  real migrations. Cover one browser workflow that saves a result, edits the matchup, and reopens
  the original. Keep required CI offline and reproducible; run larger randomized sweeps separately.
- **Historical evaluation:** Use saved pre-tipoff snapshots as the primary fixtures. Require
  independently dated pregame evidence for hand-built fixtures. Evaluate alternatives on common
  realized outcomes and exclude a fixture if any required realized outcome is unknown. Score
  decisions in realized category wins and report wins left on the table relative to the best
  realized alternative. Report paired uplift, uncertainty, eligible fixture counts, and exclusions.
  Keep NBA production forecast scores and category-odds calibration separate from decision quality.
  Use the point benchmark as a deterministic reference and the unweighted sampler as the
  probability comparator and v1 recommendation model. Promote a richer model only when the
  precommitted chronological holdout supports an improvement in paired realized category wins
  over the unweighted sampler.

[v1]: https://github.com/Jr-14/metis/issues/1
