import { cp, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// Keep the production boundary even in tests. State is a sibling of the built app.
export async function fixtureFiles() {
  const root = resolve(".ai-work/runs");
  await mkdir(root, { recursive: true });
  const sandbox = await mkdtemp(join(root, "gallery-test-"));
  const directory = join(sandbox, "state");
  const release = join(sandbox, "release");
  const dispose = () => rm(sandbox, { recursive: true, force: true });
  try {
    for (const path of ["front-end/dist", "back-end/dist"]) {
      await cp(path, join(release, path), { recursive: true });
    }
    const { createApp } = await import(pathToFileURL(join(release, "back-end/dist/app.js")));
    return { createApp, directory, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}
