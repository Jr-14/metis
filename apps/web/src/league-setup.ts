import {
  defaultScoringSlotCounts,
  getScoringSlotCounts,
  isEligibleForSlot,
  type LeagueSetupDraft,
  LeagueSetupDraftSchema,
  LeagueSetupResponseSchema,
  type LeagueTemplate,
  LeagueTemplateSchema,
  type NbaPlayerDirectoryEntry,
  NbaPlayerDirectoryEntrySchema,
  PlayerSearchResponseSchema,
  type ScoringSlotType,
  ScoringSlotTypeSchema,
  scoringSlotTypes,
  type YahooPosition,
  YahooPositionSchema,
  yahooPositions,
} from "@metis/contracts";
import { Effect, Layer, Result, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

const ErrorResponseSchema = Schema.Struct({
  error: Schema.Struct({
    code: Schema.String,
    message: Schema.String,
  }),
});
const SaveResponseBodySchema = Schema.Struct({
  template: LeagueTemplateSchema,
});
const SaveFailureSchema = Schema.Struct({
  message: Schema.String,
  latest: Schema.optionalKey(LeagueSetupResponseSchema),
});

type RequestFailure = { readonly status: number | null; readonly message: string };

const requestJson = Effect.fnUntraced(
  function* <S extends Schema.Constraint & { readonly DecodingServices: never }>(
    url: string,
    schema: S,
    init?: RequestInit,
  ): Effect.fn.Return<S["Type"], RequestFailure> {
    const { response, body } = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(url, { ...init, signal });
        const body: unknown = await response.json();
        return { response, body };
      },
      catch: () => ({ status: null, message: "The server response could not be read." }),
    });
    if (!response.ok) {
      const error = Schema.decodeUnknownResult(ErrorResponseSchema)(body);
      return yield* Effect.fail(
        Result.isSuccess(error)
          ? { status: response.status, message: error.success.error.message }
          : { status: null, message: `The request failed with status ${response.status}.` },
      );
    }
    return yield* Schema.decodeUnknownEffect(schema)(body).pipe(
      Effect.mapError(() => ({ status: null, message: "The server response was invalid." })),
    );
  },
  (request) =>
    request.pipe(
      Effect.timeoutOrElse({
        duration: "20 seconds",
        orElse: () => Effect.fail({ status: null, message: "The request timed out." }),
      }),
    ),
);

const readLeagueSetup = () =>
  requestJson("/api/league-setup", LeagueSetupResponseSchema, { cache: "no-store" });

class GetLeagueSetup extends Query.Service<GetLeagueSetup>()("league/GetLeagueSetup", {
  args: {},
  success: LeagueSetupResponseSchema,
  error: Schema.String,
  staleTime: "1 minute",
}) {
  static readonly layer = this.toLayer(() =>
    readLeagueSetup().pipe(Effect.mapError(({ message }) => message)),
  );
}

const RetryLoadingLeagueSetup = Command.make("league/RetryLoadingLeagueSetup", {}, () =>
  GetLeagueSetup.invalidate({}).pipe(Effect.as(Component.noop)),
);

class SearchNbaPlayers extends Query.Service<SearchNbaPlayers>()("league/SearchNbaPlayers", {
  args: {
    query: Schema.String,
    season: Schema.String,
  },
  success: PlayerSearchResponseSchema,
  error: Schema.String,
  staleTime: "1 minute",
}) {
  static readonly layer = this.toLayer(({ query, season }) =>
    requestJson(
      `/api/nba/players?q=${encodeURIComponent(query)}&season=${encodeURIComponent(season)}`,
      PlayerSearchResponseSchema,
    ).pipe(Effect.mapError(({ message }) => message)),
  );
}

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

