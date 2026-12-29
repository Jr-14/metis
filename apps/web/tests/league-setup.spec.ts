import type { LeagueTemplate } from "@metis/contracts";
import { expect, test } from "@playwright/test";
import { createServer } from "vite";

const savedTemplate: LeagueTemplate = {
  scoringSlots: [{ id: 1, type: "PG", ordinal: 1 }],
  benchCount: 2,
  injuredListCount: 1,
  rosterPlayers: [{ nbaPlayerId: 201, displayName: "Example Guard", positions: ["PG", "SG"] }],
};

let server: Awaited<ReturnType<typeof createServer>>;
let pageUrl: string;

test.beforeAll(async () => {
  server = await createServer({ server: { host: "127.0.0.1", port: 0 } });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (url === undefined) {
    throw new Error("Vite did not report a local URL.");
  }
  pageUrl = url;
});

test.afterAll(async () => {
  await server?.close();
});

test("allows editing only after the saved template loads", async ({ page }) => {
  let reads = 0;
  await page.route("**/api/league-setup", async (route) => {
    reads += 1;
    if (reads === 1) {
      await route.abort();
    } else {
      await route.fulfill({ json: { template: savedTemplate } });
    }
  });

  await page.goto(pageUrl);
  await expect(page.getByRole("alert")).toHaveText("Could not load saved league setup.");
  await expect(page.getByRole("button", { name: "Save league setup" })).toHaveCount(0);
  await expect(page.getByLabel("Bench capacity")).toHaveCount(0);

  await page.getByRole("button", { name: "Retry loading" }).click();
  await expect(page.getByLabel("Bench capacity")).toHaveValue("2");
  await expect(page.getByRole("heading", { name: "Example Guard" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "SG" })).toBeChecked();
});

test("confirms a lost save response from the server and retains newer edits", async ({ page }) => {
  let template = savedTemplate;
  let finishSave!: () => void;
  const waitToFinish = new Promise<void>((resolve) => {
    finishSave = resolve;
  });
  await page.route("**/api/league-setup", async (route) => {
    if (route.request().method() === "PUT") {
      await waitToFinish;
      template = { ...savedTemplate, benchCount: 4 };
      await route.abort();
    } else {
      await route.fulfill({ json: { template } });
    }
  });

  await page.goto(pageUrl);
  const bench = page.getByLabel("Bench capacity");
  await bench.fill("4");
  const submitted = page.waitForRequest((request) => request.method() === "PUT");
  await page.getByRole("button", { name: "Save league setup" }).click();
  expect((await submitted).postDataJSON()).toMatchObject({ benchCount: 4 });
  await expect(page.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await bench.fill("5");
  finishSave();

  await expect(page.getByRole("status")).toHaveText(
    "The submitted setup was saved; newer edits are still unsaved.",
  );
  await expect(bench).toHaveValue("5");
  await expect(page.getByText("You have unsaved edits.")).toBeVisible();
});

test("reports an unknown outcome when neither the save nor the read back responds", async ({
  page,
}) => {
  let submitted = false;
  await page.route("**/api/league-setup", async (route) => {
    if (route.request().method() === "PUT") {
      submitted = true;
    }
    if (submitted) {
      await route.abort();
    } else {
      await route.fulfill({ json: { template: savedTemplate } });
    }
  });

  await page.goto(pageUrl);
  const bench = page.getByLabel("Bench capacity");
  await bench.fill("4");
  await page.getByRole("button", { name: "Save league setup" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "We couldn't confirm whether your setup was saved. Try saving again.",
  );
  await expect(bench).toHaveValue("4");
  await expect(page.getByText("You have unsaved edits.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save league setup" })).toBeEnabled();
});

test("keeps the draft when the saved setup differs after a lost response", async ({ page }) => {
  await page.route("**/api/league-setup", async (route) => {
    if (route.request().method() === "PUT") {
      await route.abort();
    } else {
      await route.fulfill({ json: { template: savedTemplate } });
    }
  });

  await page.goto(pageUrl);
  const bench = page.getByLabel("Bench capacity");
  await bench.fill("4");
  await page.getByRole("button", { name: "Save league setup" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "The saved setup doesn't match what you submitted. Try saving again.",
  );
  await expect(bench).toHaveValue("4");
  await expect(page.getByText("You have unsaved edits.")).toBeVisible();
});
