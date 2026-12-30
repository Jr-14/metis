import {
  getScoringSlotCounts,
  type LeagueTemplate,
  LeagueTemplateSchema,
  type Matchup,
  MatchupIdSchema,
  MatchupSchema,
  type Stat,
  scoringSlotTypes,
  statKeys,
} from "@metis/contracts";
import { Layer, Record, Result, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetLeagueSetup } from "../api";
import { RosterDraftSchema, RosterEditor } from "../roster-editor";
import { UnsavedEdits } from "../unsaved-edits";
import { GetMatchup, SaveFailure, SaveMatchup } from "./api";
import { dayPath } from "./daily-api";
import {
  blankTotals,
  FormSchema,
  formFromMatchup,
  parseForm,
  StatSchema,
  statLabels,
} from "./form";

const Model = Schema.Struct({
  preview: Schema.NullOr(LeagueTemplateSchema),
  saved: Schema.NullOr(MatchupSchema),
  form: FormSchema,
  edits: Schema.Number,
  confirmedEdits: Schema.Number,
  status: Schema.NullOr(Schema.String),
  error: Schema.NullOr(SaveFailure),
});

const Message = UiSchema.TaggedEnum({
  LoadedSetup: { template: LeagueTemplateSchema },
  LoadedMatchup: { matchup: MatchupSchema },
  ChangedDate: {
    field: Schema.Literals(["startDate", "endDate", "throughDate"]),
    value: Schema.String,
  },
  ChangedRoster: { players: RosterDraftSchema },
  ChangedStat: {
    side: Schema.Literals(["user", "opponent"]),
    key: StatSchema,
    value: Schema.String,
  },
  FilledBlanks: {},
  ClearedTotals: {},
  Submitted: {},
  Saved: { matchup: MatchupSchema, edits: Schema.Number },
  Failed: { error: SaveFailure },
});

const edit = (model: typeof Model.Type, fields: Partial<typeof FormSchema.Type>) => ({
  form: { ...model.form, ...fields },
  edits: model.edits + 1,
  status: null,
  error: null,
});

const LeagueCopy = <M>(h: Html.H<M>, template: LeagueTemplate, creating: boolean) => {
  const counts = getScoringSlotCounts(template);
  return h
    .section()
    .class("panel league-copy")
    .children(
      h.h2().children(creating ? "Saved Yahoo setup" : "Your fixed lineup rules and roster"),
      h
        .p()
        .class("hint")
        .children(
          creating
            ? "Creating a matchup copies the saved rules and roster. The dates and your copy stay fixed."
            : "Later changes to league setup apply only to new matchups.",
        ),
      h
        .p()
        .class("slot-summary")
        .children(
          scoringSlotTypes
            .filter((type) => counts[type] > 0)
            .map((type) => h.span().children(`${type} × ${counts[type]}`)),
          h.span().children(`Bench × ${template.benchCount}`),
          h.span().children(`IL × ${template.injuredListCount}`),
        ),
      template.rosterPlayers.length === 0
        ? h.p().class("notice").children("Your saved roster is empty.")
        : h
            .ul()
            .class("fixed-roster")
            .attr("aria-label", "Your roster")
            .children(
              template.rosterPlayers.map(({ nbaPlayerId, displayName, positions }) =>
                h
                  .li()
                  .key(String(nbaPlayerId))
                  .children(displayName, h.span().children(positions.join(" / "))),
              ),
            ),
    );
};

const StarterWarnings = <M>(h: Html.H<M>, matchup: Matchup) =>
  matchup.starterConflicts.length > 0 &&
  h
    .div()
    .class("notice error")
    .attr("role", "alert")
    .children(
      h.strong().children("Correct these opponent starters before a new comparison:"),
      h.ul().children(
        matchup.starterConflicts.map(({ date, slotId, nbaPlayerId, reason }) => {
          const slot = matchup.template.scoringSlots.find(({ id }) => id === slotId);
          const name = matchup.opponentRoster.find(
            (player) => player.nbaPlayerId === nbaPlayerId,
          )?.displayName;
          const label = slot ? `${slot.type} ${slot.ordinal}` : `Slot ${slotId}`;
          return h
            .li()
            .children(
              `${date} · ${label} · ${name ?? `NBA ID ${nbaPlayerId}`} ${
                reason === "removed" ? "is no longer on the roster." : "is no longer eligible."
              } `,
              h.a().attr("href", dayPath(matchup.id, date)).children(`Correct ${label} on ${date}`),
            );
        }),
      ),
    );

