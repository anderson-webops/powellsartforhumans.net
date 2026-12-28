import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { symlink } from "node:fs/promises";
import { request } from "node:http";
import { join, resolve } from "node:path";
import test from "node:test";
import { fixtureFiles } from "./fixture.mjs";
import sharp from "sharp";
import { createApp } from "../back-end/dist/app.js";
import { passwordHash } from "../back-end/dist/auth.js";
import { Library } from "../back-end/dist/library.js";
import { contactMailer } from "../back-end/dist/contact.js";
import { renderHome } from "../back-end/dist/page.js";

const origin = "https://powellsartforhumans.net";
const host = new URL(origin).host;
const password = randomBytes(32).toString("hex");
const hash = await passwordHash(password);
const details = { title: "Blue <Sky> & Lake", collection: "art", medium: "Ink", alt: "Two waves under a cloud" };
const picture = await sharp({ create: { width: 90, height: 45, channels: 3, background: "#3f72df" } })
  .jpeg().withExif({ IFD0: { Artist: "private-test-metadata" } }).toBuffer();

function postImage(photo = picture, type = "image/jpeg", fields = details) {
  const form = new FormData();
  form.append("image", new Blob([photo], { type }), "sensitive-filename.jpg");
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  return form;
}

async function fixture(t, development = false, sendContact) {
  const built = await fixtureFiles();
  const { directory } = built;
  t.after(built.dispose);
  const instance = { cookie: "", csrf: "" };
  const websiteOrigin = development ? "http://127.0.0.1" : origin;
  let endpoint;
  let server;
  let library;
  async function start() {
    const created = built.createApp({ directory, origin: websiteOrigin, hash, development, sendContact });
    library = created.library;
    await new Promise(done => { server = created.app.listen(0, "127.0.0.1", done); });
    endpoint = "http://127.0.0.1:" + server.address().port;
  }
  async function stop() {
    await new Promise(done => server.close(done));
    library.close();
  }
  await start();
  t.after(stop);
  instance.restart = async () => { await stop(); await start(); };
  instance.closeDatabase = () => library.close();
  instance.directory = directory;
  instance.call = async function (path, { method = "GET", data, headers = {}, anonymous = false, client = "192.0.2.10" } = {}) {
    const all = { Host: new URL(websiteOrigin).host, Origin: websiteOrigin,
      ...(!anonymous && { Cookie: instance.cookie, "X-Gallery-Token": instance.csrf }), ...headers };
    // Model the trusted proxy appending the connecting client after caller-supplied values.
    if (client) all["X-Forwarded-For"] = [headers["X-Forwarded-For"], client].filter(Boolean).join(", ");
    let body;
    if (data instanceof URLSearchParams) {
      all["Content-Type"] = "application/x-www-form-urlencoded";
      body = data.toString();
    } else if (data instanceof FormData) {
      const response = new Response(data);
      all["Content-Type"] = response.headers.get("content-type");
      body = Buffer.from(await response.arrayBuffer());
    } else if (data) {
      all["Content-Type"] = "application/json";
      body = JSON.stringify(data);
    }
    return new Promise((done, reject) => {
      const req = request(endpoint + path, { method, headers: all }, res => {
        const chunks = [];
        res.on("data", chunk => chunks.push(chunk));
        res.on("end", () => {
          const bytes = Buffer.concat(chunks);
          done({ status: res.statusCode, headers: res.headers, bytes, text: bytes.toString(), json: () => JSON.parse(bytes) });
        });
      });
      req.on("error", reject);
      req.end(body);
    });
  };
  instance.post = (path, data, headers) => instance.call("/api/admin/" + path, { method: "POST", data, headers });
  instance.change = (work, action, fields = {}) => instance.call("/api/admin/works/" + work.id, {
    method: "PATCH", data: { ...details, revision: work.revision, action, ...fields }
  });
  instance.login = async (client = "192.0.2.10") => {
    const login = await instance.call("/api/admin/login", { method: "POST", data: { password }, client });
    assert.equal(login.status, 200);
    const cookie = login.headers["set-cookie"][0];
    for (const item of [development ? "gallery-local=" : "__Host-gallery=", "HttpOnly", "SameSite=Strict", "Path=/"]) assert.ok(cookie.includes(item));
    if (!development) assert.ok(cookie.includes("Secure"));
    instance.cookie = cookie.split(";")[0];
    instance.csrf = login.json().csrf;
    assert.ok(instance.csrf);
  };
  return instance;
}

