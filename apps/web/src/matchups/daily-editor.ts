import {
  type AvailabilityStatus,
  AvailabilityStatusSchema,
  availabilityStatuses,
  type DailyLineup,
  DailyLineupSchema,
  type DayInputs,
  DayInputsSchema,
  isEligibleForSlot,
  type LineupChoice,
  LineupChoiceSchema,
  type LineupSide,
  lineupSides,
  MatchupDaySchema,
  type TeammatesSchema,
} from "@metis/contracts";
import { DateTime, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { UnsavedEdits } from "../unsaved-edits";
import { SaveFailure } from "./api";
import { dayPath, GetDay, GetTeammates, hasChanges, SaveDay } from "./daily-api";

const Model = Schema.Struct({
  saved: Schema.NullOr(DailyLineupSchema),
  draft: DayInputsSchema,
  teammateOf: Schema.NullOr(Schema.Number),
  status: Schema.NullOr(Schema.String),
  error: Schema.NullOr(SaveFailure),
});
const Player = Schema.Struct({
  nbaPlayerId: Schema.Number,
  displayName: Schema.String,
  teamId: Schema.NullOr(Schema.Number),
});
const Message = UiSchema.TaggedEnum({
  Loaded: { day: DailyLineupSchema },
  ChoseSlot: { choice: LineupChoiceSchema },
  ChoseStatus: { player: Player, status: Schema.NullOr(AvailabilityStatusSchema) },
  ChoseTeam: { playerId: Schema.NullOr(Schema.Number) },
  Submitted: {},
  Saved: { day: DailyLineupSchema, submitted: DayInputsSchema },
  Failed: { error: SaveFailure },
});
type View = Html.H<typeof Message.Type>;

const dates = (h: View, { matchup, date }: DailyLineup) => {
  const current = DateTime.makeUnsafe(`${date}T00:00:00Z`);
  const links = [];
  // Keep long matchups bounded while showing a whole normal matchup week.
  for (let days = -6; days <= 6; days++) {
    const day = DateTime.formatIsoDateUtc(DateTime.add(current, { days }));
    if (day < matchup.startDate || day > matchup.endDate) continue;
    links.push(
      h
        .a()
        .attrs({
          href: dayPath(matchup.id, day),
          "aria-current": day === date ? "date" : "false",
          "aria-label": day,
        })
        .children(day.slice(5)),
    );
  }
  return h
    .nav()
    .class("matchup-links slate-dates")
    .attr("aria-label", "NBA slate dates")
    .children(links);
};

type Option = {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly choose?: () => typeof Message.Type;
};
const select = (h: View, label: string, current: string, options: readonly Option[]) =>
  h
    .select()
    .attr("aria-label", label)
    .value(current)
    .on("change", ({ value }) => options.find((option) => option.value === value)?.choose?.())
    .children(
      options.map(({ value, label, disabled }) =>
        h.option().key(value).attr("value", value).disabled(!!disabled).children(label),
      ),
    );

const choiceValue = (choice: LineupChoice) =>
  choice.state === "assigned" ? String(choice.nbaPlayerId) : choice.state;

const lineup = (h: View, side: LineupSide, saved: DailyLineup, draft: DayInputs) => {
  const { template, opponentRoster } = saved.matchup;
  const roster = side === "user" ? template.rosterPlayers : opponentRoster;
  const team = side === "user" ? "Your" : "Opponent";
  const starters = new Map<number, string>();
  const fields = draft.slots.flatMap((choice, index) => {
    if (choice.side !== side) return [];
    const slot = template.scoringSlots.find(({ id }) => id === choice.slotId);
    const original = saved.slots[index];
    if (!slot || !original) return [];
    const label = `${slot.type} ${slot.ordinal}`;
    if (choice.state === "assigned") starters.set(choice.nbaPlayerId, label);
    return [{ choice, original, slot, label }];
  });
  return h
    .section()
    .class("panel")
    .children(
      h
        .div()
        .children(
          h.h2().children(`${team} lineup`),
          !roster.length && h.p().class("hint").children("No players on this roster."),
        ),
      fields.map(({ choice, original, slot, label }) => {
        const slotId = slot.id;
        const options: Option[] = [
          {
            value: "unset",
            label: "Unset · may project",
            choose: () => Message.ChoseSlot({ choice: { side, slotId, state: "unset" } }),
          },
          {
            value: "empty",
            label: "Keep empty",
            choose: () => Message.ChoseSlot({ choice: { side, slotId, state: "empty" } }),
          },
        ];
        for (const player of roster) {
          if (!isEligibleForSlot(player, slot.type)) continue;
          const { nbaPlayerId, displayName } = player;
          const assigned = starters.get(nbaPlayerId);
          const taken = assigned !== undefined && assigned !== label;
          options.push({
            value: String(nbaPlayerId),
            label: `${displayName} · ${player.positions.join("/")}${taken ? ` · in ${assigned}` : ""}`,
            disabled: taken,
            choose: () =>
              Message.ChoseSlot({ choice: { side, slotId, state: "assigned", nbaPlayerId } }),
          });
        }
        const conflict =
          side === "opponent" &&
          saved.matchup.starterConflicts.find(
            (row) => row.date === saved.date && row.slotId === slotId,
          );
        if (conflict) {
          const name = roster.find(
            (player) => player.nbaPlayerId === conflict.nbaPlayerId,
          )?.displayName;
          options.push({
            value: String(conflict.nbaPlayerId),
            label: `${name ?? `NBA ID ${conflict.nbaPlayerId}`} · ${conflict.reason}`,
            disabled: true,
          });
        }
        const changed = choiceValue(choice) !== choiceValue(original);
        return h
          .div()
          .key(String(slotId))
          .class("daily-field")
          .children(
            h.strong().children(label),
            select(h, `${team} ${label}`, choiceValue(choice), options),
            conflict &&
              !changed &&
              h
                .span()
                .class("error-text")
                .attr("role", "alert")
                .children(
                  "This starter is no longer eligible. Change the slot or correct the opponent roster.",
                ),
            changed &&
              h
                .span()
                .class("hint")
                .children(
                  `Saved: ${options.find((option) => option.value === choiceValue(original))?.label}`,
                ),
          );
      }),
    );
};

const statusLabels = {
  expected: "Expected to play",
  out: "Out",
  questionable: "Questionable",
} satisfies Record<AvailabilityStatus, string>;

const availabilityFields = (
  h: View,
  saved: DailyLineup,
  draft: DayInputs,
  teammates: typeof TeammatesSchema.Type | null,
) => {
  const { template, opponentRoster } = saved.matchup;
  const roster = new Map(
    [...template.rosterPlayers, ...opponentRoster].map((p) => [p.nbaPlayerId, p]),
  );
  const others = new Map<number, typeof Player.Type>();
  for (const player of [...saved.availability, ...draft.availability]) {
    if (!roster.has(player.nbaPlayerId)) others.set(player.nbaPlayerId, player);
  }
  if (teammates) {
    for (const player of teammates.players) {
      others.set(player.nbaPlayerId, { ...player, teamId: teammates.teamId });
    }
  }
  const field = (player: typeof Player.Type) => {
    const { nbaPlayerId, displayName } = player;
    const current = draft.availability.find((row) => row.nbaPlayerId === nbaPlayerId)?.status;
    const original = saved.availability.find((row) => row.nbaPlayerId === nbaPlayerId)?.status;
    const removed = !roster.has(nbaPlayerId) && player.teamId === null;
    return h
      .div()
      .key(String(nbaPlayerId))
      .class("daily-field")
      .children(
        h.strong().children(displayName),
        select(h, `${displayName} availability`, current ?? "default", [
          {
            value: "default",
            label: "Default",
            choose: () => Message.ChoseStatus({ player, status: null }),
          },
          ...availabilityStatuses.map((status) => ({
            value: status,
            label: statusLabels[status],
            disabled: removed,
            choose: () => Message.ChoseStatus({ player, status }),
          })),
        ]),
        removed &&
          h.span().class("hint").children("Removed from the roster. Choose Default to clear."),
        original !== current &&
          h
            .span()
            .class("hint")
            .children(`Saved: ${original ? statusLabels[original] : "Default"}`),
      );
  };
  return {
    roster: h
      .div()
      .class("daily-grid")
      .children(
        lineupSides.map((side) => {
          const players = side === "user" ? template.rosterPlayers : opponentRoster;
          return h.div().children(
            h.h3().children(side === "user" ? "Your roster" : "Opponent roster"),
            !players.length && h.p().class("hint").children("No players on this roster."),
            players.map(({ nbaPlayerId, displayName }) =>
              field({ nbaPlayerId, displayName, teamId: null }),
            ),
          );
        }),
      ),
    teammates: h.div().class("daily-grid").children(Array.from(others.values(), field)),
    anchors: Array.from(roster.values(), ({ nbaPlayerId, displayName }) => ({
      value: String(nbaPlayerId),
      label: `${displayName} · ${nbaPlayerId}`,
      choose: () => Message.ChoseTeam({ playerId: nbaPlayerId }),
    })),
  };
};

const inputs = ({ slots, availability }: DayInputs) => ({ slots, availability });
const sameInputs = Schema.toEquivalence(DayInputsSchema);

export const DailyEditor = Html.component({
  name: "DailyEditor",
  props: MatchupDaySchema,
  model: Model,
  message: Message,
  queries: {
    day: {
      query: GetDay,
      args: ({ props, model }) => (model.saved ? undefined : props),
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? Message.Loaded({ day: result.value }) : undefined,
    },
    teammates: {
      query: GetTeammates,
      args: ({ props, model }) =>
        model.teammateOf === null ? undefined : { ...props, playerId: model.teammateOf },
      dropPrevious: true,
    },
  },
})
  .make({
    init: () => ({
      saved: null,
      draft: { slots: [], availability: [] },
      teammateOf: null,
      status: null,
      error: null,
    }),
    update: {
      Loaded: ($, { day }) => $.evolve({ saved: day, draft: inputs(day) }),
      ChoseSlot: ($, { choice }) => {
        const { draft } = $.model;
        const slots = draft.slots.map((slot) =>
          slot.side === choice.side && slot.slotId === choice.slotId ? choice : slot,
        );
        return $.evolve({ draft: { ...draft, slots }, status: null, error: null });
      },
      ChoseStatus: ($, { player, status }) => {
        const { draft } = $.model;
        const availability = draft.availability.filter(
          (row) => row.nbaPlayerId !== player.nbaPlayerId,
        );
        if (status !== null) availability.push({ ...player, status });
        return $.evolve({ draft: { ...draft, availability }, status: null, error: null });
      },
      ChoseTeam: ($, { playerId }) => $.evolve({ teammateOf: playerId }),
      Submitted: ($) => {
        const { saved, draft } = $.model;
        if (!saved || !hasChanges(saved, draft)) return $.model;
        return $.evolve({ status: null, error: null }).run(
          SaveDay.make({ saved, draft }).pipe(
            Command.match({
              onSuccess: (day) => Message.Saved({ day, submitted: draft }),
              onFailure: (error) => Message.Failed({ error }),
            }),
          ),
        );
      },
      Saved: ($, { day, submitted }) => {
        const draft = sameInputs(submitted, $.model.draft) ? inputs(day) : $.model.draft;
        return $.evolve({
          saved: day,
          draft,
          status: hasChanges(day, draft)
            ? "Day saved. Newer edits are still unsaved."
            : "Day saved.",
          error: null,
        });
      },
      Failed: ($, { error }) => $.evolve({ error }),
    },
    view: (h, model) => {
      const { saved, draft, teammateOf, error } = model;
      const { id, date } = h.props;
      const header = h
        .header()
        .class("page-header")
        .children(
          h.a().attr("href", `/matchups/${id}`).children("Back to matchup"),
          h.a().attr("href", `/matchups/${id}/compare/${date}`).children("Compare starters"),
          h.h1().children("Daily lineups"),
        );
      if (!saved) {
        return h
          .main()
          .children(
            header,
            AsyncResult.isFailure(h.queries.day)
              ? h
                  .p()
                  .class("notice error")
                  .attr("role", "alert")
                  .children(
                    "Could not open this slate. ",
                    h.a().attr("href", "").children("Retry loading"),
                  )
              : h.p().attr("role", "status").children("Loading daily inputs…"),
          );
      }
      const saving = h.isRunning(SaveDay);
      const changed = hasChanges(saved, draft);
      const team = h.queries.teammates;
      const fields = availabilityFields(
        h,
        saved,
        draft,
        AsyncResult.isSuccess(team) ? team.value : null,
      );
      return h
        .main()
        .class("matchup-editor")
        .children(
          header,
          h
            .p()
            .class("notice slate-context")
            .children(
              h.strong().children(`NBA slate ${date}`),
              h.span().children(`Matchup ${saved.matchup.startDate} – ${saved.matchup.endDate}`),
            ),
          dates(h, saved),
          h
            .nav()
            .class("matchup-links")
            .attr("aria-label", "Daily inputs")
            .children(
              h.a().attr("href", "#availability").children("Availability"),
              h.a().attr("href", "#save").children("Save options"),
            ),
          h
            .p()
            .class("hint")
            .children(
              "Metis can project unset slots. Choose “Keep empty” to leave a slot open. To move a starter, clear their current slot first.",
            ),
          h
            .div()
            .class("daily-grid")
            .style({ "--lineup-rows": String(saved.matchup.template.scoringSlots.length + 1) })
            .children(lineupSides.map((side) => lineup(h, side, saved, draft))),
          h
            .section()
            .id("availability")
            .class("panel")
            .children(
              h.h2().children("Availability"),
              h
                .p()
                .class("hint")
                .children(
                  `Overrides apply only to ${date}. Choose Default to remove one. By default, scheduled players are expected to play.`,
                ),
              fields.roster,
              h.h3().children("NBA teammates"),
              h
                .p()
                .class("hint")
                .children(
                  "Teammate statuses are recorded for later models. They do not change role estimates.",
                ),
              h
                .label()
                .class("search-field")
                .children(
                  "Show teammates of",
                  select(h, "Show teammates of", String(teammateOf ?? ""), [
                    {
                      value: "",
                      label: "Choose a roster player",
                      choose: () => Message.ChoseTeam({ playerId: null }),
                    },
                    ...fields.anchors,
                  ]),
                ),
              teammateOf !== null &&
                AsyncResult.match(team, {
                  onInitial: () => h.p().attr("role", "status").children("Loading teammates…"),
                  onFailure: () =>
                    h
                      .p()
                      .attr("role", "alert")
                      .children("Teammate lookup failed. Select the player again to retry."),
                  onSuccess: ({ value }) =>
                    h
                      .p()
                      .class("hint")
                      .children(
                        !value.teamId
                          ? "No current NBA team found for this player."
                          : value.players.length
                            ? `${value.teamAbbreviation ?? `Team ${value.teamId}`} · ${value.players.length} teammates available.`
                            : "No additional teammates found.",
                      ),
                }),
              fields.teammates,
            ),
          h
            .section()
            .id("save")
            .class("save-panel")
            .children(
              h.div().children(
                h
                  .p()
                  .class("muted")
                  .children(
                    `Last confirmed: ${date} · Version ${saved.matchup.revision} · ${saved.slots.filter((slot) => slot.state === "assigned").length} starters · ${saved.availability.length} overrides`,
                  ),
                changed && UnsavedEdits(h),
                (saving || model.status) &&
                  h
                    .p()
                    .attr("role", "status")
                    .children(saving ? "Saving day…" : model.status),
                error &&
                  h
                    .p()
                    .class("error-text")
                    .attr("role", "alert")
                    .children(
                      error.message,
                      error.openLatest &&
                        h
                          .a()
                          .attrs({ href: dayPath(id, date), target: "_blank", rel: "noopener" })
                          .children(" Open latest in a new tab"),
                    ),
              ),
              h.button
                .class("primary-button")
                .disabled(saving || !changed)
                .on("click", Message.Submitted())
                .children(saving ? "Saving…" : "Save day"),
            ),
        );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(GetDay.layer, GetTeammates.layer, SaveDay.layer)));
