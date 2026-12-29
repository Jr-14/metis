import {
  defaultScoringSlotCounts,
  getScoringSlotCounts,
  type LeagueSetupDraft,
  LeagueSetupDraftSchema,
  LeagueSetupResponseSchema,
  type LeagueTemplate,
  LeagueTemplateSchema,
  type ScoringSlotType,
  ScoringSlotTypeSchema,
  scoringSlotTypes,
} from "@metis/contracts";
import { Effect, Layer, Result, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetLeagueSetup, readLeagueSetup, requestJson } from "./api";
import { RosterDraftSchema, RosterEditor } from "./roster-editor";
import { UnsavedEdits } from "./unsaved-edits";

const SaveResponseBodySchema = Schema.Struct({
  template: LeagueTemplateSchema,
});
const SaveFailureSchema = Schema.Struct({
  message: Schema.String,
  latest: Schema.optionalKey(LeagueSetupResponseSchema),
});

const RetryLoadingLeagueSetup = Command.make("league/RetryLoadingLeagueSetup", {}, () =>
  GetLeagueSetup.invalidate({}).pipe(Effect.as(Component.noop)),
);

const matchesSubmittedDraft = (template: LeagueTemplate, draft: LeagueSetupDraft): boolean => {
  const counts = getScoringSlotCounts(template);
  return (
    scoringSlotTypes.every((type) => counts[type] === draft.scoringSlotCounts[type]) &&
    template.benchCount === draft.benchCount &&
    template.injuredListCount === draft.injuredListCount &&
    template.rosterPlayers.length === draft.rosterPlayers.length &&
    draft.rosterPlayers.every((player) => {
      const saved = template.rosterPlayers.find(
        ({ nbaPlayerId }) => nbaPlayerId === player.nbaPlayerId,
      );
      return (
        saved !== undefined &&
        saved.displayName === player.displayName &&
        saved.positions.length === player.positions.length &&
        player.positions.every((position) => saved.positions.includes(position))
      );
    })
  );
};

class SaveLeagueSetup extends Command.Service<SaveLeagueSetup>()("league/SaveLeagueSetup", {
  args: { draft: LeagueSetupDraftSchema },
  success: SaveResponseBodySchema,
  error: SaveFailureSchema,
}) {
  static readonly layer = this.toLayer(({ draft }) =>
    requestJson("/api/league-setup", SaveResponseBodySchema, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(draft),
    }).pipe(
      Effect.catch(({ status, message }) => {
        if (status === 400) {
          return Effect.fail({ message });
        }
        return Effect.gen(function* () {
          const latest = yield* readLeagueSetup().pipe(
            Effect.mapError(() => ({
              message: "We couldn't confirm whether your setup was saved. Try saving again.",
            })),
          );
          if (latest.template !== null && matchesSubmittedDraft(latest.template, draft)) {
            return { template: latest.template };
          }
          return yield* Effect.fail({
            message: "The saved setup doesn't match what you submitted. Try saving again.",
            latest,
          });
        });
      }),
    ),
  );
}

const SlotCountTextSchema = Schema.Struct({
  PG: Schema.String,
  SG: Schema.String,
  G: Schema.String,
  SF: Schema.String,
  PF: Schema.String,
  F: Schema.String,
  C: Schema.String,
  UTIL: Schema.String,
});
const NonEmptyCountTextSchema = Schema.String.pipe(
  Schema.check(
    Schema.isPattern(/^\d+$/, {
      message: "Slot counts and roster capacities must be whole numbers.",
    }),
  ),
);
const SaveCountTextSchema = Schema.Struct({
  scoringSlotCounts: Schema.Struct({
    PG: NonEmptyCountTextSchema,
    SG: NonEmptyCountTextSchema,
    G: NonEmptyCountTextSchema,
    SF: NonEmptyCountTextSchema,
    PF: NonEmptyCountTextSchema,
    F: NonEmptyCountTextSchema,
    C: NonEmptyCountTextSchema,
    UTIL: NonEmptyCountTextSchema,
  }),
  benchCount: NonEmptyCountTextSchema,
  injuredListCount: NonEmptyCountTextSchema,
});

