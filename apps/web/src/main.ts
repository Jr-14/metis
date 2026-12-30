import { CalendarDate, MatchupDaySchema, MatchupIdSchema } from "@metis/contracts";
import { Effect, Layer, Result, Schema } from "effect";
import { Component, Head, Query } from "effect/ui";
import { BrowserHost, Html } from "effect/ui/html";
import { LeagueSetupApp } from "./league-setup";
import { ComparisonRunPage, SavedComparisonPage } from "./matchups/comparison-view";
import { DailyEditor } from "./matchups/daily-editor";
import { MatchupEditor } from "./matchups/editor";
import { MatchupListPage } from "./matchups/list";
import "./style.css";

const App = Html.component({
  name: "Metis",
  props: Schema.Struct({ path: Schema.String, newId: Schema.String }),
  model: Schema.Struct({}),
  message: Schema.Never,
})
  .make({
    init: () => ({}),
    update: ($) => $.model,
    head: ({ props }) => [
      Head.title(props.path === "/" ? "Metis — Yahoo league setup" : "Metis — Matchups"),
    ],
    view: (h) => {
      const { path, newId } = h.props;
      const page = () => {
        if (path === "/") return LeagueSetupApp(h, {});
        if (path === "/matchups") return MatchupListPage(h, {});
        if (path === "/matchups/new")
          return MatchupEditor(h, { props: { id: newId, creating: true } });
        const day = Schema.decodeUnknownResult(MatchupDaySchema)(
          path.match(/^\/matchups\/(?<id>[^/]+)\/days\/(?<date>[^/]+)$/)?.groups,
        );
        if (Result.isSuccess(day)) return DailyEditor(h, { props: day.success });
        const detailRoute = path.match(/^\/matchups\/([^/]+)\/comparisons\/([^/]+)$/);
        if (detailRoute) {
          const ids = Schema.decodeUnknownResult(Schema.Tuple([MatchupIdSchema, MatchupIdSchema]))([
            detailRoute[1],
            detailRoute[2],
          ]);
          if (Result.isSuccess(ids)) {
            return SavedComparisonPage(h, {
              props: { id: ids.success[0], comparisonId: ids.success[1] },
            });
          }
        }
        const compareRoute = path.match(/^\/matchups\/([^/]+)\/compare(?:\/([^/]+))?$/);
        if (compareRoute) {
          const id = Schema.decodeUnknownResult(MatchupIdSchema)(compareRoute[1]);
          const date = compareRoute[2]
            ? Schema.decodeUnknownResult(CalendarDate)(compareRoute[2])
            : Result.succeed("");
          if (Result.isSuccess(id) && Result.isSuccess(date)) {
            return ComparisonRunPage(h, {
              props: { id: id.success, initialDate: date.success },
            });
          }
        }
        const id = Schema.decodeUnknownResult(MatchupIdSchema)(
          path.match(/^\/matchups\/([^/]+)$/)?.[1],
        );
        return Result.isSuccess(id)
          ? MatchupEditor(h, { props: { id: id.success, creating: false } })
          : h.main().children(h.h1().children("Page not found"));
      };
      return h.div().children(
        h
          .nav()
          .attr("aria-label", "Main")
          .class("main-nav")
          .children(
            h
              .a()
              .attrs({ href: "/", "aria-current": path === "/" ? "page" : "false" })
              .children("League setup"),
            h
              .a()
              .attrs({
                href: "/matchups",
                "aria-current": path.startsWith("/matchups") ? "page" : "false",
              })
              .children("Matchups"),
          ),
        page(),
      );
    },
  })
  .pipe(Component.provide(Query.layer()));

const container = document.getElementById("app");
if (container) {
  const path = window.location.pathname.replace(/\/$/, "") || "/";
  const newId = path === "/matchups/new" ? crypto.randomUUID() : "";
  Effect.runFork(Layer.launch(BrowserHost.mount(App, { path, newId }, container)));
}
