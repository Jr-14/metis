import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defaultScoringSlotCounts,
  type LeagueSetupDraft,
  type MatchupDraft,
  type Stat,
} from "@metis/contracts";
import { expect, type Page, test } from "@playwright/test";
import { Effect } from "effect";
import { createServer } from "vite";
import { createApp } from "../../api/src/app";
import { migrateDatabase } from "../../api/src/db/migrate";
import { ScheduleUnavailableError } from "../../api/src/errors";

const matchupId = "00000000-0000-4000-8000-000000000501";
const decisionDate = "2027-01-02";
const actualsDate = "2027-01-01";
const tipoff = "2027-01-02T18:00:00Z";

const playerRows = [
  [11, "Candidate One", 100, "HOM"],
  [12, "Candidate Two", 100, "HOM"],
  [13, "Candidate Three", 100, "HOM"],
  [21, "Opponent Starter", 200, "AWY"],
  [22, "Opponent Bench", 200, "AWY"],
];

const lineFor = (playerId: number) => {
  if (playerId === 11) {
    return [10, 15, 8, 9, 3, 30, 10, 8, 2, 1, 2];
  }
  if (playerId === 12) {
    return [8, 14, 4, 5, 2, 20, 8, 5, 1, 1, 3];
  }
  if (playerId === 13) {
    return [5, 14, 2, 3, 1, 12, 3, 3, 0, 0, 3];
  }
  return [5, 15, 3, 4, 1, 15, 7, 4, 1, 0, 3];
};

const schedulePayload = (empty = false) => ({
  leagueSchedule: {
    seasonYear: "2026-27",
    gameDates: [
      {
        gameDate: decisionDate,
        games: empty
          ? []
          : [
              {
                gameId: "0022600001",
                gameDateTimeUTC: tipoff,
                gameStatus: 1,
                gameStatusText: "7:00 PM ET",
                homeTeam: { teamId: 100 },
                awayTeam: { teamId: 200 },
              },
            ],
      },
    ],
  },
});

const blankTotals: Record<Stat, number> = {
  fgm: 0,
  fga: 0,
  ftm: 0,
  fta: 0,
  threePointersMade: 0,
  points: 0,
  rebounds: 0,
  assists: 0,
  steals: 0,
  blocks: 0,
  turnovers: 0,
};
const actuals = {
  throughDate: actualsDate,
  user: blankTotals,
  opponent: blankTotals,
};

let server: Awaited<ReturnType<typeof createServer>>;
let baseUrl: string;
let app: ReturnType<typeof createApp>;
let directory: string;
let currentTime: Date;
let scheduleMode: "games" | "empty" | "unavailable";
let nbaOffline: boolean;

test.beforeAll(async () => {
  server = await createServer({ server: { host: "127.0.0.1", port: 0 } });
  await server.listen();
  const local = server.resolvedUrls?.local[0];
  if (!local) throw new Error("Vite did not report a local URL.");
  baseUrl = local;
});

test.afterAll(async () => {
  await server?.close();
});

test.beforeEach(async ({ page }) => {
  directory = mkdtempSync(join(tmpdir(), "metis-comparison-browser-"));
  const database = join(directory, "test.sqlite");
  migrateDatabase(database);
  currentTime = new Date("2027-01-02T17:00:00Z");
  scheduleMode = "games";
  nbaOffline = false;
  app = createApp(database, {
    now: () => currentTime,
    fetch: async (request) => {
      if (nbaOffline) throw new Error("fixture NBA source is offline");
      const endpoint = new URL(request instanceof Request ? request.url : String(request));
      if (endpoint.pathname.endsWith("/commonallplayers")) {
        return Response.json({
          resultSets: [
            {
              name: "CommonAllPlayers",
              headers: ["PERSON_ID", "DISPLAY_FIRST_LAST", "TEAM_ID", "TEAM_ABBREVIATION"],
              rowSet: playerRows,
            },
          ],
        });
      }
      if (endpoint.pathname.endsWith("/playergamelog")) {
        const playerId = Number(endpoint.searchParams.get("PlayerID"));
        const stats = lineFor(playerId);
        const gameRows: unknown[][] = [[playerId, "0022600000", "JAN 1, 2027", "30:00", ...stats]];
        if (playerId === 11) {
          gameRows.push([
            playerId,
            "0022599999",
            "DEC 30, 2026",
            "30:00",
            5,
            10,
            ...stats.slice(2),
          ]);
        }
        return Response.json({
          resultSets: [
            {
              name: "PlayerGameLog",
              headers: [
                "PLAYER_ID",
                "GAME_ID",
                "GAME_DATE",
                "MIN",
                "FGM",
                "FGA",
                "FTM",
                "FTA",
                "FG3M",
                "PTS",
                "REB",
                "AST",
                "STL",
                "BLK",
                "TOV",
              ],
              rowSet: gameRows,
            },
          ],
        });
      }
      return Response.error();
    },
    fetchSchedule: () =>
      scheduleMode === "unavailable"
        ? Effect.fail(new ScheduleUnavailableError({ message: "fixture schedule unavailable" }))
        : Effect.succeed(schedulePayload(scheduleMode === "empty")),
  });
  await page.clock.setFixedTime(currentTime);
  await page.route("**/api/**", async (route) => {
    const request = route.request();
    const response = await app.request(request.url(), {
      method: request.method(),
      headers: request.headers(),
      body: request.postData(),
    });
    const body = await response.text();
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body,
    });
  });
});