test("public routing, source separation and contact without approved images", async t => {
  const app = await fixture(t);
  const home = await app.call("/");
  assert.equal(home.status, 200);
  assert.match(home.text, /I led the art club at Orem Rehab/);
  assert.ok(home.text.includes("https://www.instagram.com/komscreations/"));
  assert.ok(home.text.includes('action="/api/contact"'));
  assert.doesNotMatch(home.text, /mailto:|will forward/);
  assert.doesNotMatch(home.text, /\/media\/|\{\{|class="gallery"/);
  assert.match(home.headers["content-security-policy"], /frame-ancestors 'none'/);
  assert.equal((await app.call("/admin/")).headers["x-robots-tag"], "noindex, nofollow");
  assert.equal((await app.call("/readyz")).json().ok, true);
  assert.equal((await app.call("/healthz")).status, 200);
  assert.equal((await app.call("/deployment.json")).json().application, host);
  for (const path of ["/.site-git/config", "/.ai-work/INDEX.md", "/admin/editor.js", "/gallery.sqlite", "/back-end/dist/site.json", "/no-such-page"]) {
    assert.equal((await app.call(path)).status, 404);
  }
  assert.equal((await app.call("/", { headers: { Host: "unrelated.invalid" } })).status, 421);
});

test("readiness follows storage independently of liveness and rejects linked files", async t => {
  const app = await fixture(t);
  app.closeDatabase();
  assert.equal((await app.call("/readyz")).status, 503);
  assert.equal((await app.call("/healthz")).status, 200);
  await symlink(join(app.directory, "gallery.sqlite"), join(app.directory, "gallery.sqlite-journal"));
  assert.throws(() => new Library(app.directory, false), /regular files/);
});

test("private library, origin and token checks, forced logout and login throttling", async t => {
  const app = await fixture(t);
  assert.equal((await app.call("/api/admin/works")).status, 401);
  assert.equal((await app.post("works", postImage())).status, 401);
  assert.equal((await app.post("login", { password }, { Origin: "https://other.invalid" })).status, 403);
  await app.login();
  assert.equal((await app.post("works", postImage(), { "X-Gallery-Token": "" })).status, 403);
  assert.equal((await app.post("works", postImage(), { Origin: "https://other.invalid" })).status, 403);
  assert.equal((await app.post("logout")).status, 204);
  assert.equal((await app.call("/api/admin/works")).status, 401);
  for (let attempt = 0; attempt < 8; attempt++) assert.equal((await app.post("login", { password: "wrong" })).status, 401);
  assert.equal((await app.post("login", { password })).status, 429);
});

test("anonymous failures leave an independent client able to sign in", async t => {
  const app = await fixture(t);
  for (let attempt = 0; attempt < 8; attempt++) {
    const result = await app.call("/api/admin/login", {
      method: "POST", data: { password: "wrong" }, client: "192.0.2.10",
      headers: { "X-Forwarded-For": "198.51.100." + (attempt + 1), "X-Real-IP": "203.0.113." + (attempt + 1) }
    });
    assert.equal(result.status, 401);
  }
  const blocked = await app.post("login", { password });
  assert.equal(blocked.status, 429);
  assert.ok(Number(blocked.headers["retry-after"]) > 890);
  await app.login("198.51.100.20");
  assert.equal((await app.call("/api/admin/works")).status, 200);
  assert.equal((await app.post("login", { password })).status, 429);
  assert.equal((await app.call("/")).status, 200);
});

test("address aliases and IPv6 rotation share their client's login limit", async t => {
  const app = await fixture(t);
  for (const client of ["192.0.2.10", "::ffff:192.0.2.10", "0:0:0:0:0:ffff:c000:20a", "192.0.2.10",
    "::ffff:c000:20a", "192.0.2.10", "::ffff:192.0.2.10", "192.0.2.10"]) {
    assert.equal((await app.call("/api/admin/login", { method: "POST", data: { password: "wrong" }, client })).status, 401);
  }
  assert.equal((await app.post("login", { password })).status, 429);
  for (let index = 1; index <= 8; index++) {
    const client = "2001:0db8:0010:0020:0:0:0:" + index;
    assert.equal((await app.call("/api/admin/login", { method: "POST", data: { password: "wrong" }, client })).status, 401);
  }
  assert.equal((await app.call("/api/admin/login", {
    method: "POST", data: { password }, client: "2001:db8:10:20::99"
  })).status, 429);
  await app.login("2001:db8:10:21::1");
});

test("production login requires a usable forwarded client and development ignores forwarding", async t => {
  const production = await fixture(t);
  for (const client of [null, "unknown", "127.0.0.2", "::1", "::", "0.0.0.0", "::ffff:127.0.0.1",
    "::ffff:0.0.0.0", "[2001:db8::1]", "192.0.2.1:80"]) {
    const result = await production.call("/api/admin/login", { method: "POST", data: { password }, client });
    assert.equal(result.status, 503);
    assert.equal(result.headers["set-cookie"], undefined);
  }
  await production.login();
  const development = await fixture(t, true);
  for (let attempt = 1; attempt <= 8; attempt++) {
    assert.equal((await development.call("/api/admin/login", {
      method: "POST", data: { password: "wrong" }, client: "192.0.2." + attempt
    })).status, 401);
  }
  assert.equal((await development.post("login", { password })).status, 429);
});

test("password verification stays serialized across clients", async t => {
  const app = await fixture(t);
  const results = await Promise.all(Array.from({ length: 4 }, (_, index) => app.call("/api/admin/login", {
    method: "POST", data: { password: "wrong-but-valid-length" }, client: "192.0.2." + (index + 1)
  })));
  assert.equal(results.filter(result => result.status === 401).length, 1);
  assert.equal(results.filter(result => result.status === 429).length, 3);
  for (const result of results.filter(result => result.status === 429)) assert.equal(result.headers["retry-after"], "2");
  await app.login("198.51.100.20");
});

test("only the immediate loopback proxy can supply client identity", async t => {
  const app = await fixture(t);
  for (const client of ["127.0.0.2", "::1", "::ffff:127.0.0.1"]) {
    const result = await app.call("/api/admin/login", {
      method: "POST", data: { password }, client,
      headers: { "X-Forwarded-For": "198.51.100.7" }
    });
    assert.equal(result.status, 503);
    assert.equal(result.headers["set-cookie"], undefined);
  }
  await app.login();
});

test("a full client history still admits a fresh legitimate client", async t => {
  const app = await fixture(t);
  for (let index = 0; index < 1100; index++) {
    const client = "198.18." + Math.floor(index / 256) + "." + (index % 256);
    assert.equal((await app.call("/api/admin/login", { method: "POST", data: { password: "wrong" }, client })).status, 401);
  }
  await app.login("198.51.100.20");
});

test("draft and approval survive restarts, publication is revocable and revision-safe", async t => {
  const app = await fixture(t);
  await app.login();
  const created = await app.post("works", postImage());
  assert.equal(created.status, 201, created.text);
  const work = created.json();
  const url = "/media/" + work.id;
  assert.equal(work.published, null);
  assert.doesNotMatch(created.text, /sensitive-filename|private-test-metadata/);
  assert.equal((await app.call(url + "/thumb")).status, 404);
  assert.equal((await app.call(url + "/full")).status, 404);
  assert.equal((await app.call("/api/admin" + url + "/full", { anonymous: true })).status, 401);
  const preview = await app.call("/api/admin" + url + "/full");
  const info = await sharp(preview.bytes).metadata();
  assert.equal(info.format, "webp");
  assert.equal(info.exif, undefined);
  assert.equal(info.xmp, undefined);
  assert.equal((await app.change(work, "publish")).status, 400);
  assert.equal((await app.change(work, "publish", { permission: "true" })).status, 400);
  await app.restart();
  assert.equal((await app.call("/api/admin/works")).status, 401);
  assert.doesNotMatch((await app.call("/")).text, /Two waves/);
  await app.login();
  assert.deepEqual((await app.call("/api/admin/works")).json(), [work]);
  const published = (await app.change(work, "publish", { permission: true })).json();
  assert.ok(published.published);
  assert.equal((await app.change(work, "save")).status, 409);
  assert.equal((await app.change(published, "delete")).status, 409);
  await app.restart();
  const page = await app.call("/");
  assert.match(page.text, /Blue &lt;Sky&gt; &amp; Lake/);
  assert.ok(page.text.indexOf("Two waves") > page.text.indexOf('id="artwork"'));
  assert.doesNotMatch(page.text, /<Sky>|sensitive-filename|private-test-metadata/);
  const publicImage = await app.call(url + "/full");
  assert.deepEqual(publicImage.bytes, preview.bytes);
  assert.match(publicImage.headers["cache-control"], /no-store/);
  assert.equal((await app.call(url + "/thumb")).status, 200);
  await app.login();
  const saved = (await app.change(published, "save", { collection: "club" })).json();
  assert.equal(saved.published, null);
  assert.equal((await app.call(url + "/full")).status, 404);
  const club = (await app.change(saved, "publish", { collection: "club", permission: true })).json();
  const moved = (await app.call("/")).text;
  assert.match(moved, /id="orem">Orem Rehab art club/);
  assert.ok(moved.indexOf("Two waves") < moved.indexOf('id="artwork"'));
  const hidden = (await app.change(club, "hide")).json();
  assert.equal((await app.call(url + "/thumb")).status, 404);
  assert.equal((await app.change(hidden, "delete")).status, 200);
  assert.equal((await app.call("/api/admin" + url + "/full")).status, 404);
  assert.deepEqual((await app.call("/api/admin/works")).json(), []);
});

test("invalid images, unsupported types, oversized files and invalid metadata stay out", async t => {
  const app = await fixture(t);
  await app.login();
  for (const [payload, code] of [
    [postImage("<svg/>", "image/svg+xml"), 415], [postImage("<svg/>"), 415],
    [postImage(picture, "image/png"), 415], [postImage(picture.subarray(0, 32)), 422],
    [postImage(Buffer.alloc(16 * 1024 * 1024 + 1)), 413],
    [postImage(picture, "image/jpeg", { ...details, alt: "  " }), 400],
    [postImage(picture, "image/jpeg", { ...details, title: "T".repeat(101) }), 400],
    [postImage(picture, "image/jpeg", { ...details, collection: "missing" }), 400],
    [postImage(picture, "image/jpeg", { ...details, published: "true" }), 400]
  ]) assert.equal((await app.post("works", payload)).status, code);
  assert.deepEqual((await app.call("/api/admin/works")).json(), []);
  for (const type of ["png", "webp"]) {
    const photo = await sharp(picture).toFormat(type).toBuffer();
    assert.equal((await app.post("works", postImage(photo, "image/" + type))).status, 201);
  }
});

test("production storage and authentication must be explicitly provisioned", () => {
  assert.throws(() => createApp({ origin }), /PASSWORD_HASH/);
  assert.throws(() => createApp({ origin, hash }), /DATA_DIR/);
  assert.throws(() => new Library(resolve("front-end/dist/uploads")), /outside the release/);
  assert.throws(() => createApp({ origin: "http://example.invalid", hash }), /origin/);
});

test("collection pages remain independent, bounded and reachable", () => {
  const items = Array.from({ length: 20 }, (_, id) => ({ ...details, id, title: "Title " + id, collection: id < 13 ? "art" : "club" }));
  const html = renderHome("{{artGallery}}{{clubGallery}}", items, { artwork: "3", orem: "1" });
  assert.match(html, /Title 12·|Title 12 ·/);
  assert.match(html, /artwork=3&amp;orem=2#orem/);
  assert.match(html, /artwork=2#artwork/);
  assert.doesNotMatch(html, /Title 11|Title 19|Jacob/);
});

const smtp = {
  CONTACT_FROM_EMAIL: "website@example.org", CONTACT_TO_EMAIL: "private@example.org",
  CONTACT_SMTP_HOST: "smtp.example.org", CONTACT_SMTP_PORT: "587",
  CONTACT_SMTP_USER: "fixture", CONTACT_SMTP_PASS: randomBytes(16).toString("hex")
};
const fields = { topic: "lesson", email: "visitor+art@example.org", message: "Watercolor & ink?", website: "" };

test("contact delivery fixes the recipient and sender and isolates reply addresses", async t => {
  const sent = [];
  const send = contactMailer(smtp, options => {
    assert.ok(options.requireTLS && !options.secure && options.disableFileAccess && options.disableUrlAccess);
    return { sendMail: async mail => { sent.push(mail); return { accepted: [mail.to] }; } };
  });
  const app = await fixture(t, false, send);
  const submit = (changes = {}, options = {}) => app.call("/api/contact", {
    method: "POST", data: new URLSearchParams({ ...fields, ...changes }), ...options
  });
  for (const change of [{ email: "a@example.org\r\nBcc:b@example.org" }, { email: "x@y.org,z@y.org" },
    { topic: "constructor" }, { to: "x@example.org" }, { website: "spam" }, { message: " " }, { message: "a".repeat(2001) }]) {
    assert.equal((await submit(change)).status, 400);
  }
  assert.equal((await submit({}, { headers: { Origin: "https://other.example" } })).status, 403);
  assert.equal((await submit({}, { headers: { Origin: "null" } })).status, 403);
  assert.equal((await submit({}, { client: "" })).status, 503);
  assert.equal(sent.length, 0);
  for (let i = 0; i < 3; i++) assert.equal((await submit()).status, 200);
  assert.equal((await submit()).status, 429);
  assert.equal((await submit({}, { client: "192.0.2.42" })).status, 200);
  assert.equal(sent.length, 4);
  assert.deepEqual(sent[0], { from: smtp.CONTACT_FROM_EMAIL, to: smtp.CONTACT_TO_EMAIL,
    subject: "Powell’s Art for Humans | Private art lessons", replyTo: fields.email, text: fields.message });
  assert.ok(!(await app.call("/")).text.includes(smtp.CONTACT_TO_EMAIL));
});

test("invalid configuration and unaccepted mail fail privately", async t => {
  assert.throws(() => contactMailer({ ...smtp, CONTACT_SMTP_PORT: "25" }));
  assert.throws(() => contactMailer({ ...smtp, CONTACT_TO_EMAIL: "" }));
  const app = await fixture(t, false, contactMailer(smtp, () => ({ sendMail: async () => ({ accepted: [] }) })));
  const res = await app.call("/api/contact", { method: "POST", data: new URLSearchParams(fields) });
  assert.equal(res.status, 503);
  assert.ok(!res.text.includes(smtp.CONTACT_TO_EMAIL));
});
