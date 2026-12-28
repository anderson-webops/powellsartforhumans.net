import { readFileSync } from "node:fs";
import { BlockList } from "node:net";
import { join, resolve } from "node:path";
import express from "express";
import { createAuth } from "./auth.js";
import { GalleryError, Library, maxBytes, prepareUpload } from "./library.js";
import { contactHandler } from "./contact.js";
import { renderHome } from "./page.js";

const proxyAddresses = new BlockList();
proxyAddresses.addSubnet("127.0.0.0", 8, "ipv4");
proxyAddresses.addAddress("::1", "ipv6");

export function createApp({ origin, hash, directory, sendContact, development = false }) {
  const dist = resolve(import.meta.dirname, "../../front-end/dist");
  const read = file => readFileSync(join(dist, file), "utf8");
  const home = read("index.html");
  const release = JSON.parse(read("deployment.json"));
  const admin = read("admin/index.html");
  const missing = read("404.html");
  const expected = new URL(origin);
  if (development ? expected.protocol !== "http:" || expected.hostname !== "127.0.0.1" :
    origin !== "https://powellsartforhumans.net") throw new Error("Invalid website origin.");
  const auth = createAuth({ hash, origin, development });
  renderHome(home, []);
  const library = new Library(directory, !development);
  const app = express();
  app.disable("x-powered-by");
  app.disable("etag");
  app.enable("case sensitive routing");
  app.set("query parser", "simple");
  app.set("trust proxy", development ? false : (address, hop) => hop === 0 &&
    typeof address === "string" && proxyAddresses.check(address, address.includes(":") ? "ipv6" : "ipv4"));
  app.use((req, res, next) => {
    const restricted = req.path.startsWith("/admin") || req.path.startsWith("/api/");
    const connect = restricted ? "" : " https://analytics.powellsartforhumans.net";
    res.set({
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Frame-Options": "DENY",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
      "Content-Security-Policy": "default-src 'none'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; " +
        "form-action 'self'; style-src 'self'; font-src 'self'; script-src 'self'; img-src 'self'" +
        (restricted ? " blob:" : "") + "; connect-src 'self'" + connect
    });
    if (restricted) res.set("X-Robots-Tag", "noindex, nofollow");
    if (req.get("Host") !== expected.host) return res.sendStatus(421);
    next();
  });

  app.get("/healthz", (_req, res) => res.json({ ok: true }));
  app.get("/readyz", (_req, res) => {
    let ok = false;
    try { ok = library.ready(); } catch { /* Storage cannot serve the gallery. */ }
    res.status(ok ? 200 : 503).json({ ...release, ok });
  });
  app.get(["/", "/index.html"], (req, res) => res.send(renderHome(home, library.list(), req.query)));
  app.get(["/admin", "/admin/index.html"], (_req, res) => res.send(admin));
  app.use("/assets", express.static(join(dist, "assets"), {
    index: false, redirect: false, dotfiles: "deny",
    setHeaders: res => res.setHeader("Cache-Control", "public, max-age=3600")
  }));
  for (const file of ["deployment.json", "release.json", "robots.txt", "sitemap.xml"]) {
    app.get("/" + file, (_req, res) => res.type(file).send(read(file)));
  }

  function media(privateAccess) {
    return (req, res) => {
      const bytes = library.image(req.params.id, req.params.size, privateAccess);
      if (!bytes) return res.sendStatus(404);
      res.type("image/webp").send(bytes);
    };
  }
  app.get("/media/:id/:size", media(false));

  app.post("/api/contact", express.urlencoded({ extended: false, limit: "32kb", parameterLimit: 8, inflate: false }),
    contactHandler({ origin, development, sendContact }));

  const api = express.Router({ caseSensitive: true });
  const json = express.json({ limit: "8kb", inflate: false });
  api.use((req, res, next) => {
    if (req.method === "GET" || req.method === "HEAD") return next();
    auth.sameOrigin(req, res, next);
  });
  api.post("/login", json, auth.login);
  api.get("/session", (req, res) => res.json({ csrf: auth.session(req)?.csrf ?? null }));
  api.use(auth.requireSession);
  api.post("/logout", auth.logout);
  api.get("/works", (_req, res) => res.json(library.list(true)));
  api.get("/media/:id/:size", media(true));
  api.patch("/works/:id", json, (req, res) => res.json(library.change(req.params.id, req.body)));

  let processing = false;
  const receive = express.raw({ type: "multipart/form-data", limit: maxBytes + 32 * 1024, inflate: false });
  api.post("/works", async (req, res) => {
    if (processing) throw new GalleryError(503, "Another photo is uploading. Try again shortly.");
    processing = true;
    try {
      await new Promise((done, fail) => receive(req, res, error => error ? fail(error) : done()));
      const work = await prepareUpload(req);
      if (!auth.session(req)) throw new GalleryError(401, "Sign in again to upload.");
      if (!res.destroyed) res.status(201).json(library.add(work));
    } finally { processing = false; }
  });
  app.use("/api/admin", api);
  app.use("/api", (_req, res) => res.status(404).json({ error: "Unknown request." }));
  app.use((_req, res) => res.status(404).send(missing));
  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error instanceof GalleryError) return res.status(error.status).json({ error: error.message });
    if (req.path === "/api/contact" && [400, 413, 415].includes(error.status)) return res.status(error.status).json({ message: "Check your message length and format." });
    if (error.status === 413) return res.status(413).json({ error: "Choose an image up to 16 MB." });
    if ([400, 404, 415].includes(error.status)) return res.status(error.status).json({ error: "Check the request format." });
    console.error("Gallery service unavailable", error.code ?? "unexpected error");
    res.status(503).json({ error: "The gallery is unavailable. Please try again later." });
  });
  return { app, library };
}
