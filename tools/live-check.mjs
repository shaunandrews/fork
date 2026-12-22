// Live, instant and remembered: a two-browser check on a local scenario server (speed plan steps 3–5).
//   node tools/live-check.mjs
// Sam and Maya (two browsers, phone size) open the shopping list. Sam ticks an item: it must show on
// Sam's screen at once and on Maya's by itself. Sam votes on Week the same way. Then Sam reopens Fork:
// the list must show from remembered data with no splash, before the server answers.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const PORT = 4191;
const BASE = `http://127.0.0.1:${PORT}`;

function loadPlaywright() {
  for (const dir of [root, join(homedir(), ".cache", "pr-screenshots")]) {
    const manifest = join(dir, "package.json");
    if (!existsSync(manifest)) continue;
    try {
      return createRequire(manifest)("playwright");
    } catch {}
  }
  throw new Error("Playwright not found (see tools/shoot.mjs).");
}

function startServer() {
  return new Promise((resolve, reject) => {
    const child = spawn("sf", ["dev", "--port", String(PORT), "--no-watch"], { cwd: root, env: { ...process.env, FORK_SCENARIOS: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let log = "";
    const onData = (b) => {
      log += b.toString();
      const m = log.match(/Open this private URL: (\S+)/);
      if (m) resolve({ child, capabilityUrl: m[1] });
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("exit", (c) => reject(new Error(`sf dev exited (${c}):\n${log}`)));
    setTimeout(() => reject(new Error(`sf dev didn't start:\n${log}`)), 60_000);
  });
}

/** Time from the tap to the screen changing, measured inside the page (so test-driver overhead doesn't count). */
async function inPage(page, target, probe) {
  const handle = await target.elementHandle();
  return page.evaluate(
    ([el, probeSrc]) =>
      new Promise((resolve) => {
        const read = new Function(`return (${probeSrc})()`);
        const was = read();
        const t = performance.now();
        const obs = new MutationObserver(() => {
          if (read() !== was) (obs.disconnect(), resolve(Math.round(performance.now() - t)));
        });
        obs.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
        setTimeout(() => (obs.disconnect(), resolve(99999)), 8000);
        el.click();
      }),
    [handle, probe.toString()],
  );
}

const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};

const { chromium } = loadPlaywright();
const { child, capabilityUrl } = await startServer();
// Real Chrome on the Mac's GPU: software WebGL is so slow the 3D blocks the page and taps look slow.
const browser = await chromium.launch({ channel: "chrome", args: ["--use-angle=metal"] }).catch(() => chromium.launch());
try {
  const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
  const ctxA = await browser.newContext(phone);
  const ctxB = await browser.newContext(phone);
  for (const c of [ctxA, ctxB]) await (await c.newPage()).goto(capabilityUrl);
  // Seed a known world.
  const seedPage = await ctxA.newPage();
  await seedPage.goto(`${BASE}/dev`);
  await seedPage.getByTestId("dev-seed").click();
  await seedPage.getByTestId("dev-seeded").waitFor({ timeout: 20_000 });
  await seedPage.close();

  const sam = await ctxA.newPage();
  const maya = await ctxB.newPage();
  await sam.goto(`${BASE}/list?guest=sam`);
  await maya.goto(`${BASE}/list?guest=maya`);
  const rows = (p) => p.locator('[data-component="ListRow"] [aria-pressed]');
  await rows(sam).first().waitFor({ timeout: 20_000 });
  await rows(maya).first().waitFor({ timeout: 20_000 });
  await sam.waitForTimeout(1500);
  if (process.env.DEBUG) {
    sam.on("console", (m) => console.log("[sam]", m.type(), m.text()));
    sam.on("pageerror", (e) => console.log("[sam error]", e.message));
    console.log("remembered keys:", await sam.evaluate(() => Object.keys(localStorage)));
  }

  // ---- tick an item: instant for Sam, live for Maya ----
  const row = sam.locator('[data-component="ListRow"] [aria-pressed="false"]').first();
  const name = (await row.innerText()).split("\n")[0].trim();
  const instantMs = await inPage(sam, row, () => [...document.querySelectorAll('[data-component="ListRow"] [aria-pressed="true"]')].length);
  const mine = sam.locator('[data-component="ListRow"] [aria-pressed="true"]', { hasText: name });
  check("Sam's tick shows at once", instantMs < 300, `${instantMs} ms for "${name}"`);
  const theirs = maya.locator('[data-component="ListRow"] [aria-pressed="true"]', { hasText: name });
  const t1 = Date.now();
  const arrived = await theirs.first().waitFor({ timeout: 8000 }).then(() => true, () => false);
  check("Maya sees Sam's tick without refreshing", arrived, `${Date.now() - t1} ms`);
  await sam.waitForTimeout(1500);
  check("Sam's tick stays after the server confirms", (await mine.count()) > 0);

  // ---- vote: instant for Sam, live for Maya ----
  await sam.goto(`${BASE}/?guest=sam`);
  await maya.goto(`${BASE}/?guest=maya`);
  const open = (p) => p.locator('[data-component="DayRow"]').first();
  await open(sam).waitFor({ timeout: 20_000 });
  await open(maya).waitFor({ timeout: 20_000 });
  await open(sam).click();
  await open(maya).click();
  const vote = (p) => p.locator('[data-component="VoteButton"]').first();
  await vote(sam).waitFor({ timeout: 10_000 });
  await vote(maya).waitFor({ timeout: 10_000 });
  await sam.waitForTimeout(800);
  const before = await vote(sam).innerText();
  const pressedBefore = await vote(sam).getAttribute("aria-pressed");
  const voteMs = await inPage(sam, vote(sam), () => document.querySelector('[data-component="VoteButton"]')?.textContent?.trim());
  check("Sam's vote shows at once", voteMs < 300, `${voteMs} ms, ${before.trim()} → ${(await vote(sam).innerText()).trim()}, was pressed ${pressedBefore}`);
  const want = (await vote(sam).innerText()).trim();
  const t3 = Date.now();
  const seen = await maya.waitForFunction(([w]) => document.querySelector('[data-component="VoteButton"]')?.textContent?.trim() === w, [want], { timeout: 8000 }).then(() => true, () => false);
  check("Maya sees Sam's vote without refreshing", seen, `${Date.now() - t3} ms`);

  // ---- pick a meal: Maya's open list gains its groceries (the original bug) ----
  await maya.goto(`${BASE}/list?guest=maya`);
  await rows(maya).first().waitFor({ timeout: 20_000 });
  await maya.waitForTimeout(800);
  const countBefore = await maya.locator('[data-component="ListRow"]').count();
  await sam.goto(`${BASE}/?guest=sam`);
  await sam.locator('[data-component="DayRow"]').nth(2).click(); // Friday-ish: Beef tacos and Chickpea curry, nothing picked
  const sheet = sam.getByRole("dialog");
  await sheet.getByText("Beef tacos", { exact: true }).first().click();
  const pickBtn = sheet.getByRole("button", { name: /^Pick for/ }).first();
  await pickBtn.waitFor({ timeout: 8000 });
  const pickMs = await inPage(sam, pickBtn, () => !!document.querySelector('button') && [...document.querySelectorAll("button")].some((b) => b.textContent?.trim() === "Unpick"));
  check("Sam's pick shows at once", pickMs < 300, `${pickMs} ms`);
  const t5 = Date.now();
  const grew = await maya
    .waitForFunction((n) => document.querySelectorAll('[data-component="ListRow"]').length > n, countBefore, { timeout: 10_000 })
    .then(() => true, () => false);
  check("Maya's open list gains the picked meal's groceries by itself", grew, `${countBefore} → ${await maya.locator('[data-component="ListRow"]').count()} rows, ${Date.now() - t5} ms`);

  // ---- a refused tap flips back and says why ----
  await sam.goto(`${BASE}/list?guest=sam`);
  await rows(sam).first().waitFor({ timeout: 20_000 });
  await sam.waitForTimeout(800);
  await sam.route("**/__zero/run**", async (r) => {
    if ((r.request().postData() ?? "").includes("setChecked")) return r.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { message: "Refused for the test." } }) });
    return r.continue();
  });
  await sam.routeWebSocket(/realtime|_ws|cast/, (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((m) => (typeof m === "string" && m.includes("setChecked") ? ws.send(JSON.stringify({ id: JSON.parse(m).id, error: "Refused for the test." })) : server.send(m)));
  });
  await sam.reload();
  await rows(sam).first().waitFor({ timeout: 20_000 });
  await sam.waitForTimeout(1500);
  const target = sam.locator('[data-component="ListRow"] [aria-pressed="false"]').first();
  const label = (await target.innerText()).split("\n")[0].trim();
  await target.click();
  const flippedBack = await sam
    .waitForFunction((n) => [...document.querySelectorAll('[data-component="ListRow"] [aria-pressed="false"]')].some((e) => e.textContent?.includes(n)) && !!document.querySelector('[role="alert"]'), label, { timeout: 8000 })
    .then(() => true, () => false);
  check("A refused tick flips back and shows an error", flippedBack, flippedBack ? (await sam.locator('[role="alert"]').first().innerText()) : "");
  await sam.unroute("**/__zero/run**");

  // ---- reopen: remembered data, no splash ----
  await sam.goto(`${BASE}/list?guest=sam`);
  await rows(sam).first().waitFor({ timeout: 20_000 });
  await sam.waitForTimeout(1000);
  // Hold back the server's answers (HTTP and the realtime socket) so only remembered data can fill the screen.
  const hold = async (r) => {
    await new Promise((res) => setTimeout(res, 3000));
    await r.continue().catch(() => {});
  };
  await ctxA.route("**/__zero/run**", hold);
  await ctxA.routeWebSocket(/realtime|_ws|cast/, async (ws) => {
    await new Promise((res) => setTimeout(res, 3000));
    ws.connectToServer();
  });
  const reopened = await ctxA.newPage();
  const t4 = Date.now();
  await reopened.goto(`${BASE}/list?guest=sam`, { waitUntil: "commit" });
  const shown = await reopened.locator('[data-component="ListRow"]').first().waitFor({ timeout: 2500 }).then(() => true, () => false);
  check("Reopening shows the remembered list before the server answers", shown, `${Date.now() - t4} ms`);
  const splash = await reopened.locator(".fork-splash").count();
  check("No splash when remembered data exists", splash === 0);
  // Control: the same reopen with nothing remembered has to wait for the server.
  await reopened.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("fork:")).forEach((k) => localStorage.removeItem(k)));
  const cold = await ctxA.newPage();
  const tc = Date.now();
  await cold.goto(`${BASE}/list?guest=sam`, { waitUntil: "commit" });
  await cold.locator('[data-component="ListRow"]').first().waitFor({ timeout: 20_000 });
  console.log(`      (control: with nothing remembered the list took ${Date.now() - tc} ms)`);
} finally {
  await browser.close();
  child.kill();
}
const failed = results.filter((r) => !r.ok).length;
console.log(failed ? `${failed} failed` : "All passed");
process.exit(failed ? 1 : 0);
