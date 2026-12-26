import { randomUUID } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, realpathSync, statfsSync } from "node:fs";
import { isAbsolute, join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";

export const maxBytes = 16 * 1024 * 1024;
const reserve = 256 * 1024 * 1024;
const maxLibrary = 1024 * 1024 * 1024;
const maxEntries = 500;
const columns = "id, collection, title, medium, alt, width, height, revision, published";
const formats = new Map([
  ["image/jpeg", "jpeg"],
  ["image/png", "png"],
  ["image/webp", "webp"]
]);

export class GalleryError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function validateFields(body) {
  const fields = {};
  for (const [key, limit] of Object.entries({ title: 100, medium: 80, alt: 400 })) {
    const value = body?.[key];
    if (typeof value !== "string" || (key !== "medium" && !value.trim()) ||
        value.length > limit || /[\p{Cc}\p{Cs}]/u.test(value.replace(/[\r\n\t]/g, ""))) {
      throw new GalleryError(400, "Check the title, medium and image description.");
    }
    fields[key] = value.trim().replace(/\s+/g, " ");
  }
  if (!["art", "club"].includes(body.collection)) {
    throw new GalleryError(400, "Choose a collection.");
  }
  return { ...fields, collection: body.collection };
}

export async function prepareUpload(request) {
  if (!Buffer.isBuffer(request.body)) throw new GalleryError(415, "Choose a photo to upload.");
  let form;
  try {
    form = await new Response(request.body, {
      headers: { "Content-Type": request.get("Content-Type") }
    }).formData();
  } catch {
    throw new GalleryError(400, "The upload was incomplete. Select your photo again.");
  }
  const keys = ["image", "collection", "title", "medium", "alt"];
  if ([...form.keys()].length !== keys.length || !keys.every(key => form.has(key))) {
    throw new GalleryError(400, "Include one image and its details.");
  }
  const fields = validateFields(Object.fromEntries(form));
  const file = form.get("image");
  if (!(file instanceof File) || !formats.has(file.type) || !file.size) {
    throw new GalleryError(415, "Choose a still JPEG, PNG or WebP image.");
  }
  if (file.size > maxBytes) throw new GalleryError(413, "Choose an image up to 16 MB.");
  const bytes = Buffer.from(await file.arrayBuffer());
  const signature = bytes.subarray(0, 12).toString("hex");
  const format = formats.get(file.type);
  if (!({ jpeg: /^ffd8ff/, png: /^89504e470d0a1a0a/, webp: /^52494646.{8}57454250/ })[format].test(signature)) {
    throw new GalleryError(415, "The image doesn’t match its file type.");
  }
  try {
    const pipeline = sharp(bytes, { limitInputPixels: 50_000_000, failOn: "warning" }).timeout({ seconds: 15 });
    const info = await pipeline.metadata();
    if (info.format !== format || (info.pages || 1) !== 1 || !info.width || !info.height ||
        Math.max(info.width, info.height) > 16000) throw new Error();
    // Decode once with orientation applied. Only metadata-free derivatives reach storage.
    const fit = { fit: "inside", withoutEnlargement: true };
    const full = await pipeline.rotate().resize(2400, 2400, fit).webp({ quality: 92 }).toBuffer({ resolveWithObject: true });
    const thumb = await sharp(full.data).resize(720, 720, fit).webp({ quality: 86 }).toBuffer();
    return { ...fields, full: full.data, thumb, width: full.info.width, height: full.info.height };
  } catch {
    throw new GalleryError(422, "Use a still JPEG, PNG or WebP image up to 50 megapixels and 16,000 pixels per side.");
  }
}

function privateDirectory(path, production) {
  if (!path || !isAbsolute(path)) throw new Error("An absolute GALLERY_DATA_DIR is required.");
  const root = resolve(import.meta.dirname, "../..");
  const check = directory => {
    if (production && (directory === root || directory.startsWith(root + sep))) {
      throw new Error("Gallery storage must be outside the release.");
    }
  };
  check(resolve(path));
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const directory = realpathSync(path);
  check(directory);
  const stat = lstatSync(path);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || stat.mode & 0o077) {
    throw new Error("Gallery storage requires a private, owner-only directory.");
  }
  return directory;
}