const RosterDraftPlayerSchema = Schema.Struct({
  nbaPlayerId: Schema.Number,
  displayName: Schema.String,
  positions: Schema.Array(YahooPositionSchema),
});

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
  searchQuery: Schema.String,
  scoringSlotCounts: SlotCountTextSchema,
  benchCount: Schema.String,
  injuredListCount: Schema.String,
  rosterPlayers: Schema.Array(RosterDraftPlayerSchema),
  loaded: Schema.Boolean,
  draftRevision: Schema.Number,
  savedRevision: Schema.NullOr(Schema.Number),
  savedTemplate: Schema.NullOr(LeagueTemplateSchema),
  saveMessage: Schema.NullOr(Schema.String),
  saveError: Schema.NullOr(Schema.String),
});

type RosterDraftPlayer = typeof RosterDraftPlayerSchema.Type;
type LeagueSetupModel = typeof LeagueSetupModelSchema.Type;
type SlotCountText = typeof SlotCountTextSchema.Type;

const LeagueSetupMessage = UiSchema.TaggedEnum({
  UpdatedSearch: { query: Schema.String },
  UpdatedSlotCount: { type: ScoringSlotTypeSchema, value: Schema.String },
  UpdatedBenchCount: { value: Schema.String },
  UpdatedInjuredListCount: { value: Schema.String },
  AddedPlayer: { player: NbaPlayerDirectoryEntrySchema },
  RemovedPlayer: { nbaPlayerId: Schema.Number },
  ToggledPosition: { nbaPlayerId: Schema.Number, position: YahooPositionSchema },
  LoadedLeagueSetup: { response: LeagueSetupResponseSchema },
  RetriedLoading: {},
  ClickedSave: {},
  SucceededSaving: {
    template: LeagueTemplateSchema,
    draftRevision: Schema.Number,
  },
  FailedSaving: { failure: SaveFailureSchema },
});

const currentNbaSeason = (): string => {
  const now = new Date();
  const startYear = now.getUTCMonth() >= 9 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
};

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

