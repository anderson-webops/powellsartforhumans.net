import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse, compileScript, compileTemplate } from "vue/compiler-sfc";

const read = name => readFileSync(name, "utf8");
const json = name => JSON.parse(read(name));
const contract = json("deploy/runtime-artifact.json");
const runtime = contract.runtime;
const version = json("package.json").version;
for (const file of [".node-version", ".nvmrc"]) assert.equal(read(file).trim(), runtime.node);
for (const folder of [".", "front-end", "back-end"]) {
  const manifest = json(join(folder, "package.json"));
  assert.equal(manifest.version, version);
  assert.equal(manifest.packageManager, "npm@" + runtime.npmBuildOnly);
  assert.equal(manifest.engines.node, ">=" + runtime.node + " <27");
  assert.equal(manifest.engines.npm, ">=" + runtime.npmBuildOnly + " <13");
}
const packages = json("package-lock.json").packages;
for (const [key, pkg] of Object.entries(packages)) {
  if (key.includes("node_modules/") && !pkg.link) {
    assert.match(pkg.resolved, /^https:\/\/registry\.npmjs\.org\//, key);
    assert.match(pkg.integrity, /^sha512-/, key);
  }
}
for (const key of ["@img/sharp-linux-arm64", "@img/sharp-libvips-linux-arm64",
  "@rolldown/binding-linux-arm64-gnu", "lightningcss-linux-arm64-gnu"]) {
  const entry = packages["node_modules/" + key];
  assert.deepEqual(entry.os, ["linux"]);
  assert.deepEqual(entry.cpu, ["arm64"]);
  assert.ok(entry.optional);
}
for (const base of ["scripts", "test", "back-end/src", "front-end/src"]) {
  for (const entry of readdirSync(base, { recursive: true })) {
    const filename = join(base, entry);
    if (/\.(mjs|js)$/.test(filename)) execFileSync(process.execPath, ["--check", filename]);
    if (entry.endsWith(".vue")) {
      const { descriptor, errors } = parse(read(filename), { filename });
      assert.deepEqual(errors, []);
      const { bindings } = compileScript(descriptor, { id: "editor" });
      assert.deepEqual(compileTemplate({
        source: descriptor.template.content, id: "editor", filename, compilerOptions: { bindingMetadata: bindings }
      }).errors, []);
    }
    if (entry.endsWith(".json")) json(filename);
  }
}
console.log("Checked syntax, Vue components, workspace versions, integrity records and ARM64 dependencies.");
