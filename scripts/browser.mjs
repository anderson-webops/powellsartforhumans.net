import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { request } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { chromium } from "playwright";
import sharp from "sharp";
import { passwordHash } from "../back-end/dist/auth.js";
import { fixtureFiles } from "../test/fixture.mjs";

const origin = "https://powellsartforhumans.net";
const collector = "https://analytics.powellsartforhumans.net/api/send";
const samples = [];
const problems = [];
const password = randomBytes(24).toString("base64url");
const built = await fixtureFiles();
const inquiries = [];
const { app, library } = built.createApp({ origin, sendContact: async data => {
  if (data.message === "Temporary failure") throw new Error("Offline");
  inquiries.push(data);
}, hash: await passwordHash(password), directory: built.directory });
const server = await new Promise(resolve => {
  const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
});
const chrome = process.platform === "darwin" ? { channel: "chrome" } : {};
const out = process.env.PLAYWRIGHT_OUTPUT;
const analyticsPort = Number(process.env.TEST_COLLECTOR_PORT || 0);
const require = createRequire(import.meta.url);

// Exercise the canonical HTTPS origins, secure cookies and CSP entirely on loopback.
async function proxy(route, port) {
  const source = route.request();
  const url = new URL(source.url());
  const headers = { ...await source.allHeaders(), host: url.host, "accept-encoding": "identity",
    "x-forwarded-for": "192.0.2.20" };
  const response = await new Promise((resolve, reject) => {
    const local = request({ host: "127.0.0.1", port, path: url.pathname + url.search,
      method: source.method(), headers }, message => {
      const parts = [];
      message.on("data", chunk => parts.push(chunk));
      message.on("end", () => {
        const headers = Object.fromEntries(Object.entries(message.headers)
          .filter(([key]) => !["connection", "keep-alive", "transfer-encoding"].includes(key))
          .map(([key, value]) => [key, Array.isArray(value) ? value.join("\n") : value]));
        resolve({ status: message.statusCode, headers, body: Buffer.concat(parts) });
      });
    });
    local.on("error", reject);
    local.end(source.postDataBuffer());
  });
  await route.fulfill(response);
}

