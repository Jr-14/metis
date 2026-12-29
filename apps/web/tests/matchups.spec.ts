import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultScoringSlotCounts, MatchupSchema } from "@metis/contracts";
import { expect, type Page, test } from "@playwright/test";
import { Schema } from "effect";
import { createServer } from "vite";
import { createApp } from "../../api/src/app";
import { migrateDatabase } from "../../api/src/db/migrate";

let server: Awaited<ReturnType<typeof createServer>>;
let url: string;
let app: ReturnType<typeof createApp>;
let directory: string;

test.beforeAll(async () => {
  server = await createServer({ server: { host: "127.0.0.1", port: 0 } });
  await server.listen();
  const local = server.resolvedUrls?.local[0];
  if (!local) throw new Error("Vite did not report a local URL.");
  url = local;
});

test.afterAll(async () => {
  await server?.close();
});

test.beforeEach(async ({ page }) => {
  directory = mkdtempSync(join(tmpdir(), "metis-matchup-browser-"));
  const database = join(directory, "test.sqlite");
  migrateDatabase(database);
  const now = new Date("2026-12-29T14:00:00Z");
  app = createApp(database, {
    now: () => now,
    fetch: async (request) => {
      const endpoint = new URL(request instanceof Request ? request.url : request);
      if (endpoint.pathname.endsWith("/commonteamroster")) {
        return Response.json({
          resultSets: [
            {
              name: "CommonTeamRoster",
              headers: ["TeamID", "PLAYER_ID", "PLAYER"],
              rowSet: [
                [1610612738, 202, "Jordan Forward"],
                [1610612738, 303, "Boston Center"],
              ],
            },
          ],
        });
      }
      return Response.json({
        resultSets: [
          {
            name: "CommonAllPlayers",
            headers: ["PERSON_ID", "DISPLAY_FIRST_LAST", "TEAM_ID", "TEAM_ABBREVIATION"],
            rowSet: [
              [101, "Alex Guard", 1610612747, "LAL"],
              [202, "Jordan Forward", 1610612738, "BOS"],
            ],
          },
        ],
      });
    },
  });
  await page.clock.setFixedTime(now);
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const response = await app.request(request.url(), {
      method: request.method(),
      headers: request.headers(),
      body: request.postData(),
    });
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: await response.text(),
    });
  });
});

test.afterEach(async () => {
  await app?.dispose();
  rmSync(directory, { recursive: true, force: true });
});

const add = async (page: Page, name: string, position: string) => {
  await page.getByLabel("Find an NBA player").fill(name);
  await page.getByRole("button", { name: "Add to roster" }).click();
  await page.getByRole("checkbox", { name: position }).check();
};

const start = async (page: Page) => {
  await page.goto(`${url}matchups/new`);
  await page.getByLabel("Start date").fill("2026-12-28");
  await page.getByLabel("End date").fill("2027-01-03");
};

const seedLeague = () =>
  app.request("/api/league-setup", {
    method: "PUT",
    body: JSON.stringify({
      scoringSlotCounts: defaultScoringSlotCounts,
      benchCount: 3,
      injuredListCount: 1,
      rosterPlayers: [{ nbaPlayerId: 101, displayName: "Alex Guard", positions: ["PG"] }],
    }),
  });

