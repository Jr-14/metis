import { matchupPageSize } from "@metis/contracts";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ListMatchups } from "./api";

const ListMessage = UiSchema.TaggedEnum({ ChangedPage: { offset: Schema.Number } });

export const MatchupListPage = Html.component({
  name: "MatchupListPage",
  model: Schema.Struct({ offset: Schema.Number }),
  message: ListMessage,
  queries: {
    page: {
      query: ListMatchups,
      args: ({ model }) => ({ offset: model.offset }),
      dropPrevious: true,
    },
  },
})
  .make({
    init: () => ({ offset: 0 }),
    update: { ChangedPage: ($, { offset }) => $.evolve({ offset }) },
    view: (h, model) =>
      h.main().children(
        h
          .header()
          .class("page-header section-heading")
          .children(
            h
              .div()
              .children(
                h.p().class("eyebrow").children("Metis · Yahoo 9-cat"),
                h.h1().children("Matchups"),
              ),
            h.a().class("primary-button").attr("href", "/matchups/new").children("New matchup"),
          ),
        AsyncResult.match(h.queries.page, {
          onInitial: () =>
            h.p().class("notice").attr("role", "status").children("Loading matchups…"),
          onFailure: () =>
            h
              .p()
              .class("notice error")
              .attr("role", "alert")
              .children(
                "Could not load your matchups. ",
                h.a().attr("href", "/matchups").children("Retry loading"),
              ),
          onSuccess: ({ value }) =>
            h
              .section()
              .class("panel")
              .children(
                value.matchups.length === 0
                  ? h
                      .p()
                      .children("No matchups yet. Create one from your saved Yahoo league setup.")
                  : h
                      .ul()
                      .class("matchup-list")
                      .children(
                        value.matchups.map(({ id, startDate, endDate, totalsThrough, revision }) =>
                          h
                            .li()
                            .key(id)
                            .children(
                              h
                                .a()
                                .attr("href", `/matchups/${id}`)
                                .children(
                                  h.strong().children(`${startDate} – ${endDate}`),
                                  h
                                    .span()
                                    .children(
                                      totalsThrough
                                        ? `Totals through ${totalsThrough}`
                                        : "Totals not entered",
                                    ),
                                  h.span().children(`Open · v${revision}`),
                                ),
                            ),
                        ),
                      ),
                (value.hasMore || model.offset > 0) &&
                  h
                    .div()
                    .class("pagination")
                    .children(
                      h.button
                        .disabled(model.offset === 0)
                        .on(
                          "click",
                          ListMessage.ChangedPage({ offset: model.offset - matchupPageSize }),
                        )
                        .children("Newer matchups"),
                      h.button
                        .disabled(!value.hasMore)
                        .on(
                          "click",
                          ListMessage.ChangedPage({ offset: model.offset + matchupPageSize }),
                        )
                        .children("Older matchups"),
                    ),
              ),
        }),
      ),
  })
  .pipe(Component.provide(ListMatchups.layer));