let browser;
try {
  if (out) await mkdir(out, { recursive: true });
  browser = await chromium.launch(chrome);
  const context = await browser.newContext({ reducedMotion: "reduce", serviceWorkers: "block" });
  await context.addInitScript({ path: require.resolve("axe-core/axe.min.js") });
  context.setDefaultTimeout(7000);
  await context.route("**/*", async route => {
    const req = route.request();
    try {
      if (new URL(req.url()).origin === origin) return await proxy(route, server.address().port);
      if (req.url() === collector) {
        const headers = await req.allHeaders();
        const observation = { origin: headers.origin, referrer: headers.referer, cookie: headers.cookie, body: req.postDataJSON() };
        samples.push(observation);
        if (analyticsPort) await proxy(route, analyticsPort);
        else await route.fulfill({ status: 204, headers: { "access-control-allow-origin": origin } });
        return;
      }
      problems.push("Unexpected external request to " + new URL(req.url()).origin);
    } catch (error) { problems.push(error.message); }
    await route.abort();
  });
  const page = await context.newPage();
  const admin = await context.newPage();
  for (const tab of [page, admin]) {
    tab.on("pageerror", error => problems.push(error.message));
    tab.on("console", msg => {
      if (msg.type() === "error" && !msg.text().includes("Failed to load resource")) problems.push(msg.text());
    });
  }
  const resize = (tab, width) => tab.setViewportSize({ width, height: width < 500 ? 844 : 960 });
  async function check(tab, name, width, audit = true) {
    await resize(tab, width);
    await tab.evaluate(() => document.fonts.ready);
    const report = await tab.evaluate(async audit => {
      const errors = [];
      if (document.documentElement.scrollWidth > innerWidth) errors.push("horizontal overflow");
      for (const node of document.querySelectorAll("img[src]")) {
        if (node.getClientRects().length && node.complete && !node.naturalWidth) errors.push(node.currentSrc);
      }
      if (audit) {
        const result = await window.axe.run(document, {
          runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] }
        });
        for (const hit of result.violations) errors.push([hit.id, ...hit.nodes.map(node => node.target.join(" "))]);
      }
      return errors;
    }, audit);
    if (out) await tab.screenshot({ path: join(out, name + "-" + width + ".png"), fullPage: !name.includes("dialog") });
    if (report.length) problems.push({ name, width, report });
    console.log(name, width, JSON.stringify(report));
  }
  const button = (name, tab = admin) => tab.getByRole("button", { name, exact: true });
  async function visit(load) {
    const count = samples.length;
    const received = page.waitForResponse(response =>
      response.url() === collector && response.request().method() === "POST", { timeout: 20000 });
    const [, response] = await Promise.all([load(), received]);
    assert.ok(response.ok(), "Expected the collector to accept the pageview");
    assert.equal(samples.length, count + 1, "Expected one pageview per visit");
  }
  await visit(() => page.goto(origin + "/?private=test#top"));
  assert.equal(await page.locator(".gallery").count(), 0);
  for (const width of [1440, 768, 390, 320]) await check(page, "home", width, width !== 768);
  await page.locator('[data-topic="group"]').click();
  assert.equal(await page.locator("#topic").inputValue(), "group");
  const question = "A class for 8? Drawing & painting, please.";
  await page.locator("#message").fill(question);
  await page.locator("#email").fill("visitor@example.org");
  await check(page, "contact", 390);
  await page.locator("#compose").click();
  await page.getByText("Your message was sent to Kom.").waitFor({ timeout: 4000 });
  assert.deepEqual(inquiries, [{ topic: "group", message: question, email: "visitor@example.org" }]);
  assert.equal(await page.locator("#message").inputValue(), "");
  await page.locator("#email").fill("visitor@example.org");
  await page.locator("#message").fill("Temporary failure");
  await page.locator("#compose").click();
  await page.getByText(/Couldn’t send/).waitFor({ timeout: 4000 });
  assert.equal(await page.locator("#message").inputValue(), "Temporary failure");
  assert.equal(samples.length, 1);
  const first = samples[0];
  assert.deepEqual(first.body, { type: "event", payload: { hostname: "powellsartforhumans.net", url: "/",
    website: "bfe3cbfa-2fdd-4478-9b66-a11f8d5bcc5b", title: await page.title() } });
  assert.equal(first.cookie, undefined);
  assert.equal(first.referrer, undefined);
  assert.equal(first.origin, origin);
  await admin.goto(origin + "/admin/");
  await admin.getByLabel("Password").waitFor();
  await check(admin, "signin", 320);
  await admin.getByLabel("Password").fill(password);
  await button("Sign in").click();
  const add = button("Add artwork");
  await add.waitFor();
  await check(admin, "library-empty", 1440);
  assert.equal(samples.length, 1);
  for (const [i, title, collection] of [[0, "Blue bands", "art"], [1, "Rings", "art"], [2, "Color study", "club"]]) {
    await add.click();
    if (i === 0) {
      await check(admin, "upload", 1440);
      await check(admin, "upload", 320);
    }
    const [width, height] = i === 1 ? [480, 800] : [920, 560];
    const pixels = Buffer.alloc(width * height * 3);
    const colors = [[34, 79, 132], [50, 163, 165], [255, 225, 146], [246, 119, 78], [147, 56, 96]];
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const metric = i === 1 ? Math.hypot(x - width / 3, y - height / 3) : y + x * i * 0.28 + Math.sin(x / 98) * 42;
        pixels.set(colors[(Math.floor(metric / 89) + colors.length) % colors.length], 3 * (y * width + x));
      }
    }
    const sample = await sharp(pixels, { raw: { width, height, channels: 3 } }).png().toBuffer();
    await admin.locator('input[type="file"]').setInputFiles({ name: "fixture.png", mimeType: "image/png", buffer: sample });
    await admin.locator('select[name="collection"]').selectOption(collection);
    await admin.locator('[name="title"]').fill(title);
    await admin.locator('[name="medium"]').fill("Test pattern");
    await admin.locator('[name="alt"]').fill("Five bands in navy, teal, yellow, orange and violet");
    await button("Save private draft").click();
    await admin.locator("img.review").waitFor();
    const publish = button("Publish");
    assert.equal(await publish.isDisabled(), true);
    if (i === 0) {
      await visit(() => page.reload());
      assert.equal(await page.locator(".gallery").count(), 0);
      await check(admin, "review", 390);
      await admin.reload();
      await admin.getByRole("button", { name: /Blue bands Private draft/ }).click();
    }
    await admin.getByRole("checkbox").check();
    await admin.locator('[name="medium"]').fill("Digital");
    assert.equal(await publish.isDisabled(), true);
    await admin.getByRole("checkbox").check();
    await publish.click();
    await add.waitFor();
    if (i === 1) await resize(admin, 1440);
  }
  await check(admin, "library", 390);
  await check(admin, "library", 1440);
  await visit(() => page.goto(origin));
  assert.equal(await page.locator("#artwork .gallery a").count(), 2);
  assert.equal(await page.locator("#about .gallery a").count(), 1);
  await check(page, "collections", 1440);
  await check(page, "collections", 390);
  await page.locator("#artwork .gallery a").first().click();
  await check(page, "viewer-dialog", 390);
  assert.match(await page.locator("#viewer figcaption").textContent(), /Rings/);
  await page.keyboard.press("ArrowRight");
  assert.match(await page.locator("#viewer figcaption").textContent(), /Blue bands/);
  await page.keyboard.press("Escape");
  await admin.getByRole("button", { name: /Blue bands Published/ }).click();
  await button("Unpublish").click();
  await admin.getByRole("button", { name: /Blue bands Private draft/ }).click();
  await button("Delete image").click();
  await check(admin, "delete-dialog", 320);
  await button("Cancel").click();
  await button("Delete image").click();
  await button("Delete permanently").click();
  await add.waitFor();
  assert.equal(await admin.locator(".library li").count(), 2);
  const beforeLogout = samples.length;
  await button("Sign out").click();
  await admin.getByLabel("Password").waitFor();
  assert.equal(await admin.evaluate(async () => (await fetch("/api/admin/works")).status), 401);
  assert.equal(samples.length, beforeLogout);
  const noScript = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: "block" });
  await noScript.route("**/*", route => new URL(route.request().url()).origin === origin ?
    proxy(route, server.address().port) : route.abort());
  const reader = await noScript.newPage();
  await reader.goto(origin);
  assert.equal(await reader.locator("#artwork .gallery a").count(), 1);
  await reader.locator('[data-topic="lesson"]').click();
  await reader.locator("#email").fill("reader@example.org");
  await reader.locator("#message").fill("Without JavaScript");
  const [nativeResponse] = await Promise.all([reader.waitForResponse(response =>
    response.url().endsWith("/api/contact")), reader.locator("#compose").click()]);
  assert.equal(nativeResponse.status(), 200);
  await reader.getByText("Your message was sent to Kom.").waitFor({ timeout: 4000 });
  assert.equal(inquiries[1].message, "Without JavaScript");
  await noScript.close();
  for (const key of ["doNotTrack", "globalPrivacyControl"]) {
    const tab = await context.newPage();
    await tab.addInitScript(key => Object.defineProperty(navigator, key, { value: key === "doNotTrack" ? "1" : true }), key);
    await tab.goto(origin, { waitUntil: "networkidle" });
    await tab.close();
  }
  assert.equal(samples.length, beforeLogout);
  assert.deepEqual(problems, []);
  console.log("Browser checks passed with", samples.length, analyticsPort ? "loopback events" : "intercepted events");
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  library.close();
  await built.dispose();
}
