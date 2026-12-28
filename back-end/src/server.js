import { resolve } from "node:path";
import { contactMailer } from "./contact.js";
import { createApp } from "./app.js";

const development = process.argv.includes("--dev") && process.env.NODE_ENV !== "production";
const port = Number(process.env.PORT ?? (development ? 4173 : undefined));
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Set a valid PORT.");
process.umask(0o077);
const origin = development ? "http://127.0.0.1:" + port : "https://powellsartforhumans.net";
const { app, library } = createApp({
  sendContact: development ? undefined : contactMailer(process.env),
  development, origin, hash: process.env.GALLERY_PASSWORD_HASH,
  directory: process.env.GALLERY_DATA_DIR ?? (development ? resolve(import.meta.dirname, "../../.local-data") : undefined)
});
const server = app.listen(port, "127.0.0.1", () => console.log("Gallery listening on 127.0.0.1:" + port));
server.headersTimeout = 10000;
server.requestTimeout = 60000;
server.maxConnections = 128;
function stop() {
  server.close(() => library.close());
  setTimeout(() => server.closeAllConnections(), 10000).unref();
}
process.once("SIGTERM", stop);
process.once("SIGINT", stop);