export class Library {
  constructor(path, production = true) {
    this.directory = privateDirectory(path, production);
    this.file = join(this.directory, "gallery.sqlite");
    for (const suffix of ["", "-journal", "-wal", "-shm"]) {
      const stat = lstatSync(this.file + suffix, { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid())) {
        throw new Error("Gallery storage requires private, regular files.");
      }
    }
    const db = this.db = new DatabaseSync(this.file, {
      enableDoubleQuotedStringLiterals: false, allowExtension: false
    });
    chmodSync(this.file, 0o600);
    this.identity = lstatSync(this.file, { bigint: true });
    const version = db.prepare("PRAGMA user_version").get().user_version;
    if (version !== 0 && version !== 1) {
      db.close();
      throw new Error("Unsupported gallery schema.");
    }
    db.exec("PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 3000; PRAGMA secure_delete = ON;");
    if (!version) db.exec([
      "BEGIN IMMEDIATE;",
      "CREATE TABLE works (id TEXT PRIMARY KEY, collection TEXT NOT NULL CHECK (collection IN ('art', 'club')),",
      "title TEXT NOT NULL, medium TEXT NOT NULL, alt TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,",
      "full BLOB NOT NULL, thumb BLOB NOT NULL, revision INTEGER NOT NULL DEFAULT 1, published INTEGER) STRICT;",
      "PRAGMA user_version = 1; COMMIT;"
    ].join(" "));
    db.prepare("SELECT " + columns + ", full, thumb FROM works LIMIT 0").all();
  }

  ready() {
    const disk = statfsSync(this.directory);
    const stat = lstatSync(this.file, { bigint: true });
    return this.db.isOpen && stat.dev === this.identity.dev && stat.ino === this.identity.ino &&
      disk.bavail * disk.bsize >= reserve && this.db.prepare("SELECT count(*) AS count FROM works").get().count <= maxEntries;
  }

  list(privateAccess = false) {
    const where = privateAccess ? "" : " WHERE published IS NOT NULL";
    const order = privateAccess ? "rowid DESC" : "published DESC, rowid DESC";
    return this.db.prepare("SELECT " + columns + " FROM works" + where + " ORDER BY " + order).all();
  }

  image(id, size, privateAccess = false) {
    if (size !== "thumb" && size !== "full") return null;
    const where = privateAccess ? "" : " AND published IS NOT NULL";
    const record = this.db.prepare("SELECT " + size + " AS bytes FROM works WHERE id = ?" + where).get(id);
    return record && Buffer.from(record.bytes);
  }

  add({ collection, title, medium, alt, width, height, full, thumb }) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const usage = this.db.prepare("SELECT count(*) AS count, coalesce(sum(length(full)+length(thumb)),0) AS size FROM works").get();
      if (usage.count >= maxEntries || usage.size + full.length + thumb.length > maxLibrary || !this.ready()) {
        throw new GalleryError(507, "The library is full. Remove an image or ask for more storage.");
      }
      const row = this.db.prepare("INSERT INTO works (id, collection, title, medium, alt, width, height, full, thumb) " +
        "VALUES (?,?,?,?,?,?,?,?,?) RETURNING " + columns).get(randomUUID(), collection, title, medium, alt, width, height, full, thumb);
      this.db.exec("COMMIT");
      return row;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  change(id, body) {
    const { action, revision } = body ?? {};
    if (!Number.isSafeInteger(revision) || revision < 1) throw new GalleryError(400, "Missing revision.");
    let query;
    let values = [];
    if (action === "delete") {
      query = "DELETE FROM works WHERE id=? AND revision=? AND published IS NULL RETURNING id";
    } else if (action === "hide") {
      query = "UPDATE works SET published=NULL, revision=revision+1 WHERE id=? AND revision=? RETURNING " + columns;
    } else if (action === "save" || action === "publish") {
      const { title, medium, alt, collection } = validateFields(body);
      if (action === "publish" && body.permission !== true) {
        throw new GalleryError(400, "Confirm permission to publish the image and its details.");
      }
      // Each approval covers exactly the submitted revision. Saving a draft withdraws the old listing.
      values = [title, medium, alt, collection, action === "publish" ? Date.now() : null];
      query = "UPDATE works SET title=?, medium=?, alt=?, collection=?, published=?, revision=revision+1 " +
        "WHERE id=? AND revision=? RETURNING " + columns;
    } else throw new GalleryError(400, "Choose an editing action.");
    const row = this.db.prepare(query).get(...values, id, revision);
    if (!row) throw new GalleryError(409, "This entry changed. Reopen it from the library and try again.");
    return row;
  }

  close() { if (this.db.isOpen) this.db.close(); }
}
