import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { LeagueSetupApp } from "./league-setup";
import "./style.css";

const container = document.getElementById("app");
if (container) {
  Effect.runFork(Layer.launch(BrowserHost.mount(LeagueSetupApp, {}, container)));
}