test("creates, corrects and reopens a matchup independently of later league edits", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto(`${url}matchups/new`);
  await page.getByRole("link", { name: "save your Yahoo league setup" }).click();
  await add(page, "Alex", "PG");
  await page.getByRole("button", { name: "Save league setup" }).click();
  await expect(page.getByRole("status")).toHaveText("League setup saved.");
  await page.getByRole("link", { name: "Matchups" }).click();
  await expect(page.getByText(/No matchups yet/)).toBeVisible();
  await page.getByRole("link", { name: "New matchup" }).click();
  await page.getByLabel("Start date").fill("2026-12-28");
  await page.getByLabel("End date").fill("2027-01-03");
  await add(page, "Jordan", "PF");
  await page.getByRole("checkbox", { name: "SF" }).check();
  await page.getByRole("link", { name: "Totals", exact: true }).click();
  await expect(page.getByLabel("Totals through")).toBeInViewport();
  await page.getByLabel("Totals through").fill("2026-12-28");
  await page.getByLabel("Your FGM").fill("7");
  await page.getByRole("button", { name: "Create matchup" }).click();
  await expect(page.getByRole("alert")).toContainText("every stat");
  await page.getByRole("button", { name: "Fill blanks with 0" }).click();
  await page.getByRole("button", { name: "Create matchup" }).click();
  await expect(page.getByRole("alert")).toContainText("FGM cannot exceed FGA");
  await page.getByLabel("Your FGA").fill("12");
  await page.getByLabel("Your PTS").fill("14");
  await page.getByLabel("Opponent REB").fill("9");
  await page.getByRole("button", { name: "Create matchup" }).click();
  await expect(page.getByRole("status")).toHaveText("Matchup saved.");
  await expect(page).toHaveURL(/\/matchups\/[\da-f-]{36}$/);
  await page.getByRole("link", { name: "Daily lineups & availability" }).click();
  await page.getByRole("link", { name: "2027-01-03" }).click();
  await page.getByLabel("Opponent PF 1").selectOption("202");
  await page.getByRole("button", { name: "Save day" }).click();
  await expect(page.getByRole("status")).toHaveText("Day saved.");
  await page.getByRole("link", { name: "Back to matchup" }).click();
  await expect(page.getByLabel("Your FGM")).toHaveValue("7");
  await expect(page.getByLabel("Opponent REB")).toHaveValue("9");
  await expect(page.getByLabel("Opponent BLK")).toHaveValue("0");
  await expect(page.getByRole("checkbox", { name: "PF" })).toBeChecked();
  await page.getByRole("checkbox", { name: "PF" }).uncheck();
  await page.getByLabel("Opponent REB").fill("10");
  await page.getByLabel("Your TO").fill("3");
  await page.getByLabel("Totals through").fill("2026-12-29");
  await page.getByRole("button", { name: "Save matchup" }).click();
  await expect(page.getByRole("status")).toHaveText("Matchup saved.");
  await page.getByRole("link", { name: "Review opponent starter conflicts" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "2027-01-03 · PF 1 · Jordan Forward is no longer eligible.",
  );
  await page.getByRole("link", { name: "Correct PF 1 on 2027-01-03" }).click();
  await expect(page.getByLabel("Opponent PF 1")).toHaveValue("202");
  await expect(page.getByRole("alert")).toContainText("no longer eligible");
  await page.getByLabel("Opponent PF 1").selectOption("unset");
  await page.getByLabel("Opponent SF 1").selectOption("202");
  await page.getByRole("button", { name: "Save day" }).click();
  await expect(page.getByRole("status")).toHaveText("Day saved.");
  await page.getByRole("link", { name: "Back to matchup" }).click();
  await expect(page.getByLabel("Opponent REB")).toHaveValue("10");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("link", { name: "League setup" }).click();
  await page.getByLabel("C scoring slot count", { exact: true }).fill("1");
  await page.getByRole("button", { name: "Remove" }).click();
  await page.getByRole("button", { name: "Save league setup" }).click();
  await expect(page.getByRole("status")).toHaveText("League setup saved.");
  await page.getByRole("link", { name: "Matchups" }).click();
  await page.getByRole("link", { name: /Totals through 2026-12-29/ }).click();
  await expect(page.getByRole("list", { name: "Your roster" })).toContainText("Alex Guard");
  await expect(page.getByText("C × 2", { exact: true })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "PF" })).not.toBeChecked();
  await expect(page.getByRole("checkbox", { name: "SF" })).toBeChecked();
  await expect(page.getByLabel("Opponent REB")).toHaveValue("10");
  await expect(page.getByLabel("Your TO")).toHaveValue("3");
  await expect(page.getByLabel("Totals through")).toHaveValue("2026-12-29");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await start(page);
  await expect(page.getByText("C × 1", { exact: true })).toBeVisible();
  await expect(page.getByText("Your saved roster is empty.")).toBeVisible();
});

