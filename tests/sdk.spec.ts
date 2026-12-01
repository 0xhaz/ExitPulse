import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";

test.beforeEach(async ({ page }) => {
  await page.route("**/deployment.json", (route) =>
    route.fulfill({ status: 404, contentType: "application/json", body: "{}" }),
  );
});
test("SDK follows Operator and exposes working downloads and examples", async ({
  page,
  request,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          (window as unknown as { copiedSdk: string }).copiedSdk = text;
        },
      },
    });
  });
  await page.goto("/app");
  const navigation = page.getByRole("navigation", { name: "Main navigation" });
  await expect(navigation).toBeVisible();
  const labels = await navigation.getByRole("link").allTextContents();
  expect(labels.findIndex((value) => value.trim() === "SDK")).toBe(
    labels.findIndex((value) => value.trim() === "Operator") + 1,
  );
  await navigation.getByRole("link", { name: "SDK", exact: true }).click();
  await expect(page).toHaveURL(/\/sdk$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Connect with the SDK",
  );
  await expect(page.getByText(/not published to npm/)).toBeVisible();
  await page.getByRole("button", { name: "Copy install command" }).click();
  expect(
    await page.evaluate(
      () => (window as unknown as { copiedSdk: string }).copiedSdk,
    ),
  ).toContain("pnpm add ./exitpulse-sdk-0.1.0.tgz");
  await page.getByRole("button", { name: "Request exit", exact: true }).click();
  await expect(page.locator(".sdk-code-panel pre")).toContainText(
    "prepareRequestExit",
  );
  await page.getByRole("button", { name: "Claim", exact: true }).click();
  await page.getByRole("button", { name: "Copy SDK example" }).click();
  expect(
    await page.evaluate(
      () => (window as unknown as { copiedSdk: string }).copiedSdk,
    ),
  ).toContain("prepareClaim");
  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("link", { name: /Download SDK/ }).click();
  expect((await downloadEvent).suggestedFilename()).toBe(
    "exitpulse-sdk-0.1.0.tgz",
  );
  for (const path of [
    "/downloads/exitpulse-sdk-0.1.0.tgz",
    "/downloads/sdk-guide.md",
    "/downloads/browser-example.ts",
  ]) {
    const response = await request.get(path);
    expect(response.status()).toBe(200);
    if (path.endsWith(".tgz"))
      expect((await response.body()).subarray(0, 2).toString("hex")).toBe(
        "1f8b",
      );
    else expect((await response.body()).length).toBeGreaterThan(100);
  }
});

test("SDK guide fits mobile and desktop in both themes", async ({ page }) => {
  await mkdir("evidence/ui", { recursive: true });
  for (const width of [375, 768, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/sdk");
    for (const theme of ["light", "dark"]) {
      if (width === 375)
        await page
          .getByRole("button", { name: "Open menu", exact: true })
          .click();
      await page
        .getByRole("button", {
          name: `${theme[0].toUpperCase() + theme.slice(1)} theme`,
          exact: true,
        })
        .click();
      if (width === 375)
        await page.getByRole("link", { name: "SDK", exact: true }).click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      if (process.env.CAPTURE_UI === "1")
        await page.screenshot({
          path: `evidence/ui/sdk-${theme}-${width}.png`,
          fullPage: true,
        });
    }
  }
});