const Totals = (h: Html.H<typeof Message.Type>, form: typeof FormSchema.Type) => {
  const countInput = (key: Stat, side: "user" | "opponent") =>
    h.td().children(
      h.input
        .attrs({
          type: "text",
          inputmode: "numeric",
          autocomplete: "off",
          "aria-label": `${side === "user" ? "Your" : "Opponent"} ${statLabels[key]}`,
        })
        .value(form[side][key])
        .on("input", ({ value }) => Message.ChangedStat({ key, side, value })),
    );
  return h
    .section()
    .attrs({ id: "totals", tabindex: "-1" })
    .class("panel")
    .children(
      h.p().class("section-kicker").children("02 · Actuals"),
      h.h2().children("Cumulative totals"),
      h
        .p()
        .class("hint")
        .children(
          "For a comparison, enter both teams’ totals through the previous NBA date. Leave all fields blank to save without totals.",
        ),
      h
        .label()
        .class("count-field")
        .children(
          "Totals through",
          h.input
            .attr("type", "date")
            .value(form.throughDate)
            .on("input", ({ value }) => Message.ChangedDate({ field: "throughDate", value })),
        ),
      h
        .table()
        .class("totals")
        .attr("aria-label", "Cumulative totals")
        .children(
          h
            .thead()
            .children(
              h
                .tr()
                .children(
                  h.th().attr("scope", "col").children("Stat"),
                  h.th().attr("scope", "col").children("You"),
                  h.th().attr("scope", "col").children("Opponent"),
                ),
            ),
          h
            .tbody()
            .children(
              statKeys.map((key) =>
                h
                  .tr()
                  .key(key)
                  .children(
                    h.th().attr("scope", "row").children(statLabels[key]),
                    countInput(key, "user"),
                    countInput(key, "opponent"),
                  ),
              ),
            ),
        ),
      h
        .div()
        .class("totals-actions")
        .children(
          h.button
            .attr("type", "button")
            .on("click", Message.FilledBlanks())
            .children("Fill blanks with 0"),
          h.button
            .attr("type", "button")
            .class("quiet-button")
            .on("click", Message.ClearedTotals())
            .children("Clear totals"),
        ),
    );
};