const LeagueSetupModelSchema = Schema.Struct({
  scoringSlotCounts: SlotCountTextSchema,
  benchCount: Schema.String,
  injuredListCount: Schema.String,
  rosterPlayers: RosterDraftSchema,
  loaded: Schema.Boolean,
  draftRevision: Schema.Number,
  savedRevision: Schema.NullOr(Schema.Number),
  savedTemplate: Schema.NullOr(LeagueTemplateSchema),
  saveMessage: Schema.NullOr(Schema.String),
  saveError: Schema.NullOr(Schema.String),
});

type LeagueSetupModel = typeof LeagueSetupModelSchema.Type;
type SlotCountText = typeof SlotCountTextSchema.Type;

const LeagueSetupMessage = UiSchema.TaggedEnum({
  UpdatedSlotCount: { type: ScoringSlotTypeSchema, value: Schema.String },
  UpdatedBenchCount: { value: Schema.String },
  UpdatedInjuredListCount: { value: Schema.String },
  ChangedRoster: { players: RosterDraftSchema },
  LoadedLeagueSetup: { response: LeagueSetupResponseSchema },
  RetriedLoading: {},
  ClickedSave: {},
  SucceededSaving: {
    template: LeagueTemplateSchema,
    draftRevision: Schema.Number,
  },
  FailedSaving: { failure: SaveFailureSchema },
});

const savedTemplateToDraft = (template: LeagueTemplate) => ({
  scoringSlotCounts: toSlotCountText(getScoringSlotCounts(template)),
  benchCount: String(template.benchCount),
  injuredListCount: String(template.injuredListCount),
  rosterPlayers: template.rosterPlayers.map((player) => ({
    nbaPlayerId: player.nbaPlayerId,
    displayName: player.displayName,
    positions: player.positions,
  })),
});

const toSlotCountText = (counts: Readonly<Record<ScoringSlotType, number>>): SlotCountText => ({
  PG: String(counts.PG),
  SG: String(counts.SG),
  G: String(counts.G),
  SF: String(counts.SF),
  PF: String(counts.PF),
  F: String(counts.F),
  C: String(counts.C),
  UTIL: String(counts.UTIL),
});

const draftInput = (model: LeagueSetupModel, counts: typeof SaveCountTextSchema.Type): unknown => ({
  scoringSlotCounts: Object.fromEntries(
    scoringSlotTypes.map((type) => [type, Number(counts.scoringSlotCounts[type])]),
  ),
  benchCount: Number(counts.benchCount),
  injuredListCount: Number(counts.injuredListCount),
  rosterPlayers: model.rosterPlayers,
});