test.afterEach(async () => {
  await app?.dispose();
  rmSync(directory, { recursive: true, force: true });
});

const addPlayer = async (page: Page, name: string, position: string, index: number) => {
  await page.getByLabel("Find an NBA player").fill(name);
  await page.getByRole("button", { name: "Add to roster" }).click();
  const card = page.getByRole("list", { name: "Roster players" }).getByRole("listitem").nth(index);
  await card.getByRole("checkbox", { name: position }).check();
};

const saveLeagueInBrowser = async (page: Page) => {
  await page.goto(baseUrl);
  for (const type of ["PG", "SG", "G", "SF", "PF", "F", "C", "UTIL"]) {
    await page
      .getByLabel(`${type} scoring slot count`, { exact: true })
      .fill(type === "PG" ? "1" : "0");
  }
  await addPlayer(page, "Candidate One", "PG", 0);
  await addPlayer(page, "Candidate Two", "PG", 1);
  await addPlayer(page, "Candidate Three", "PG", 2);
  await page.getByRole("button", { name: "Save league setup" }).click();
  await expect(page.getByRole("status")).toHaveText("League setup saved.");
};

const matchupDraft = (): MatchupDraft => ({
  startDate: decisionDate,
  endDate: decisionDate,
  opponentRoster: [
    { nbaPlayerId: 21, displayName: "Opponent Starter", positions: ["PG"] },
    { nbaPlayerId: 22, displayName: "Opponent Bench", positions: ["SG"] },
  ],
  actuals,
});

const seedMinimalMatchup = async () => {
  const setup: LeagueSetupDraft = {
    scoringSlotCounts: {
      ...defaultScoringSlotCounts,
      PG: 1,
      SG: 0,
      G: 0,
      SF: 0,
      PF: 0,
      F: 0,
      C: 0,
      UTIL: 0,
    },
    benchCount: 2,
    injuredListCount: 1,
    rosterPlayers: [
      { nbaPlayerId: 11, displayName: "Candidate One", positions: ["PG"] },
      { nbaPlayerId: 12, displayName: "Candidate Two", positions: ["PG"] },
    ],
  };
  const savedSetup = await app.request("/api/league-setup", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(setup),
  });
  expect(savedSetup.status).toBe(200);
  const created = await app.request("/api/matchups", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: matchupId, ...matchupDraft() }),
  });
  expect(created.status).toBe(201);
};

