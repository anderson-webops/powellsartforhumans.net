import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { renderHome } from "../back-end/src/page.js";

const domain = "powellsartforhumans.net";
const read = path => readFile(path, "utf8");

function sourceCommit() {
  const supplied = process.env.SOURCE_COMMIT;
  if (supplied && !/^[0-9a-f]{40}$/.test(supplied)) throw new Error("Invalid source revision");
  const prefix = existsSync(".site-git") ? ["--git-dir=.site-git", "--work-tree=."] : [];
  const git = (...args) => execFileSync("git", [...prefix, ...args], {
    encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]
  }).trim();
  if (!prefix.length && !existsSync(".git")) return supplied || "local";
  const commit = git("rev-parse", "HEAD");
  if (supplied && supplied !== commit) throw new Error("Source revision mismatch");
  return git("status", "--porcelain") ? "local" : commit;
}

const output = "front-end/dist";
const backend = "back-end/dist";
const { version } = JSON.parse(await read("package.json"));
const commit = sourceCommit();
const contact = JSON.parse(await read("front-end/src/content/site.json"));
const page = renderHome(await read(join(output, "index.html")), contact, []);
if (!page.includes("mailto:" + contact.email) || page.includes("{{")) throw new Error("Invalid home page");
await rm(backend, { force: true, recursive: true });
await mkdir(backend, { recursive: true });
for (const file of ["app.js", "auth.js", "library.js", "page.js", "server.js"]) {
  await copyFile(join("back-end/src", file), join(backend, file));
}
await copyFile("front-end/src/content/site.json", join(backend, "site.json"));
const files = {
  "deployment.json": JSON.stringify({ application: domain, commit, version }),
  "release.json": JSON.stringify({ version, commit }),
  "robots.txt": "User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nSitemap: https://" + domain + "/sitemap.xml",
  "sitemap.xml": '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://' + domain + "/</loc></url></urlset>"
};
for (const [file, text] of Object.entries(files)) await writeFile(join(output, file), text + "\n");
console.log("Built", domain, version, commit);
