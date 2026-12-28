import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { promisify } from "node:util";
import { GalleryError } from "./library.js";

const derive = promisify(scrypt);
const options = { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 };
const lifetime = 4 * 60 * 60 * 1000;
const windowMs = 15 * 60 * 1000;
const maxClients = 1024;
const random = () => randomBytes(32).toString("base64url");

export function clientKey(request, development) {
  const unavailable = () => { throw new GalleryError(503, "Sign-in is temporarily unavailable."); };
  let address = request.ip;
  const family = isIP(address ?? "");
  if (!family || (!development && !request.get("X-Forwarded-For"))) unavailable();
  if (family === 6) {
    let canonical;
    try { canonical = new URL("http://[" + address + "]").hostname.slice(1, -1); }
    catch { unavailable(); }
    const [first, last = ""] = canonical.split("::");
    const left = first ? first.split(":") : [];
    const right = last ? last.split(":") : [];
    const words = [...left, ...Array(8 - left.length - right.length).fill("0"), ...right]
      .map(word => Number.parseInt(word, 16));
    if (words.slice(0, 5).every(word => word === 0) && words[5] === 65535) {
      address = [words[6] >> 8, words[6] & 255, words[7] >> 8, words[7] & 255].join(".");
    } else {
      if (!development && words.slice(0, 7).every(word => word === 0) && words[7] <= 1) unavailable();
      // Address rotation within a normal IPv6 subnet must not reset its allowance.
      return words.slice(0, 4).map(word => word.toString(16)).join(":") + "::/64";
    }
  }
  if (!development && (address.startsWith("127.") || address === "0.0.0.0")) unavailable();
  return address;
}

export async function passwordHash(password, salt = random()) {
  if (typeof password !== "string" || password.length < 16 || password.length > 256) {
    throw new Error("Use a password with 16 to 256 characters.");
  }
  const key = await derive(password, salt, 64, options);
  return ["scrypt-v1", salt, key.toString("base64url")].join(".");
}

export function createAuth({ hash, origin, development }) {
  if (hash && !/^scrypt-v1\.[\w-]{43}\.[\w-]{86}$/.test(hash)) throw new Error("Invalid GALLERY_PASSWORD_HASH.");
  if (!hash && !development) throw new Error("GALLERY_PASSWORD_HASH is required.");
  const name = development ? "gallery-local" : "__Host-gallery";
  const cookie = { httpOnly: true, sameSite: "strict", secure: !development, path: "/" };
  const sessions = new Map();
  const attempts = new Map();
  let busy = false;

  function session(request) {
    const prefix = name + "=";
    const id = request.headers.cookie?.split(/;\s*/).find(value => value.startsWith(prefix))?.slice(prefix.length);
    const entry = sessions.get(id);
    if (entry?.expires > Date.now()) return entry;
    sessions.delete(id);
    return null;
  }

  function sameOrigin(request, response, next) {
    if (request.get("Origin") !== origin || ![undefined, "same-origin"].includes(request.get("Sec-Fetch-Site"))) {
      throw new GalleryError(403, "Open the editor on the gallery website.");
    }
    next();
  }

  function requireSession(request, response, next) {
    const entry = session(request);
    if (!entry) throw new GalleryError(401, "Sign in to manage the gallery.");
    if (!["HEAD", "GET"].includes(request.method) && request.get("X-Gallery-Token") !== entry.csrf) {
      throw new GalleryError(403, "Refresh the editor and try again.");
    }
    next();
  }

  async function login(request, response) {
    if (!hash) throw new GalleryError(503, "The gallery password hasn’t been set.");
    const client = clientKey(request, development);
    const now = Date.now();
    const failures = (attempts.get(client) ?? []).filter(time => now - time < windowMs);
    // Keep password verification serialized without imposing another client's failure window.
    if (busy || failures.length >= 8) {
      const wait = busy ? 2 : Math.ceil((failures[0] + windowMs - now) / 1000);
      response.set("Retry-After", String(Math.max(wait, 1)));
      throw new GalleryError(429, "Too many attempts. Please wait before signing in again.");
    }
    busy = true;
    failures.push(now);
    attempts.delete(client);
    if (attempts.size >= maxClients) attempts.delete(attempts.keys().next().value);
    attempts.set(client, failures);
    try {
      const value = request.body?.password;
      if (typeof value !== "string" || value.length < 16 || value.length > 256 ||
          !timingSafeEqual(Buffer.from(await passwordHash(value, hash.split(".")[1])), Buffer.from(hash))) {
        throw new GalleryError(401, "That password didn’t match.");
      }
      attempts.delete(client);
      sessions.delete(session(request)?.id);
      for (const entry of sessions.values()) {
        if (entry.expires <= Date.now()) sessions.delete(entry.id);
      }
      if (sessions.size >= 8) sessions.delete(sessions.keys().next().value);
      const entry = { id: random(), csrf: random(), expires: Date.now() + lifetime };
      sessions.set(entry.id, entry);
      response.cookie(name, entry.id, { ...cookie, maxAge: lifetime }).json({ csrf: entry.csrf });
    } finally { busy = false; }
  }

  function logout(request, response) {
    sessions.delete(session(request)?.id);
    response.clearCookie(name, cookie).sendStatus(204);
  }
  return { sameOrigin, requireSession, session, login, logout };
}
