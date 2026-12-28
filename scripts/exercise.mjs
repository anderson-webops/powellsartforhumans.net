// Standalone acceptance harness. The only application imports come from the unpacked tree.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, scryptSync } from "node:crypto";
import { once } from "node:events";
import { readFile, rename } from "node:fs/promises";
import { request } from "node:http";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const [directory, mode, commit] = process.argv.slice(2);
const host = "powellsartforhumans.net";
const entry = "back-end/dist/server.js";
const password = randomBytes(32).toString("hex");
const salt = randomBytes(32).toString("base64url");
const key = scryptSync(password, salt, 64, { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 ** 2 });
const socket = createServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
socket.close();
await once(socket, "close");
const child = spawn(process.execPath, [entry], {
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    CONTACT_TO_EMAIL: "artist@example.org", CONTACT_FROM_EMAIL: "site@example.org",
    CONTACT_SMTP_HOST: "smtp.invalid", CONTACT_SMTP_PORT: "465",
    CONTACT_SMTP_USER: "fixture", CONTACT_SMTP_PASS: randomBytes(16).toString("hex"),
    NODE_ENV: "production", PORT: String(port),
    GALLERY_PASSWORD_HASH: "scrypt-v1." + salt + "." + key.toString("base64url"),
    GALLERY_DATA_DIR: directory
  }
});
let errors = "";
child.stderr.on("data", data => { errors += data; });
const exit = once(child, "exit");
const watchdog = setTimeout(() => child.kill("SIGKILL"), 30000);
const cookie = {};
async function call(path, expected, method = "GET", data, proxyHeaders = {}) {
  const headers = { Host: host, Origin: "https://" + host,
    "X-Forwarded-For": "192.0.2.20", ...cookie, ...proxyHeaders };
  let body;
  if (data instanceof FormData) {
    const response = new Response(data);
    body = Buffer.from(await response.arrayBuffer());
    headers["Content-Type"] = response.headers.get("content-type");
  } else if (data) {
    body = JSON.stringify(data);
    headers["Content-Type"] = "application/json";
  }
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers }, response => {
      const chunks = [];
      response.on("data", chunk => chunks.push(chunk));
      response.on("end", () => {
        if (response.statusCode !== expected) {
          reject(new Error(method + " " + path + " returned " + response.statusCode + " instead of " + expected));
          return;
        }
        const bytes = Buffer.concat(chunks);
        resolve({ bytes, headers: response.headers, text: bytes.toString(), json: () => JSON.parse(bytes) });
      });
    });
    req.on("error", reject);
    req.end(body);
  });
}

try {
  if (mode === "missing") {
    const [code] = await exit;
    assert.ok(code > 0 && errors.includes("ERR_MODULE_NOT_FOUND") && errors.includes("page.js"));
  } else {
    for (let attempt = 0; ; attempt++) {
      try {
        await call("/healthz", 200);
        break;
      } catch (error) {
        if (error.code !== "ECONNREFUSED" || attempt > 120 || child.exitCode !== null) throw error;
        await delay(50);
      }
    }
    const identity = (await call("/deployment.json", 200)).json();
    assert.equal(identity.commit, commit);
    assert.equal(identity.application, host);
    assert.deepEqual((await call("/readyz", 200)).json(), { ...identity, ok: true });
    await call("/admin/", 200);
    await call("/api/admin/works", 401);
    const home = (await call("/", 200)).text;
    assert.match(home, /Orem Rehab/);
    assert.ok(home.includes("/api/contact") && home.includes("@komscreations"));
    for (let attempt = 0; attempt < 8; attempt++) {
      await call("/api/admin/login", 401, "POST", { password: "wrong" }, {
        "X-Forwarded-For": "198.51.100." + (attempt + 1) + ", 192.0.2.10"
      });
    }
    await call("/api/admin/login", 429, "POST", { password }, { "X-Forwarded-For": "192.0.2.10" });
    const login = await call("/api/admin/login", 200, "POST", { password });
    cookie.Cookie = login.headers["set-cookie"][0].split(";")[0];
    cookie["X-Gallery-Token"] = login.json().csrf;
    const list = (await call("/api/admin/works", 200)).json();
    const name = "Acceptance fixture";
    if (mode === "first") {
      assert.equal(list.length, 0);
      const sharp = createRequire(join(process.cwd(), "package.json"))("sharp");
      const input = await sharp({ create: { width: 48, height: 72, channels: 3, background: "#334eff" } }).png().toBuffer();
      const data = new FormData();
      const fields = { title: name, alt: "Blue rectangle", medium: "", collection: "art" };
      for (const [field, value] of Object.entries(fields)) data.set(field, value);
      data.set("image", new Blob([input], { type: "image/png" }), "private.png");
      const work = (await call("/api/admin/works", 201, "POST", data)).json();
      assert.equal(work.published, null);
      await call("/media/" + work.id + "/full", 404);
      await call("/api/admin/works/" + work.id, 200, "PATCH",
        { ...fields, revision: work.revision, action: "publish", permission: true });
    } else {
      assert.equal(list.length, 1);
      assert.ok(home.includes(name));
      assert.equal(list[0].title, name);
      const image = await call("/media/" + list[0].id + "/full", 200);
      assert.equal(image.headers["content-type"], "image/webp");
      assert.match(image.headers["cache-control"], /no-store/);
      assert.equal(image.bytes.toString("ascii", 8, 12), "WEBP");
    }
    await call("/api/admin/logout", 204, "POST");
    await call("/api/admin/works", 401);
    if (mode === "upgrade") {
      const file = join(directory, "gallery.sqlite");
      await rename(file, file + ".offline");
      try {
        await call("/healthz", 200);
        await call("/readyz", 503);
      } finally { await rename(file + ".offline", file); }
      await call("/readyz", 200);
    }
    child.kill("SIGTERM");
    assert.deepEqual(await exit, [0, null]);
    assert.equal((await readFile(join(directory, "gallery.sqlite"))).toString("ascii", 0, 15), "SQLite format 3");
  }
  console.log("Passed runtime scenario", mode);
} finally {
  clearTimeout(watchdog);
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}
