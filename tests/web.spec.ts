import { test, expect } from "@playwright/test";
import type { Page } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createPublicClient, createWalletClient, http } from "viem";
import type { Address } from "viem";
import { baseSepolia } from "viem/chains";
import { MockAssetAbi } from "../packages/shared/src/abi/MockAsset";
import { LocalProxyAbi } from "../packages/shared/src/abi/LocalProxy";
import { LocalSystemAbi } from "../packages/shared/src/abi/LocalSystem";
const exec = promisify(execFile);
async function installWallet(
  page: Page,
  alice: Address,
  initialChain = "0x14a34",
) {
  await page.addInitScript(
    ({ alice, initialChain }) => {
      let walletChain = initialChain;
      const listeners = new Map<string, Set<(value: unknown) => void>>();
      const provider = {
        isMetaMask: true,
        on: (event: string, fn: (value: unknown) => void) => {
          if (!listeners.has(event)) listeners.set(event, new Set());
          listeners.get(event)!.add(fn);
        },
        removeListener: (event: string, fn: (value: unknown) => void) =>
          listeners.get(event)?.delete(fn),
        request: async ({
          method,
          params = [],
        }: {
          method: string;
          params?: unknown[];
        }) => {
          if (method === "eth_requestAccounts" || method === "eth_accounts")
            return [alice];
          if (method === "eth_chainId") return walletChain;
          if (method === "wallet_requestPermissions")
            return [{ parentCapability: "eth_accounts" }];
          if (method === "wallet_switchEthereumChain") {
            walletChain = (params[0] as { chainId: string }).chainId;
            listeners.get("chainChanged")?.forEach((fn) => fn(walletChain));
            return null;
          }
          if (
            method === "eth_sendTransaction" &&
            localStorage.getItem("exitpulse.test.reject") === "1"
          ) {
            localStorage.removeItem("exitpulse.test.reject");
            throw Object.assign(new Error("User rejected the request."), {
              code: 4001,
            });
          }
          const r = await fetch("http://127.0.0.1:8545", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
          });
          const data = await r.json();
          if (data.error) throw new Error(data.error.message);
          return data.result;
        },
      };
      Object.defineProperty(window, "ethereum", {
        value: provider,
        configurable: true,
      });
    },
    { alice, initialChain },
  );
}
test.describe("public demo and themes", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/deployment.json", (r) =>
      r.fulfill({ status: 404, contentType: "application/json", body: "{}" }),
    );
  });
  test("all routes fit desktop, tablet and mobile in both themes", async ({
    page,
  }) => {
    await mkdir("evidence/ui", { recursive: true });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    for (const width of [1440, 768, 375])
      for (const theme of ["light", "dark"]) {
        await page.setViewportSize({ width, height: 1050 });
        await page.addInitScript(
          (t) => localStorage.setItem("exitpulse.theme", t),
          theme,
        );
        for (const route of [
          "/app",
          "/exits",
          "/trace",
          "/operator",
          "/sdk",
          "/benchmarks",
        ]) {
          await page.goto(route);
          await expect(page.locator("h1")).toBeVisible();
          await expect(page.locator("html")).toHaveAttribute(
            "data-theme",
            theme,
          );
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBeTruthy();
          if (route === "/app" && process.env.CAPTURE_UI === "1")
            await page.screenshot({
              path: `evidence/ui/overview-${theme}-${width}.png`,
              fullPage: true,
              timeout: 10000,
            });
        }
      }
    expect(errors).toEqual([]);
  });
  test("theme changes persist and do not reset an edited request", async ({
    page,
  }) => {
    await page.goto("/app");
    await page.getByLabel("Shares to redeem").fill("123");
    await page.getByRole("button", { name: "Dark theme", exact: true }).click();
    await expect(page.getByLabel("Shares to redeem")).toHaveValue("123");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page
      .getByRole("button", { name: "Light theme", exact: true })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await page
      .getByRole("button", { name: "System theme", exact: true })
      .click();
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });
  test("demo partial fulfillment and claim keep pending entitlement", async ({
    page,
  }) => {
    await page.goto("/app");
    await page
      .getByRole("button", { name: "Simulate 25 dUSD repayment" })
      .click();
    await page.getByRole("link", { name: "My exits" }).click();
    await expect(
      page.getByText("Partially ready", { exact: true }),
    ).toBeVisible();
    await expect(page.locator(".position")).toContainText("45.00");
    await expect(page.locator(".position")).toContainText("15.00");
    await page.getByRole("button", { name: "Claim assets" }).click();
    await expect(page.locator(".position")).toContainText("45.00");
    await expect(
      page.getByRole("button", { name: "Claim assets" }),
    ).toBeDisabled();
    await page.getByRole("link", { name: "Operator", exact: true }).click();
    await page
      .getByRole("button", { name: "Simulate remaining 75 dUSD" })
      .click();
    await page.getByRole("link", { name: "My exits" }).click();
    await expect(page.locator(".position")).toContainText("45.00");
    await expect(
      page.getByRole("button", { name: "Claim assets" }),
    ).toBeEnabled();
  });
  test("invalid input and unavailable benchmarks are explicit", async ({
    page,
  }) => {
    await page.goto("/app");
    await page.getByLabel("Shares to redeem").fill("1.5");
    await page.getByRole("button", { name: "Try a demo request" }).click();
    await expect(page.getByRole("alert")).toContainText("whole shares");
    await page.goto("/benchmarks");
    await expect(page.getByText("Not measured", { exact: true })).toBeVisible();
  });
  test("mobile navigation closes on selection and themes remain accessible", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/app");
    await page.getByRole("button", { name: "Open menu" }).click();
    await page.getByRole("button", { name: "Dark theme", exact: true }).click();
    await page.getByRole("link", { name: "My exits" }).click();
    await expect(page.locator(".mobile-overlay")).toHaveCount(0);
    await expect(page.locator("h1")).toHaveText("Your withdrawal requests");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  });
});
test("real local wallet approval, request, callback and claim", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await exec(process.execPath, ["--import", "tsx", "tools/local-deploy.ts"]);
  const m = JSON.parse(await readFile("deployments/local.json", "utf8"));
  const alice = m.localActors.alice as Address;
  await installWallet(page, alice);
  await page.goto("/app");
  await expect(page.locator(".environment-bar")).toContainText(
    "Connected deployment",
  );
  await page
    .getByRole("button", { name: "Connect wallet", exact: true })
    .click();
  await expect(page.getByText("Available: 60", { exact: true })).toBeVisible();
  await page.evaluate(() => localStorage.setItem("exitpulse.test.reject", "1"));
  await page
    .getByRole("button", { name: "Approve shares", exact: true })
    .click();
  await expect(page.getByRole("alert")).toContainText("User rejected");
  await page
    .getByRole("button", { name: "Approve shares", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Request exit", exact: true }),
  ).toBeEnabled({ timeout: 20_000 });
  await page.getByRole("button", { name: "Request exit", exact: true }).click();
  await expect(page.getByText("Available: 0", { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await exec(process.execPath, [
    "--import",
    "tsx",
    "tools/local-demo.ts",
    "--partial",
  ]);
  await page.getByRole("link", { name: "My exits" }).click();
  await expect(page.getByText("Partially ready", { exact: true })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.locator(".position")).toContainText("45.00");
  await expect(page.locator(".position")).toContainText("15.00");
  await page.getByRole("button", { name: "Claim assets" }).click();
  await expect(page.getByRole("button", { name: "Claim assets" })).toBeDisabled(
    { timeout: 20_000 },
  );
  await expect(page.locator(".position > div").nth(2)).toContainText("0.00", {
    timeout: 20_000,
  });
  const client = createPublicClient({
    transport: http("http://127.0.0.1:8545"),
  });
  expect(
    await client.readContract({
      address: m.base.asset,
      abi: MockAssetAbi,
      functionName: "balanceOf",
      args: [alice],
    }),
  ).toBe(15_000_000n);
  const wallet = createWalletClient({
    chain: baseSepolia,
    transport: http("http://127.0.0.1:8545"),
  });
  const payload = await client.readContract({
    address: m.lasna.system,
    abi: LocalSystemAbi,
    functionName: "lastPayload",
  });
  const duplicate = await wallet.writeContract({
    address: m.base.callbackProxy,
    abi: LocalProxyAbi,
    functionName: "deliver",
    args: [m.base.executor, m.lasna.engine, payload],
    account: m.localActors.owner,
  });
  await client.waitForTransactionReceipt({ hash: duplicate });
  await page
    .getByRole("link", { name: "Activity & trace", exact: true })
    .click();
  await expect(page.locator(".command-trace")).toHaveCount(1, {
    timeout: 20_000,
  });
  await expect(
    page.getByText("Both exact origin log identities", { exact: false }),
  ).toBeVisible();
  await expect(page.locator(".command-trace > header")).toContainText(
    "Assets reserved",
  );
  await expect(page.locator(".command-trace")).toContainText(
    "1 duplicate acknowledgment(s)",
  );
  await page.locator(".command-hash").click();
  await expect(
    page.getByText("canonical transaction receipt(s) verified.", {
      exact: false,
    }),
  ).toBeVisible({ timeout: 20_000 });
  await expect(page.locator(".trace-evidence")).toContainText(
    "25.00 dUSD actually reserved",
  );
  const dismiss = page.getByRole("button", {
    name: "Dismiss notification",
    exact: true,
  });
  if (await dismiss.isVisible()) await dismiss.click();
  for (const theme of ["light", "dark"] as const) {
    await page.setViewportSize({ width: 1440, height: 1050 });
    await page
      .getByRole("button", {
        name: `${theme === "light" ? "Light" : "Dark"} theme`,
        exact: true,
      })
      .click();
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: 1050 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBeTruthy();
      if (process.env.CAPTURE_UI === "1")
        await page.evaluate(() =>
          window.scrollTo({ top: 0, behavior: "instant" }),
        );
      if (process.env.CAPTURE_UI === "1")
        await page.screenshot({
          path: `evidence/ui/trace-connected-${theme}-${width}.png`,
          fullPage: true,
        });
    }
  }
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.goto("/operator");
  await expect(
    page.getByRole("article", { name: "Base executor", exact: true }),
  ).toContainText("0.001 ETH", { timeout: 20_000 });
  await expect(
    page.getByRole("article", { name: "Engine · local EVM", exact: true }),
  ).toContainText("Watching snapshots", { timeout: 20_000 });
  const funding = page.getByRole("article", {
    name: "Base executor",
    exact: true,
  });
  await funding.getByLabel("Base executor reserve deposit").fill("0.002");
  await funding
    .getByRole("button", { name: "Deposit provider reserve" })
    .click();
  await expect(funding).toContainText("Reserve deposit confirmed", {
    timeout: 20_000,
  });
  await expect(funding).toContainText("0.003 ETH");
  for (const theme of ["light", "dark"] as const) {
    await page.setViewportSize({ width: 1440, height: 1050 });
    await page
      .getByRole("button", {
        name: `${theme === "light" ? "Light" : "Dark"} theme`,
        exact: true,
      })
      .click();
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: 1050 });
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBeTruthy();
      if (process.env.CAPTURE_UI === "1")
        await page.evaluate(() =>
          window.scrollTo({ top: 0, behavior: "instant" }),
        );
      if (process.env.CAPTURE_UI === "1")
        await page.screenshot({
          path: `evidence/ui/funding-connected-${theme}-${width}.png`,
          fullPage: true,
        });
    }
  }
});