export const MatchupEditor = Html.component({
  name: "MatchupEditor",
  props: Schema.Struct({ id: MatchupIdSchema, creating: Schema.Boolean }),
  model: Model,
  message: Message,
  queries: {
    setup: {
      query: GetLeagueSetup,
      args: ({ props, model }) =>
        props.creating && !model.preview && !model.saved ? {} : undefined,
      onChange: (result) =>
        AsyncResult.isSuccess(result) && result.value.template
          ? Message.LoadedSetup({ template: result.value.template })
          : undefined,
    },
    matchup: {
      query: GetMatchup,
      args: ({ props, model }) => (!props.creating && !model.saved ? { id: props.id } : undefined),
      onChange: (result) =>
        AsyncResult.isSuccess(result)
          ? Message.LoadedMatchup({ matchup: result.value })
          : undefined,
    },
  },
})
  .make({
    init: () => ({
      preview: null,
      saved: null,
      form: formFromMatchup(null),
      edits: 0,
      confirmedEdits: 0,
      status: null,
      error: null,
    }),
    update: {
      LoadedSetup: ($, { template }) => $.evolve({ preview: template }),
      LoadedMatchup: ($, { matchup }) =>
        $.evolve({ saved: matchup, form: formFromMatchup(matchup) }),
      ChangedDate: ($, { field, value }) => $.evolve(edit($.model, { [field]: value })),
      ChangedRoster: ($, { players }) => $.evolve(edit($.model, { opponentRoster: players })),
      ChangedStat: ($, { key, side, value }) =>
        $.evolve(
          edit($.model, {
            [side]: { ...$.model.form[side], [key]: value },
          }),
        ),
      FilledBlanks: ($) =>
        $.evolve(
          edit($.model, {
            user: Record.map($.model.form.user, (value) => value || "0"),
            opponent: Record.map($.model.form.opponent, (value) => value || "0"),
          }),
        ),
      ClearedTotals: ($) => $.evolve(edit($.model, blankTotals)),
      Submitted: ($) => {
        const { form, edits, saved } = $.model;
        const parsed = parseForm(form);
        if (Result.isFailure(parsed)) {
          return $.evolve({
            error: { message: parsed.failure.message, openLatest: false },
            status: null,
          });
        }
        return $.evolve({ status: "Saving matchup…", error: null }).run(
          SaveMatchup.make({
            id: $.props.id,
            revision: saved?.revision ?? 0,
            draft: parsed.success,
          }).pipe(
            Command.match({
              onSuccess: (matchup) => Message.Saved({ matchup, edits }),
              onFailure: (error) => Message.Failed({ error }),
            }),
          ),
        );
      },
      Saved: ($, { matchup, edits }) => {
        const current = edits === $.model.edits;
        return $.evolve({
          saved: matchup,
          preview: null,
          confirmedEdits: edits,
          form: current ? formFromMatchup(matchup) : $.model.form,
          status: current ? "Matchup saved." : "Matchup saved. Newer edits are still unsaved.",
          error: null,
        });
      },
      Failed: ($, { error }) => $.evolve({ error, status: null }),
    },
    view: (h, model) => {
      const { saved, form } = model;
      const template = saved?.template ?? model.preview;
      const saving = h.isRunning(SaveMatchup);
      const header = h
        .header()
        .class("page-header")
        .children(
          h.p().class("eyebrow").children("Metis · Yahoo 9-cat"),
          h.h1().children(saved || !h.props.creating ? "Matchup" : "New matchup"),
        );
      if (!template) {
        const setup = h.queries.setup;
        const load = h.props.creating ? setup : h.queries.matchup;
        return h
          .main()
          .children(
            header,
            AsyncResult.isFailure(load)
              ? h
                  .p()
                  .class("notice error")
                  .attr("role", "alert")
                  .children(
                    "Could not load the saved inputs. ",
                    h.a().attr("href", "").children("Retry loading"),
                  )
              : AsyncResult.isSuccess(setup) && !setup.value.template
                ? h
                    .p()
                    .class("notice")
                    .children(
                      "First, ",
                      h.a().attr("href", "/").children("save your Yahoo league setup"),
                      ".",
                    )
                : h.p().attr("role", "status").children("Loading inputs…"),
          );
      }
      const dateInput = (field: "startDate" | "endDate", label: string) =>
        h
          .label()
          .class("count-field")
          .children(
            label,
            h.input
              .attr("type", "date")
              .disabled(saving)
              .value(form[field])
              .on("input", ({ value }) => Message.ChangedDate({ field, value })),
          );
      return h
        .main()
        .class("matchup-editor")
        .children(
          header,
          saved
            ? h
                .p()
                .class("notice")
                .children(`${saved.startDate} – ${saved.endDate} · Saved version ${saved.revision}`)
            : h
                .section()
                .class("panel")
                .children(
                  h.h2().children("Matchup dates"),
                  h
                    .p()
                    .class("hint")
                    .children("Include the first and last NBA dates of the matchup."),
                  h
                    .div()
                    .class("capacity-grid")
                    .children(
                      dateInput("startDate", "Start date"),
                      dateInput("endDate", "End date"),
                    ),
                ),
          h
            .nav()
            .attr("aria-label", "Jump to matchup inputs")
            .class("matchup-links")
            .children(
              saved &&
                h
                  .a()
                  .attr("href", dayPath(saved.id, saved.startDate))
                  .children("Daily lineups & availability"),
              saved &&
                h
                  .a()
                  .attr("href", `/matchups/${saved.id}/compare/${saved.startDate}`)
                  .children("Compare starters"),
              h.a().attr("href", "#opponent").children("Opponent"),
              h.a().attr("href", "#totals").children("Totals"),
              h.a().attr("href", "#save").children("Save options"),
            ),
          LeagueCopy(h, template, !saved),
          h
            .div()
            .class("matchup-inputs")
            .children(
              h
                .section()
                .attrs({ id: "opponent", tabindex: "-1" })
                .class("panel")
                .children(
                  h.p().class("section-kicker").children("01 · Opponent"),
                  h.h2().children("Opponent roster"),
                  h.p().class("hint").children("Select each player’s Yahoo positions manually."),
                  saved && StarterWarnings(h, saved),
                  RosterEditor(h, {
                    props: { players: form.opponentRoster, date: form.startDate },
                    onEmit: { ChangedRoster: ({ players }) => Message.ChangedRoster({ players }) },
                  }),
                ),
              Totals(h, form),
            ),
          h
            .section()
            .attrs({ id: "save", tabindex: "-1" })
            .class("save-panel")
            .children(
              h.div().children(
                h
                  .p()
                  .class("muted")
                  .children(
                    saved
                      ? `Last confirmed: ${saved.opponentRoster.length} opponent players · ${
                          saved.actuals
                            ? `Totals through ${saved.actuals.throughDate}`
                            : "Totals not entered"
                        }`
                      : "No matchup saved yet.",
                  ),
                saved &&
                  saved.starterConflicts.length > 0 &&
                  h.a().attr("href", "#opponent").children("Review opponent starter conflicts"),
                model.edits !== model.confirmedEdits && UnsavedEdits(h),
                model.status && h.p().attr("role", "status").children(model.status),
                model.error &&
                  h
                    .p()
                    .class("error-text")
                    .attr("role", "alert")
                    .children(
                      model.error.message,
                      model.error.openLatest &&
                        h
                          .a()
                          .attrs({
                            href: `/matchups/${h.props.id}`,
                            target: "_blank",
                            rel: "noopener",
                          })
                          .children(" Open latest in a new tab"),
                    ),
              ),
              h.form.on("submit", Message.Submitted()).children(
                h.button
                  .attr("type", "submit")
                  .class("primary-button")
                  .disabled(saving)
                  .children(saving ? "Saving…" : saved ? "Save matchup" : "Create matchup"),
              ),
            ),
        );
    },
  })
  .pipe(
    Component.provide(Layer.mergeAll(GetLeagueSetup.layer, GetMatchup.layer, SaveMatchup.layer)),
  );