test("reconciles a lost creation response and keeps edits made while saving", async ({ page }) => {
  await seedLeague();
  await start(page);
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route(
    "**/api/matchups",
    async (route) => {
      const request = route.request();
      const response = await app.request(request.url(), {
        method: "POST",
        body: request.postData(),
      });
      expect(response.status).toBe(201);
      await pending;
      await route.abort();
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Create matchup" }).click();
  await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await page.getByLabel("Totals through").fill("2026-12-27");
  await page.getByRole("button", { name: "Fill blanks with 0" }).click();
  finish();
  await expect(page.getByRole("status")).toContainText("Newer edits are still unsaved");
  await expect(page.getByText(/Last confirmed: .*Totals not entered/)).toBeVisible();
  await expect(page.getByLabel("Your FGM")).toHaveValue("0");
  await page.getByRole("button", { name: "Save matchup" }).click();
  await expect(page.getByRole("status")).toHaveText("Matchup saved.");
  await page.reload();
  await expect(page.getByLabel("Totals through")).toHaveValue("2026-12-27");
  await expect(page.getByLabel("Opponent PTS")).toHaveValue("0");
});

test("retains the draft on a stale save and protects unsaved edits on navigation", async ({
  page,
}) => {
  await seedLeague();
  await start(page);
  await page.getByRole("button", { name: "Create matchup" }).click();
  await expect(page.getByRole("status")).toHaveText("Matchup saved.");
  const path = `/api${new URL(page.url()).pathname}`;
  const saved = Schema.decodeUnknownSync(MatchupSchema)(await (await app.request(path)).json());
  const changed = await app.request(path, {
    method: "PUT",
    body: JSON.stringify({
      expectedRevision: saved.revision,
      opponentRoster: [],
      actuals: null,
    }),
  });
  expect(changed.status).toBe(200);
  await page.getByLabel("Totals through").fill("2026-12-28");
  await page.getByRole("button", { name: "Fill blanks with 0" }).click();
  await page.getByRole("button", { name: "Save matchup" }).click();
  await expect(page.getByRole("alert")).toContainText("This matchup changed.");
  const dialog = page.waitForEvent("dialog");
  const leave = page.getByRole("link", { name: "Matchups" }).click();
  await (await dialog).dismiss();
  await leave;
  await expect(page.getByLabel("Totals through")).toHaveValue("2026-12-28");
  await expect(page.getByText("You have unsaved edits.")).toBeVisible();
});

const openDay = async (page: Page) => {
  await seedLeague();
  await start(page);
  await add(page, "Jordan", "PF");
  await page.getByRole("button", { name: "Create matchup" }).click();
  await page.getByRole("link", { name: "Daily lineups & availability" }).click();
  await expect(page.getByLabel("Your PG 1")).toHaveValue("unset");
};

test("saves daily starters, intentional empties and roster and teammate availability", async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await openDay(page);
  const pg = page.getByLabel("Your PG 1");
  const center = page.getByLabel("Your C 2");
  const opponent = page.getByLabel("Opponent F 1");
  const guardStatus = page.getByLabel("Alex Guard availability");
  const forwardStatus = page.getByLabel("Jordan Forward availability");
  const teammateStatus = page.getByLabel("Boston Center availability");
  const save = page.getByRole("button", { name: "Save day" });
  await pg.selectOption("101");
  await expect(page.getByLabel("Your G 1").locator('option[value="101"]')).toBeDisabled();
  await expect(center.locator('option[value="101"]')).toHaveCount(0);
  await center.selectOption("empty");
  await opponent.selectOption("202");
  await page.getByLabel("Opponent UTIL 1").selectOption("empty");
  await guardStatus.selectOption("out");
  await forwardStatus.selectOption("expected");
  await page.getByLabel("Show teammates of").selectOption("202");
  await teammateStatus.selectOption("questionable");
  await page.getByLabel("Show teammates of").selectOption("");
  await expect(teammateStatus).toHaveValue("questionable");
  await save.click();
  await expect(page.getByRole("status")).toHaveText("Day saved.");
  await page.reload();
  await expect(pg).toHaveValue("101");
  await expect(center).toHaveValue("empty");
  await expect(opponent).toHaveValue("202");
  await expect(page.getByLabel("Opponent UTIL 1")).toHaveValue("empty");
  await expect(guardStatus).toHaveValue("out");
  await expect(forwardStatus).toHaveValue("expected");
  await expect(teammateStatus).toHaveValue("questionable");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.getByRole("link", { name: "2026-12-29" }).click();
  await expect(pg).toHaveValue("unset");
  await expect(center).toHaveValue("unset");
  await expect(guardStatus).toHaveValue("default");
  await expect(teammateStatus).toHaveCount(0);
  await page.getByRole("link", { name: "2026-12-28" }).click();
  await pg.selectOption("unset");
  await guardStatus.selectOption("default");
  await teammateStatus.selectOption("default");
  await save.click();
  await expect(page.getByRole("status")).toHaveText("Day saved.");
  await page.reload();
  await expect(pg).toHaveValue("unset");
  await expect(center).toHaveValue("empty");
  await expect(guardStatus).toHaveValue("default");
  await expect(teammateStatus).toHaveCount(0);
  await expect(forwardStatus).toHaveValue("expected");
});

test("reconciles a lost day save, preserves newer edits and warns before leaving stale drafts", async ({
  page,
}) => {
  await openDay(page);
  const pg = page.getByLabel("Your PG 1");
  const guard = page.getByLabel("Alex Guard availability");
  await pg.selectOption("101");
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route(
    "**/api/matchups/*/days/*",
    async (route) => {
      const request = route.request();
      const response = await app.request(request.url(), {
        method: "PATCH",
        body: request.postData(),
      });
      expect(response.status).toBe(200);
      await pending;
      await route.abort();
    },
    { times: 1 },
  );
  await page.getByRole("button", { name: "Save day" }).click();
  await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await expect(page.getByText(/Last confirmed: .*Version 1 · 0 starters/)).toBeVisible();
  await guard.selectOption("out");
  finish();
  await expect(page.getByRole("status")).toContainText("Newer edits are still unsaved");
  await expect(pg).toHaveValue("101");
  await expect(guard).toHaveValue("out");
  const response = await app.request(`/api${new URL(page.url()).pathname}`, {
    method: "PATCH",
    body: JSON.stringify({
      expectedRevision: 2,
      slots: [],
      availability: [{ nbaPlayerId: 101, status: "questionable" }],
    }),
  });
  expect(response.status).toBe(200);
  await page.getByRole("button", { name: "Save day" }).click();
  await expect(page.getByRole("alert")).toContainText("This matchup changed.");
  const dialog = page.waitForEvent("dialog");
  const leave = page.getByRole("link", { name: "2026-12-29" }).click();
  await (await dialog).dismiss();
  await leave;
  await expect(guard).toHaveValue("out");
});

test("keeps the daily draft when neither the save nor the read back responds", async ({ page }) => {
  await openDay(page);
  const guard = page.getByLabel("Alex Guard availability");
  await guard.selectOption("questionable");
  const requests: string[] = [];
  await page.route("**/api/matchups/*/days/*", async (route) => {
    requests.push(route.request().method());
    await route.abort();
  });
  await page.getByRole("button", { name: "Save day" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "couldn't confirm whether this day was saved",
  );
  expect(requests).toEqual(["PATCH", "GET"]);
  await expect(guard).toHaveValue("questionable");
  await expect(
    page.getByText(/Last confirmed: .*Version 1 · 0 starters · 0 overrides/),
  ).toBeVisible();
  await expect(page.getByText("You have unsaved edits.")).toBeVisible();
});