test("Lasna RPC outage leaves funded Base claims usable", async ({ page }) => {
  test.setTimeout(120_000);
  await exec(process.execPath, ["--import", "tsx", "tools/local-deploy.ts"]);
  await exec(process.execPath, [
    "--import",
    "tsx",
    "tools/local-demo.ts",
    "--partial",
  ]);
  const m = JSON.parse(await readFile("deployments/local.json", "utf8"));
  await installWallet(page, m.localActors.alice);
  // Base remains the real local deployment; only the independent Lasna read fails.
  const disconnected = {
    ...m,
    environment: "testnet",
    lasna: { ...m.lasna, chainId: 5318007 },
  };
  await page.route("**/deployment.json", (r) =>
    r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(disconnected),
    }),
  );
  await page.route(/lasna-rpc\.rnk\.dev|127\.0\.0\.1:9545/, (r) => r.abort());
  await page.goto("/operator");
  await expect(
    page.getByRole("article", { name: "Lasna engine", exact: true }),
  ).toContainText("Actions disabled", { timeout: 20_000 });
  await expect(
    page.getByRole("article", { name: "Base executor", exact: true }),
  ).toContainText("0.001 ETH");
  await page
    .getByRole("button", { name: "Connect wallet", exact: true })
    .click();
  // Fail only provider-accounting calls after a healthy snapshot. Target reads
  // and claims still use the real Base RPC and must remain independent.
  await page.route("http://127.0.0.1:8545/", async (route) => {
    const request = route.request().postDataJSON();
    if (
      request.method === "eth_call" &&
      request.params?.[0]?.to?.toLowerCase() ===
        m.base.callbackProxy.toLowerCase()
    )
      await route.abort();
    else await route.continue();
  });
  const baseFunding = page.getByRole("article", {
    name: "Base executor",
    exact: true,
  });
  await expect(baseFunding).toContainText("Cached values may be stale", {
    timeout: 25_000,
  });
  await expect(
    baseFunding.getByRole("button", { name: "Deposit provider reserve" }),
  ).toBeDisabled();
  await page.getByRole("link", { name: /^My exits/ }).click();
  await expect(
    page.getByRole("button", { name: "Claim assets", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "Claim assets", exact: true }).click();
  await expect(page.locator(".position > div").nth(2)).toContainText("0.00", {
    timeout: 20_000,
  });
  await expect(page.locator(".position")).toContainText("45.00");
});

test("wrong wallet chain disables writes until switched", async ({ page }) => {
  test.setTimeout(90_000);
  await exec(process.execPath, ["--import", "tsx", "tools/local-deploy.ts"]);
  const m = JSON.parse(await readFile("deployments/local.json", "utf8"));
  await installWallet(page, m.localActors.alice, "0x1");
  await page.goto("/app");
  await expect(page.locator(".environment-bar")).toContainText(
    "Connected deployment",
  );
  await page
    .getByRole("button", { name: "Connect wallet", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Approve shares", exact: true }),
  ).toBeDisabled();
  await page
    .getByRole("button", { name: "Switch network", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Approve shares", exact: true }),
  ).toBeEnabled();
});
