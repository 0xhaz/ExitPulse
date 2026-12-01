import { test, expect } from "@playwright/test";
import { mkdir } from "node:fs/promises";

test("landing model, features, disclosure and app entry work without a wallet", async ({
  page,
}) => {
  const rpcRequests: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST") rpcRequests.push(request.url());
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Withdraw asliquidity returns.",
  );
  await expect(page.locator(".lp-model-status")).toContainText(
    "Waiting for liquidity",
  );
  await page.getByRole("button", { name: "Try a 25 dUSD repayment" }).click();
  await expect(page.locator(".lp-person").nth(0)).toContainText("15");
  await expect(page.locator(".lp-person").nth(1)).toContainText("10");
  await expect(page.locator(".lp-model-status")).toContainText(
    "75 shares remain queued",
  );
  await page
    .getByRole("button", { name: "Add the remaining liquidity" })
    .click();
  await expect(page.locator(".lp-model-status")).toContainText(
    "Alice can claim 60 dUSD and Bob can claim 40.",
  );
  await expect(
    page.getByRole("button", { name: "Fully funded" }),
  ).toBeDisabled();
  await page.getByRole("button", { name: "Reset liquidity model" }).click();
  await expect(
    page.getByRole("slider", { name: "Available liquidity" }),
  ).toHaveValue("0");
  await page.getByRole("slider", { name: "Available liquidity" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(
    page.getByRole("slider", { name: "Available liquidity" }),
  ).toHaveValue("25");
  await page.getByRole("button", { name: /Assets stay on Base/ }).click();
  await expect(page.locator(".lp-feature-description")).toContainText(
    "Your assets stay on Base.",
  );
  await page.getByRole("button", { name: /Transaction history/ }).click();
  await expect(page.locator(".lp-trace-art")).toContainText("Callback applied");
  await page
    .getByRole("button", { name: /Claim your available assets/ })
    .click();
  await expect(
    page.getByText("Unfilled shares stay queued after you claim."),
  ).toBeVisible();
  await page
    .getByText("Is an exit immediate or guaranteed?", { exact: true })
    .click();
  await expect(
    page.getByText(/Settlement depends on available liquidity/),
  ).toBeVisible();
  expect(rpcRequests).toEqual([]);
  await page.route("**/deployment.json", (route) =>
    route.fulfill({ status: 404, contentType: "application/json", body: "{}" }),
  );
  await page.getByRole("link", { name: "Open the app", exact: true }).click();
  await expect(page).toHaveURL(/\/app$/);
  await expect(page.getByLabel("Shares to redeem")).toBeVisible();
  await page.getByRole("link", { name: "Activity & trace" }).click();
  await page.getByRole("link", { name: "Overview", exact: true }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/trace$/);
});

test("landing themes, mobile navigation and reduced motion remain usable", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await mkdir("evidence/ui", { recursive: true });
  for (const width of [375, 768, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    for (const theme of ["light", "dark"] as const) {
      await page.goto("/");
      await page
        .getByRole("button", {
          name: `${theme[0].toUpperCase() + theme.slice(1)} theme`,
          exact: true,
        })
        .click();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      expect(
        await page
          .locator(".lp-pulse-ring")
          .evaluate((element) => getComputedStyle(element).animationName),
      ).toBe("none");
      if (process.env.CAPTURE_UI === "1")
        await page.screenshot({
          path: `evidence/ui/landing-${theme}-${width}.png`,
          fullPage: true,
        });
    }
  }
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "System theme", exact: true }).click();
  await page.emulateMedia({ colorScheme: "light" });
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.setViewportSize({ width: 375, height: 812 });
  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(
    page.getByRole("navigation", { name: "Mobile landing navigation" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "Open navigation" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Open navigation" }).click();
  await page
    .getByRole("navigation", { name: "Mobile landing navigation" })
    .getByRole("link", { name: "How it works" })
    .click();
  await expect(
    page.getByRole("button", { name: "Open navigation" }),
  ).toHaveAttribute("aria-expanded", "false");
  expect(errors).toEqual([]);
});
