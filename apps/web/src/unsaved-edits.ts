import { Effect } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

const warnBeforeLeaving = Mount.make("WarnBeforeLeaving", {}, () =>
  Effect.gen(function* () {
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    yield* Effect.acquireRelease(
      Effect.sync(() => window.addEventListener("beforeunload", warn)),
      () => Effect.sync(() => window.removeEventListener("beforeunload", warn)),
    );
    return yield* Effect.never;
  }),
);

export const UnsavedEdits = <M>(h: Html.H<M>) =>
  h.p().class("hint").onMount(warnBeforeLeaving()).children("You have unsaved edits.");