const addPlayer = (
  players: ReadonlyArray<RosterDraftPlayer>,
  player: NbaPlayerDirectoryEntry,
): ReadonlyArray<RosterDraftPlayer> =>
  players.some((entry) => entry.nbaPlayerId === player.personId)
    ? players
    : [
        ...players,
        {
          nbaPlayerId: player.personId,
          displayName: player.displayFirstLast,
          positions: [],
        },
      ];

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
    players: {
      query: SearchNbaPlayers,
      debounce: "250 millis",
      args: ({ model }) =>
        !model.loaded || model.searchQuery.trim().length < 2
          ? undefined
          : { query: model.searchQuery.trim(), season: currentNbaSeason() },
      dropPrevious: true,
    },
  },
}).make({
  init: () => ({
    searchQuery: "",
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
    UpdatedSearch: ($, { query }) => $.evolve({ searchQuery: query }),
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
    AddedPlayer: ($, { player }) =>
      $.evolve({
        rosterPlayers: addPlayer($.model.rosterPlayers, player),
        draftRevision: $.model.draftRevision + 1,
        saveMessage: null,
        saveError: null,
      }),
    RemovedPlayer: ($, { nbaPlayerId }) =>
      $.evolve({
        rosterPlayers: $.model.rosterPlayers.filter((player) => player.nbaPlayerId !== nbaPlayerId),
        draftRevision: $.model.draftRevision + 1,
        saveMessage: null,
        saveError: null,
      }),
    ToggledPosition: ($, { nbaPlayerId, position }) =>
      $.evolve({
        rosterPlayers: $.model.rosterPlayers.map((player) =>
          player.nbaPlayerId !== nbaPlayerId
            ? player
            : {
                ...player,
                positions: player.positions.includes(position)
                  ? player.positions.filter((selected) => selected !== position)
                  : yahooPositions.filter(
                      (candidate) => candidate === position || player.positions.includes(candidate),
                    ),
              },
        ),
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

    const renderPlayerResults = () =>
      AsyncResult.match(h.queries.players, {
        onInitial: () =>
          model.searchQuery.trim().length < 2
            ? h.p().class("muted").children("Enter at least two letters to search NBA players.")
            : h.p().class("muted").children("Searching NBA players…"),
        onFailure: () =>
          h
            .p()
            .attr("role", "alert")
            .children("Player lookup failed. Your roster edits are still here."),
        onSuccess: ({ value, waiting }) =>
          value.players.length === 0
            ? h.p().class("muted").children("No players matched that search.")
            : h
                .ul()
                .class("search-results")
                .attrs({ "aria-busy": `${waiting}` })
                .children(
                  value.players.map((player) => {
                    const added = model.rosterPlayers.some(
                      (rosterPlayer) => rosterPlayer.nbaPlayerId === player.personId,
                    );
                    return h
                      .li()
                      .key(String(player.personId))
                      .children(
                        h
                          .span()
                          .children(
                            player.displayFirstLast,
                            player.teamAbbreviation === null ? "" : ` · ${player.teamAbbreviation}`,
                          ),
                        h.button
                          .attr("type", "button")
                          .disabled(added)
                          .on("click", LeagueSetupMessage.AddedPlayer({ player }))
                          .children(added ? "Added" : "Add to roster"),
                      );
                  }),
                ),
      });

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
          h
            .label()
            .class("search-field")
            .children(
              h.span().children("Find an NBA player"),
              h.input
                .attrs({ type: "search", autocomplete: "off", "aria-label": "Find an NBA player" })
                .value(model.searchQuery)
                .on("input", ({ value }) => LeagueSetupMessage.UpdatedSearch({ query: value })),
            ),
          renderPlayerResults(),
          model.rosterPlayers.length === 0
            ? h.p().class("empty-state").children("No players added yet.")
            : h
                .ul()
                .class("roster-list")
                .attrs({ "aria-label": "Roster players" })
                .children(
                  model.rosterPlayers.map((player) => {
                    const eligibleSlots = scoringSlotTypes.filter((type) =>
                      isEligibleForSlot({ positions: player.positions }, type),
                    );
                    return h
                      .li()
                      .key(String(player.nbaPlayerId))
                      .class("roster-card")
                      .children(
                        h
                          .div()
                          .class("roster-card-heading")
                          .children(
                            h
                              .div()
                              .children(
                                h.h3().children(player.displayName),
                                h.p().class("muted").children(`NBA ID ${player.nbaPlayerId}`),
                              ),
                            h.button
                              .attr("type", "button")
                              .class("quiet-button")
                              .on(
                                "click",
                                LeagueSetupMessage.RemovedPlayer({
                                  nbaPlayerId: player.nbaPlayerId,
                                }),
                              )
                              .children("Remove"),
                          ),
                        h
                          .fieldset()
                          .class("position-picker")
                          .children(
                            h.legend().children("Yahoo positions"),
                            yahooPositions.map((position: YahooPosition) =>
                              h
                                .label()
                                .class("position-choice")
                                .children(
                                  h.input
                                    .attr("type", "checkbox")
                                    .checked(player.positions.includes(position))
                                    .on("change", () =>
                                      LeagueSetupMessage.ToggledPosition({
                                        nbaPlayerId: player.nbaPlayerId,
                                        position,
                                      }),
                                    ),
                                  h.span().children(position),
                                ),
                            ),
                          ),
                        h
                          .p()
                          .class("hint eligible-summary")
                          .children(
                            eligibleSlots.length === 0
                              ? "Choose at least one Yahoo position to make this player eligible for a scoring slot."
                              : `Eligible slots: ${eligibleSlots.join(", ")}`,
                          ),
                      );
                  }),
                ),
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
              model.draftRevision !== model.savedRevision
                ? h.p().class("hint").children("You have unsaved edits.")
                : null,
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
  Component.provide(
    Layer.mergeAll(
      Query.layer(),
      GetLeagueSetup.layer,
      SearchNbaPlayers.layer,
      SaveLeagueSetup.layer,
    ),
  ),
);
