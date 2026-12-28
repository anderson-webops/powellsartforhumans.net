import nodemailer from "nodemailer";
import { clientKey } from "./auth.js";

const subjects = {
  general: "General inquiry",
  availability: "Art class availability",
  group: "Group classes and art clubs",
  lesson: "Private art lessons",
  portfolio: "Artwork and portfolio"
};

function address(value) {
  if (typeof value !== "string" || value.length > 254 || /[\s\x00-\x1f\x7f]/.test(value)) return false;
  const [local, domain, extra] = value.split("@");
  return extra === undefined && /^[a-z0-9_+.'%-]{1,64}$/i.test(local) &&
    !local.startsWith(".") && !local.endsWith(".") && !local.includes("..") &&
    domain?.includes(".") && domain.split(".").every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part));
}

export function contactMailer(env, transport = nodemailer.createTransport) {
  const { CONTACT_FROM_EMAIL: from, CONTACT_TO_EMAIL: to, CONTACT_SMTP_HOST: host,
    CONTACT_SMTP_USER: user, CONTACT_SMTP_PASS: pass, CONTACT_SMTP_PORT: port } = env;
  if (!address(from) || !address(to) || !host || !user || !pass || !["465", "587"].includes(port)) {
    throw new Error("Check the contact mail settings.");
  }
  const mailer = transport({
    host, port: Number(port), secure: port === "465", requireTLS: true, auth: { user, pass },
    connectionTimeout: 8000, greetingTimeout: 8000, socketTimeout: 15000,
    disableFileAccess: true, disableUrlAccess: true
  });
  return async ({ email, topic, message }) => {
    const result = await mailer.sendMail({
      from, to, replyTo: email, subject: "Powell’s Art for Humans | " + subjects[topic],
      text: message
    });
    if (!result.accepted?.length) throw new Error("Mail was not accepted.");
  };
}

export function contactHandler({ origin, development, sendContact }) {
  const attempts = new Map();
  let active = 0;
  let recent = [];
  return async (req, res) => {
    function respond(status, message) {
      if (req.get("Accept") === "application/json") return res.status(status).json({ message });
      // Only fixed messages appear in this no-script response.
      return res.status(status).type("html").send('<!doctype html><html lang="en"><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width, initial-scale=1"><title>Contact Kom Powell</title>' +
        '<link rel="stylesheet" href="/assets/site.css"><main class="wrap"><h1>Contact Kom Powell</h1><p>' +
        message + '</p><a href="/#contact">Back to Powell’s Art for Humans</a></main></html>');
    }
    const unavailable = "Couldn’t send your message. Please try again later or contact @komscreations on Instagram.";
    const site = req.get("Sec-Fetch-Site");
    const source = req.get("Origin");
    if (source !== origin || (site && site !== "same-origin")) {
      return respond(403, "Open the contact form on the gallery website.");
    }
    const { topic, email, message, website } = req.body ?? {};
    if (typeof topic !== "string" || !Object.hasOwn(subjects, topic) || !address(email) ||
        typeof message !== "string" || !message.trim() || message.length > 2000 || message.includes("\0") ||
        website !== "" || Object.keys(req.body).length !== 4) {
      return respond(400, "Check your email address and enter a message of up to 2,000 characters.");
    }
    let key;
    try { key = clientKey(req, development); } catch { return respond(503, unavailable); }
    const now = Date.now();
    recent = recent.filter(time => time > now - 3600000);
    const times = (attempts.get(key) ?? []).filter(time => time > now - 900000);
    if (times.length >= 3 || recent.length >= 40 || active >= 3) {
      return respond(429, "Too many messages. Please try again later.");
    }
    if (attempts.size >= 1024 && !attempts.has(key)) attempts.delete(attempts.keys().next().value);
    attempts.set(key, [...times, now]);
    recent.push(now);
    active++;
    try {
      if (!sendContact) return respond(503, unavailable);
      await sendContact({ topic, email, message: message.trim() });
      return respond(200, "Your message was sent to Kom.");
    } catch {
      return respond(503, unavailable);
    } finally { active--; }
  };
}
