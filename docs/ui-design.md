# Metis UI design principles

Metis is a compact decision workspace. A manager should be able to make a start/sit decision
on their phone, see the evidence behind it, and come back later to understand what informed it.

Principles set the standard for the whole product. Patterns are repeatable ways to meet that
standard when the same design problem comes up.

## Design principles

### Responsiveness and access

- **Design for phones first; adapt to the space available.** The full workflow, including
  editing inputs and comparing results, should work on a narrow touch screen. Let content
  reflow at narrow widths and with enlarged text while keeping labels tied to their values,
  comparisons legible, and actions reachable. Wider screens can show more context at once
  while preserving the same priorities and capabilities.
- **Target WCAG 2.2 AA.** Make the workflow usable by touch, keyboard, and screen reader.
  Provide readable contrast, clear focus, logical reading and focus order, and comfortable
  touch targets. Communicate meaning without relying on color, hover, or motion, and respect
  reduced-motion preferences.
- **Design for interruptions and slow connections.** Acknowledge actions promptly and keep
  context during waits, especially when a comparison takes time. Make clear what is pending,
  what has finished, and which actions are still available.

### Information and visual hierarchy

- **Be compact by default.** Take cues from compact, information-rich Japanese web design and
  from [PGrid](https://www.pgrid.app/au) for scan-friendly comparisons. Get density from
  grouping, alignment, and concise labels while keeping text legible and controls easy to use.
- **Give information weight according to its role.** Make the decision easy to spot and its
  evidence easy to find. Category evidence and lineup comparisons are essential: keep them
  visible in the default result view at every width. Layer methodology and other supporting
  detail behind them.
- **Make comparisons easy to read.** Keep alternative order, category order, units, and
  precision consistent. Show what differs and what stays the same without making people
  remember one view while reading another.
- **Use familiar language.** Assume familiarity with standard 9-cat abbreviations. Explain
  Metis-specific measures, such as expected category wins, in plain language where they inform
  a decision. Use consistent terms for the same idea.
- **Use a light theme with pastel accents.** Keep the overall tone calm and give important
  actions and states selective emphasis. Choose the palette later, with contrast and legibility
  guiding the choices.

### Interaction and trust

- **Favor recognition over recall.** Keep the current matchup, date, and task clear. Use
  consistent navigation and action labels, and keep relevant selections and constraints in view
  where users need to act on them.
- **Give users control over consequential actions.** Saving inputs and running a comparison
  should be deliberate. Make consequences clear, prevent avoidable mistakes, and ask for extra
  confirmation only when the cost of a mistake warrants it.
- **No optimistic updates.** Use [immediate intent](#immediate-intent) for server-backed
  writes. Acknowledge the user's action promptly and show a save or comparison as complete
  only after the server confirms it. Draft edits can appear immediately as drafts.
- **Make recovery part of the normal workflow.** Explain what happened and what can be done
  next. Preserve edits when something fails and let people correct the affected inputs without
  redoing unrelated work.
- **Make results traceable.** Distinguish drafts, saved inputs, and saved results. Identify the
  saved inputs a result used and say when the current matchup differs.
- **Represent evidence honestly.** Distinguish observed results, projections, and assumptions.
  Keep missing data distinct from zero. Use precision appropriate to the evidence, and keep
  estimated odds distinct from scenarios that have no assigned probability.

## Reusable design patterns

- **Decision summary.** Open a comparison with the recommended starter or tie, the gap in
  expected category wins, and what could flip the decision.
- **Aligned comparison.** Keep candidate labels and category or slot labels associated with
  their values. Keep comparable values together even when the layout reflows.
- **Layered detail.** Put category evidence and lineup comparisons in the normal reading flow,
  reachable by scrolling without opening tabs or expanding sections. Offer methodology and
  raw inputs as optional depth.
- **Task context.** When moving between editing, comparing, and reviewing, carry forward the
  relevant matchup, slate date, and selected slot. Make it clear what each action applies to.
- **Action hierarchy.** Where several actions are available, emphasize the next useful one and
  use labels that say what will happen, such as “Save inputs” or “Run comparison.”
- **Validation in context.** Explain a constraint beside the relevant choice and tell the user
  how to correct it. For example, say why an already assigned player is ineligible for the slot.
- **Unsaved changes.** Make it clear when there are edits the user hasn't saved. If leaving
  would discard them, give the user a chance to keep or deliberately discard the edits.
- **Distinct empty, blocked, and locked states.** A verified empty slate, an unavailable
  schedule, and a passed cutoff call for different messages and next steps.
- **Saved result in context.** Let users reopen a result with the inputs it used. If the live
  matchup has changed, show that alongside the saved result so its recommendation is not
  mistaken for a fresh run.
- **Help in context.** Explain an unfamiliar measure where it is used. Tooltips may be added
  later for optional explanations; keep essential information available without them.

### Immediate intent

Adapted from [Optimistic Update vs. Immediate Intent](https://romshark.github.io/ux-immediate-intent/).
Show what the user asked for and what the server has confirmed as distinct states.

- **While pending, keep confirmed state visible.** Show feedback where the action happened,
  such as “Saving inputs…” or “Comparison pending.” Keep the previous saved inputs or result
  identifiable, and leave unrelated controls usable. If confirmation comes quickly, show it
  directly without flashing a progress indicator.
- **On confirmation, show what was saved.** Use the server-confirmed inputs or result. An
  older response shouldn't overwrite a newer draft or move the user out of their current task.
- **On rejection, explain and preserve.** Keep the user's draft and last confirmed state.
  Explain what happened and what the user can do next.
- **On a lost response, say the outcome is unknown.** A timeout or disconnect can happen
  after a write commits. Check with the server or retry safely to resolve what happened. A retry
  of the same comparison must reuse its request key and inputs so it can return the original
  result if it was saved.
- **Keep queued or canceled intent honest.** If queuing is offered, identify a locally queued
  change as pending until confirmed. If cancellation is offered, report it as complete only
  once the server confirms the operation was canceled or durably reversed. Stopping the
  browser's wait doesn't cancel a server write.