const LeagueSetupPage = Html.component({
  name: "LeagueSetupPage",
  model: LeagueSetupModelSchema,
  message: LeagueSetupMessage,
  queries: {
    setup: {
      query: GetLeagueSetup,
      args: ({ model }) => (model.loaded ? undefined : {}),
      onChange: (result) =>
        AsyncResult.builder(result)
          .onSuccess((value) => LeagueSetupMessage.LoadedLeagueSetup({ response: value }))
          .orElse(() => undefined),
    },
  },
}).make({
  init: () => ({
    scoringSlotCounts: toSlotCountText(defaultScoringSlotCounts),
    benchCount: "3",
    injuredListCount: "1",
    rosterPlayers: [],
    loaded: false,
    draftRevision: 0,
    savedRevision: 0,
    savedTemplate: null,
    saveMessage: null,
    saveError: null,
  }),
  update: {
    UpdatedSlotCount: ($, { type, value }) =>
      $.evolve({
        scoringSlotCounts: { ...$.model.scoringSlotCounts, [type]: value },
        draftRevision: $.model.draftRevision + 1,
        saveMessage: null,
        saveError: null,
      }),
    UpdatedBenchCount: ($, { value }) =>
      $.evolve({
        benchCount: value,
        draftRevision: $.model.draftRevision + 1,
        saveMessage: null,
        saveError: null,
      }),
    UpdatedInjuredListCount: ($, { value }) =>
      $.evolve({
        injuredListCount: value,
        draftRevision: $.model.draftRevision + 1,
        saveMessage: null,
        saveError: null,
      }),
    ChangedRoster: ($, { players }) =>
      $.evolve({
        rosterPlayers: players,
        draftRevision: $.model.draftRevision + 1,
        saveMessage: null,
        saveError: null,
      }),
    LoadedLeagueSetup: ($, { response }) =>
      response.template === null
        ? $.evolve({ loaded: true })
        : $.evolve({
            ...savedTemplateToDraft(response.template),
            loaded: true,
            savedTemplate: response.template,
          }),
    RetriedLoading: ($) => $.run(RetryLoadingLeagueSetup.make()),
    ClickedSave: ($) => {
      const counts = Schema.decodeUnknownResult(SaveCountTextSchema)({
        scoringSlotCounts: $.model.scoringSlotCounts,
        benchCount: $.model.benchCount,
        injuredListCount: $.model.injuredListCount,
      });
      if (Result.isFailure(counts)) {
        return $.evolve({
          saveMessage: null,
          saveError: counts.failure.message,
        });
      }

      const decoded = Schema.decodeUnknownResult(LeagueSetupDraftSchema)(
        draftInput($.model, counts.success),
      );
      if (Result.isFailure(decoded)) {
        return $.evolve({
          saveMessage: null,
          saveError: decoded.failure.message,
        });
      }

      const draftRevision = $.model.draftRevision;
      return $.evolve({ saveMessage: "Saving league setup…", saveError: null }).run(
        SaveLeagueSetup.make({ draft: decoded.success }).pipe(
          Command.match({
            onSuccess: ({ template }) =>
              LeagueSetupMessage.SucceededSaving({ template, draftRevision }),
            onFailure: (failure) => LeagueSetupMessage.FailedSaving({ failure }),
          }),
        ),
      );
    },
    SucceededSaving: ($, { template, draftRevision }) =>
      $.evolve({
        savedTemplate: template,
        savedRevision: draftRevision,
        saveMessage:
          $.model.draftRevision === draftRevision
            ? "League setup saved."
            : "The submitted setup was saved; newer edits are still unsaved.",
        saveError: null,
      }),
    FailedSaving: ($, { failure }) =>
      $.evolve({
        savedTemplate:
          failure.latest === undefined ? $.model.savedTemplate : failure.latest.template,
        savedRevision: failure.latest === undefined ? $.model.savedRevision : null,
        saveMessage: null,
        saveError: failure.message,
      }),
  },
  view: (h, model) => {
    const header = h
      .header()
      .class("page-header")
      .children(
        h.p().class("eyebrow").children("Metis · League setup"),
        h.h1().children("Yahoo 9-cat"),
        h
          .p()
          .class("intro")
          .children(
            "Set your daily lineup slots and roster once. Matchups can copy this saved template.",
          ),
      );

    if (!model.loaded) {
      const setup = h.queries.setup;
      return h
        .main()
        .children(
          header,
          AsyncResult.isFailure(setup) && !setup.waiting
            ? h
                .div()
                .class("notice error")
                .children(
                  h.p().attr("role", "alert").children("Could not load saved league setup."),
                  h.button
                    .attr("type", "button")
                    .on("click", LeagueSetupMessage.RetriedLoading())
                    .children("Retry loading"),
                )
            : h.p().class("notice").attr("role", "status").children("Loading saved setup…"),
        );
    }

    const countInput = (type: ScoringSlotType) =>
      h
        .label()
        .class("count-field")
        .children(
          h.span().children(type),
          h.input
            .attrs({
              type: "number",
              min: "0",
              max: "20",
              step: "1",
              "aria-label": `${type} scoring slot count`,
            })
            .value(model.scoringSlotCounts[type])
            .on("input", ({ value }) => LeagueSetupMessage.UpdatedSlotCount({ type, value })),
        );

    return h.main().children(
      header,
      h
        .p()
        .class("notice")
        .children(
          model.savedTemplate === null
            ? "No saved template yet. Start with the standard slots or adjust them below."
            : "Edit your saved league setup below.",
        ),
      h
        .section()
        .class("panel")
        .children(
          h
            .div()
            .class("section-heading")
            .children(
              h
                .div()
                .children(
                  h.p().class("section-kicker").children("01 · Lineup rules"),
                  h.h2().children("Scoring slots"),
                ),
              h
                .p()
                .class("hint")
                .children("Each repeated slot is saved with its own stable identity."),
            ),
          h.div().class("slot-grid").children(scoringSlotTypes.map(countInput)),
          h
            .p()
            .class("hint")
            .children("G accepts PG or SG · F accepts SF or PF · UTIL accepts any Yahoo position."),
          h
            .div()
            .class("capacity-grid")
            .children(
              h
                .label()
                .class("count-field")
                .children(
                  h.span().children("Bench (non-scoring)"),
                  h.input
                    .attrs({
                      type: "number",
                      min: "0",
                      max: "20",
                      step: "1",
                      "aria-label": "Bench capacity",
                    })
                    .value(model.benchCount)
                    .on("input", ({ value }) => LeagueSetupMessage.UpdatedBenchCount({ value })),
                ),
              h
                .label()
                .class("count-field")
                .children(
                  h.span().children("Injured list (non-scoring)"),
                  h.input
                    .attrs({
                      type: "number",
                      min: "0",
                      max: "20",
                      step: "1",
                      "aria-label": "Injured list capacity",
                    })
                    .value(model.injuredListCount)
                    .on("input", ({ value }) =>
                      LeagueSetupMessage.UpdatedInjuredListCount({ value }),
                    ),
                ),
            ),
          h
            .p()
            .class("hint")
            .children("Bench and injured-list capacity never count as startable slots."),
        ),
      h
        .section()
        .class("panel")
        .children(
          h
            .div()
            .class("section-heading")
            .children(
              h
                .div()
                .children(
                  h.p().class("section-kicker").children("02 · NBA identity"),
                  h.h2().children("Your roster"),
                ),
              h
                .p()
                .class("hint")
                .children(
                  "Yahoo positions are entered manually and never inferred from NBA position.",
                ),
            ),
          RosterEditor(h, {
            props: { players: model.rosterPlayers, date: "" },
            onEmit: {
              ChangedRoster: ({ players }) => LeagueSetupMessage.ChangedRoster({ players }),
            },
          }),
        ),
      h
        .section()
        .class("save-panel")
        .children(
          h
            .div()
            .children(
              model.savedTemplate === null
                ? h.p().class("muted").children("No confirmed setup has been saved yet.")
                : h
                    .p()
                    .class("muted")
                    .children(
                      `Last confirmed: ${model.savedTemplate.scoringSlots.length} scoring slots · ${model.savedTemplate.rosterPlayers.length} roster players.`,
                    ),
              model.draftRevision !== model.savedRevision ? UnsavedEdits(h) : null,
              model.saveMessage && h.p().attr("role", "status").children(model.saveMessage),
              model.saveError &&
                h.p().attr("role", "alert").class("error-text").children(model.saveError),
            ),
          h.form.on("submit", LeagueSetupMessage.ClickedSave()).children(
            h.button
              .attr("type", "submit")
              .class("primary-button")
              .disabled(h.isRunning(SaveLeagueSetup))
              .children(h.isRunning(SaveLeagueSetup) ? "Saving…" : "Save league setup"),
          ),
        ),
    );
  },
});

export const LeagueSetupApp = LeagueSetupPage.pipe(
  Component.provide(Layer.mergeAll(GetLeagueSetup.layer, SaveLeagueSetup.layer)),
);