test("completes the browser milestone and reopens the frozen result after edits and tipoff", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await saveLeagueInBrowser(page);
  await page.getByRole("link", { name: "Matchups" }).click();
  await page.getByRole("link", { name: "New matchup" }).click();
  await page.getByLabel("Start date").fill(decisionDate);
  await page.getByLabel("End date").fill(decisionDate);
  await addPlayer(page, "Opponent Starter", "PG", 0);
  await addPlayer(page, "Opponent Bench", "SG", 1);
  await page.getByLabel("Totals through").fill(actualsDate);
  await page.getByRole("button", { name: "Fill blanks with 0" }).click();
  await page.getByRole("button", { name: "Create matchup" }).click();
  await expect(page.getByRole("status")).toHaveText("Matchup saved.");
  const activeMatchupId = new URL(page.url()).pathname.split("/")[2];
  expect(activeMatchupId).toBeTruthy();

  await page.getByRole("link", { name: "Daily lineups & availability" }).click();
  await page.getByLabel("Your PG 1").selectOption("11");
  await page.getByLabel("Opponent PG 1").selectOption("21");
  await page.getByLabel("Candidate One availability").selectOption("questionable");
  await page.getByRole("button", { name: "Save day" }).click();
  await expect(page.getByRole("status")).toHaveText("Day saved.");
  await page.getByRole("link", { name: "Compare starters" }).click();

  await expect(page.getByLabel("NBA slate date")).toHaveValue(decisionDate);
  await expect(page.getByText(/scheduled cutoff 2027-01-02T18:00:00Z/)).toBeVisible();
  await expect(page.getByLabel("Candidate 1")).toHaveValue("11");
  await expect(page.getByLabel("Candidate 2")).toHaveValue("12");
  await expect(page.getByLabel("Candidate 3 (optional)")).toHaveCount(1);
  await expect(page.getByLabel(/^Candidate/)).toHaveCount(3);
  await expect(page.getByRole("button", { name: "Candidate 4" })).toHaveCount(0);

  await page.getByRole("button", { name: "Run comparison" }).click();
  await expect(page.getByRole("status")).toContainText("Comparison saved.");
  await expect(page.getByRole("heading", { name: "Start Candidate One" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Category contributions", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("table", { name: "Candidate One category odds" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your saved/projected starters" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Opponent saved/projected starters" }),
  ).toBeVisible();
  await expect(page.getByText("Overall matchup win odds").first()).toBeVisible();
  await expect(page.getByText("Win at least five categories").first()).toBeVisible();
  await expect(page.getByText(/If Candidate One sits/)).toBeVisible();
  await expect(page.getByText(/Suggested starter changes to Candidate Two/)).toBeVisible();
  await expect(
    page.getByText(/no assigned play probability and do not combine multiple absences/),
  ).toBeVisible();
  await page.getByText("Outcome variability · projection detail and paired spread").click();
  const candidateOneVariability = page.getByRole("table", {
    name: "Candidate One outcome variability",
  });
  await expect(candidateOneVariability.getByRole("row", { name: /FG%/ })).toContainText(
    /SD [1-9]\d*\.\d percentage points/,
  );

  await page.getByLabel("Candidate 3 (optional)").selectOption("13");
  await page.getByRole("button", { name: "Run comparison" }).click();
  await expect(page.getByRole("status")).toContainText("Comparison saved.");
  await expect(page.getByRole("table", { name: "Candidate Three category odds" })).toBeVisible();
  await expect(page.getByText(/Candidate One vs Candidate Two vs Candidate Three/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const historyResponse = await app.request(`/api/matchups/${activeMatchupId}/comparisons`);
  expect(historyResponse.status).toBe(200);
  const history = (await historyResponse.json()) as {
    comparisons: Array<{ id: string; candidates: Array<{ nbaPlayerId: number }> }>;
  };
  const threeCandidateSummary = history.comparisons.find(
    ({ candidates }) => candidates.length === 3,
  );
  expect(threeCandidateSummary).toBeDefined();
  const comparisonId = threeCandidateSummary?.id;
  expect(comparisonId).toBeDefined();
  const detailPath = `/api/matchups/${activeMatchupId}/comparisons/${comparisonId}`;
  const beforeEdit = await (await app.request(detailPath)).json();
  const frozen = beforeEdit as {
    snapshot: { matchup: { actuals: { user: { points: number } } } };
    result: { reference: { ranking: Array<{ playerId: number }> } };
  };
  expect(frozen.snapshot.matchup.actuals.user.points).toBe(0);
  expect(frozen.result.reference.ranking[0]?.playerId).toBe(11);

  await page.getByRole("link", { name: "Back to matchup" }).click();
  await page.getByLabel("Totals through").fill(decisionDate);
  await page.getByLabel("Your PTS").fill("2");
  await page.getByRole("button", { name: "Save matchup" }).click();
  await expect(page.getByRole("status")).toHaveText("Matchup saved.");
  currentTime = new Date(tipoff);
  nbaOffline = true;

  await page.getByRole("link", { name: "Compare starters" }).click();
  await expect(page.getByText(/The scheduled cutoff passed/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Run comparison" })).toBeDisabled();
  const historyLink = page.locator(
    `a[href="/matchups/${activeMatchupId}/comparisons/${comparisonId}"]`,
  );
  await expect(historyLink).toBeVisible();
  await historyLink.click();
  await expect(page.getByText(/current matchup is version .* frozen version/)).toBeVisible();
  await expect(page.getByRole("table", { name: "Candidate One category odds" })).toBeVisible();
  await page.getByText("Frozen comparison inputs and model").click();
  await expect(
    page.getByRole("table", { name: /Saved actual totals through 2027-01-01/ }),
  ).toContainText("0");
  const afterEdit = await (await app.request(detailPath)).json();
  expect(afterEdit).toEqual(beforeEdit);
});

test("distinguishes a verified empty slate from schedule failure", async ({ page }) => {
  await seedMinimalMatchup();
  scheduleMode = "empty";
  await page.goto(`${baseUrl}matchups/${matchupId}/compare/${decisionDate}`);
  await expect(
    page.getByText(
      "The verified slate on 2027-01-02 has no NBA fantasy games. There is no start decision to run.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Run comparison" })).toBeDisabled();

  scheduleMode = "unavailable";
  await page.goto(`${baseUrl}matchups/${matchupId}/compare/${decisionDate}`);
  await expect(page.getByRole("alert")).toContainText(
    "NBA schedule is unavailable, so a new ranking is blocked",
  );
  await expect(page.getByRole("button", { name: "Run comparison" })).toBeDisabled();
  await expect(page.getByText("No saved comparisons yet.")).toBeVisible();
});
