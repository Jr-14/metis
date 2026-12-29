import {
  isEligibleForSlot,
  NbaPlayerDirectoryEntrySchema,
  PlayerSearchResponseSchema,
  scoringSlotTypes,
  YahooPositionSchema,
  yahooPositions,
} from "@metis/contracts";
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Query, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { requestJson } from "./api";

const nbaSeason = (date: string): string => {
  const day = date || new Date().toISOString();
  const startYear = Number(day.slice(0, 4)) - (day.slice(5, 7) < "10" ? 1 : 0);
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
};

class SearchNbaPlayers extends Query.Service<SearchNbaPlayers>()("roster/SearchNbaPlayers", {
  args: { query: Schema.String, season: Schema.String },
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

export const RosterDraftSchema = Schema.Array(
  Schema.Struct({
    nbaPlayerId: Schema.Number,
    displayName: Schema.String,
    positions: Schema.Array(YahooPositionSchema),
  }),
);
const RosterMessage = UiSchema.TaggedEnum({
  UpdatedSearch: { query: Schema.String },
  AddedPlayer: { player: NbaPlayerDirectoryEntrySchema },
  RemovedPlayer: { nbaPlayerId: Schema.Number },
  ToggledPosition: { nbaPlayerId: Schema.Number, position: YahooPositionSchema },
});
const RosterEvents = UiSchema.TaggedEnum({ ChangedRoster: { players: RosterDraftSchema } });

export const RosterEditor = Html.component({
  name: "RosterEditor",
  props: Schema.Struct({ players: RosterDraftSchema, date: Schema.String }),
  model: Schema.Struct({ query: Schema.String }),
  message: RosterMessage,
  events: RosterEvents,
  queries: {
    players: {
      query: SearchNbaPlayers,
      debounce: "250 millis",
      args: ({ model, props }) =>
        model.query.trim().length < 2
          ? undefined
          : { query: model.query.trim(), season: nbaSeason(props.date) },
      dropPrevious: true,
    },
  },
})
  .make({
    init: () => ({ query: "" }),
    update: {
      UpdatedSearch: ($, { query }) => $.evolve({ query }),
      AddedPlayer: ($, { player }) => {
        if ($.props.players.some(({ nbaPlayerId }) => nbaPlayerId === player.personId))
          return $.model;
        return $.emit(
          RosterEvents.ChangedRoster({
            players: [
              ...$.props.players,
              {
                nbaPlayerId: player.personId,
                displayName: player.displayFirstLast,
                positions: [],
              },
            ],
          }),
        );
      },
      RemovedPlayer: ($, { nbaPlayerId }) =>
        $.emit(
          RosterEvents.ChangedRoster({
            players: $.props.players.filter((player) => player.nbaPlayerId !== nbaPlayerId),
          }),
        ),
      ToggledPosition: ($, { nbaPlayerId, position }) =>
        $.emit(
          RosterEvents.ChangedRoster({
            players: $.props.players.map((player) =>
              player.nbaPlayerId !== nbaPlayerId
                ? player
                : {
                    ...player,
                    positions: yahooPositions.filter(
                      (candidate) =>
                        player.positions.includes(candidate) !== (candidate === position),
                    ),
                  },
            ),
          }),
        ),
    },
    view: (h, model) =>
      h.div().children(
        h
          .label()
          .class("search-field")
          .children(
            h.span().children("Find an NBA player"),
            h.input
              .attrs({ type: "search", autocomplete: "off" })
              .value(model.query)
              .on("input", ({ value }) => RosterMessage.UpdatedSearch({ query: value })),
          ),
        AsyncResult.match(h.queries.players, {
          onInitial: () =>
            h
              .p()
              .class("muted")
              .children(
                model.query.trim().length < 2
                  ? "Enter at least two letters to search NBA players."
                  : "Searching NBA players…",
              ),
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
                      const added = h.props.players.some(
                        ({ nbaPlayerId }) => nbaPlayerId === player.personId,
                      );
                      return h
                        .li()
                        .key(String(player.personId))
                        .children(
                          h
                            .span()
                            .children(
                              player.displayFirstLast,
                              ` · ${player.teamAbbreviation ?? "No team"}`,
                            ),
                          h.button
                            .attr("type", "button")
                            .disabled(added)
                            .on("click", RosterMessage.AddedPlayer({ player }))
                            .children(added ? "Added" : "Add to roster"),
                        );
                    }),
                  ),
        }),
        h.props.players.length === 0
          ? h.p().class("empty-state").children("No players added yet.")
          : h
              .ul()
              .class("roster-list")
              .attrs({ "aria-label": "Roster players" })
              .children(
                h.props.players.map((player) => {
                  const { nbaPlayerId, positions } = player;
                  const eligibleSlots = scoringSlotTypes.filter((type) =>
                    isEligibleForSlot(player, type),
                  );
                  return h
                    .li()
                    .key(String(nbaPlayerId))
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
                              h.p().class("muted").children(`NBA ID ${nbaPlayerId}`),
                            ),
                          h.button
                            .attr("type", "button")
                            .class("quiet-button")
                            .on("click", RosterMessage.RemovedPlayer({ nbaPlayerId }))
                            .children("Remove"),
                        ),
                      h
                        .fieldset()
                        .class("position-picker")
                        .children(
                          h.legend().children("Yahoo positions"),
                          yahooPositions.map((position) =>
                            h
                              .label()
                              .class("position-choice")
                              .children(
                                h.input
                                  .attr("type", "checkbox")
                                  .checked(positions.includes(position))
                                  .on("change", () =>
                                    RosterMessage.ToggledPosition({ nbaPlayerId, position }),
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
  })
  .pipe(Component.provide(SearchNbaPlayers.layer));
