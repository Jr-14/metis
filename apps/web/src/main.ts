import { Effect, Layer, Schema } from "effect";
import { BrowserHost, Html } from "effect/ui/html";
import "./style.css";

const App = Html.component({
  name: "MetisApp",
  model: Schema.Null,
  message: Schema.Never,
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) =>
    h
      .main()
      .children(
        h.p().class("eyebrow").children("NBA fantasy decision model"),
        h.h1().children("Metis"),
        h.p().class("intro").children("Your decision workspace is ready."),
        h.a.attr("href", "/api/health").children("Check the API health endpoint"),
      ),
});

const container = document.getElementById("app");
if (container) {
  Effect.runFork(Layer.launch(BrowserHost.mount(App, {}, container)));
}
