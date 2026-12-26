"""Create and independently verify a closed, file-only Powell runtime archive."""
import argparse
import gzip
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import shutil
import stat
import tarfile

CONTRACT = Path(__file__).resolve().parents[1] / "deploy/runtime-artifact.json"
SITE = "powellsartforhumans.net"
MANIFEST = "runtime-manifest.json"
PACKAGES = ["package.json", "front-end/package.json", "back-end/package.json", "package-lock.json"]
BUILDS = ["front-end/dist", "back-end/dist"]


def check(ok, reason):
    if not ok:
        raise ValueError(reason)


def read(file):
    return json.loads(file.read_bytes())


def sha(file):
    with file.open("rb") as data:
        return hashlib.file_digest(data, "sha256").hexdigest()


def canonical(data):
    return (json.dumps(data, sort_keys=True, indent=2) + "\n").encode()


def valid_name(name):
    parts = PurePosixPath(name).parts
    return (bool(parts) and "/".join(parts) == name and not name.startswith("/") and
            not any(part in {"..", ".", ".git", ".site-git", ".ai-work", ".local-data"} or
                    part.startswith(".env") for part in parts) and
            not re.search(r"[\x00-\x1f\\:]|\.(sqlite|pem|key|db|log)$", name, re.I))


def inventory(root):
    files = {}
    for file in sorted(root.rglob("*")):
        name = file.relative_to(root).as_posix()
        check(valid_name(name) and not file.is_symlink(), "Unsafe path " + name)
        if file.is_dir():
            continue
        info = file.lstat()
        check(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, "Expected a regular file " + name)
        check(stat.S_IMODE(info.st_mode) == 0o644, "Unexpected file permissions for " + name)
        if name == MANIFEST:
            continue
        check(name in PACKAGES or name.startswith(("node_modules/", "front-end/dist/", "back-end/dist/")),
              "Unexpected runtime path " + name)
        files[name] = {"sha256": sha(file), "size": info.st_size}
    return files


def validate_packages(root, lock, contract):
    installed = {}
    for directory in (root / "node_modules").rglob("node_modules"):
        check(not directory.is_symlink(), "Expected physical dependencies")
    for directory in [root / "node_modules", *(root / "node_modules").rglob("node_modules")]:
        for child in directory.iterdir():
            candidates = child.iterdir() if child.name.startswith("@") else [child]
            for item in candidates:
                key = item.relative_to(root).as_posix()
                entry = lock.get(key)
                check(item.is_dir() and entry and not entry.get("dev") and not entry.get("link"),
                      "Unexpected package " + key)
                check(read(item / "package.json")["version"] == entry["version"], "Lock mismatch " + key)
                installed[key] = entry["version"]
    for key, entry in lock.items():
        if key.startswith("node_modules/") and not any(entry.get(k) for k in ("dev", "link", "optional")):
            check(key in installed, "Missing production dependency " + key)
    for group in contract["dependencyRoots"]:
        for name in read(root / group / "package.json")["dependencies"]:
            check("node_modules/" + name in installed, "Missing direct dependency " + name)
    return installed


def describe(root, commit):
    contract = read(CONTRACT)
    check(re.fullmatch("[0-9a-f]{40}", commit), "Exact source commit required")
    check(contract["application"] == contract["deployment"]["applicationId"] == SITE and
          contract["repository"] == "anderson-webops/" + SITE, "Wrong site identity")
    check(contract["version"] == contract["deployment"]["contractVersion"] == 1, "Unsupported contract")
    files = inventory(root)
    for category in ("required", "entrypoints", "nativeBindings", "modulesOutsideBuildDirectories"):
        for name in contract[category]:
            check(name in files, "Required file missing: " + name)
    for binding in contract["nativeBindings"]:
        with (root / binding).open("rb") as binary:
            header = binary.read(20)
            check(header[:6] == b"\x7fELF\x02\x01" and header[18:] == b"\xb7\x00",
                  "Expected an ARM64 Linux binding: " + binding)
    for html in ["index.html", "admin/index.html", "404.html"]:
        page = (root / "front-end/dist" / html).read_text()
        for asset in re.findall(r'(?:src|href)="(/assets/[^"]+)"', page):
            check("front-end/dist" + asset in files, "Missing asset " + asset)
        if html != "404.html":
            check(re.search(r'<script [^>]*src="/assets/[^"]+\.js"', page), "Missing application script")
    version = read(root / "package.json")["version"]
    release = {"commit": commit, "version": version}
    check(read(root / "front-end/dist/release.json") == release, "Incorrect release identity")
    check(read(root / "front-end/dist/deployment.json") == {**release, "application": SITE},
          "Incorrect deployment identity")
    production = validate_packages(root, read(root / "package-lock.json")["packages"], contract)
    return {"version": 1, "application": SITE, "repository": contract["repository"], "commit": commit,
            "tag": "v" + version, "contractSha256": sha(CONTRACT), "runtime": contract["runtime"],
            "entrypoints": contract["entrypoints"], "dependencies": production, "files": files}


def verify(root, commit):
    expected = describe(root, commit)
    check((root / MANIFEST).read_bytes() == canonical(expected), "Runtime manifest or file hash mismatch")
    return expected


def pack(root, archive, commit):
    manifest = describe(root, commit)
    (root / MANIFEST).write_bytes(canonical(manifest))
    (root / MANIFEST).chmod(0o644)
    verify(root, commit)
    with archive.open("xb") as raw, gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as output:
        with tarfile.open(fileobj=output, mode="w|", format=tarfile.PAX_FORMAT) as stream:
            for name in sorted([*manifest["files"], MANIFEST]):
                info = tarfile.TarInfo(name)
                info.mode = 0o644
                info.size = (root / name).stat().st_size
                with (root / name).open("rb") as handle:
                    stream.addfile(info, handle)
    destination = archive.parent
    shutil.copyfile(root / MANIFEST, destination / MANIFEST)
    shutil.copyfile(CONTRACT, destination / CONTRACT.name)
    provenance = {k: v for k, v in manifest.items() if k not in ("dependencies", "files")}
    provenance.update({"archive": archive.name, "sha256": sha(archive),
                       "manifestSha256": sha(root / MANIFEST), "lockSha256": sha(root / "package-lock.json")})
    (destination / "provenance.json").write_bytes(canonical(provenance))
    return manifest


def unpack(root, archive, digest, commit):
    check(digest and sha(archive) == digest, "Archive digest mismatch")
    check(root.is_dir() and not root.is_symlink() and not any(root.iterdir()), "Empty staging directory required")
    size = 0
    seen = set()
    with tarfile.open(archive, "r:gz") as stream:
        for member in stream:
            name = member.name
            size += member.size
            check(valid_name(name) and member.isfile() and member.mode == 0o644 and name not in seen,
                  "Invalid archive entry " + name)
            check(0 <= member.size <= 64 * 1024**2 and size <= 192 * 1024**2 and len(seen) < 20000,
                  "Unreasonable archive size")
            seen.add(name)
            target = root / name
            target.parent.mkdir(parents=True, exist_ok=True)
            with stream.extractfile(member) as source, target.open("xb") as output:
                shutil.copyfileobj(source, output)
            target.chmod(0o644)
    return verify(root, commit)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["pack", "unpack", "verify"])
    parser.add_argument("root", type=Path)
    parser.add_argument("--commit", required=True)
    parser.add_argument("--archive", type=Path)
    parser.add_argument("--sha256")
    args = parser.parse_args()
    if args.action == "pack":
        result = pack(args.root, args.archive, args.commit)
    elif args.action == "unpack":
        result = unpack(args.root, args.archive, args.sha256, args.commit)
    else:
        result = verify(args.root, args.commit)
    print(result["commit"], len(result["files"]), "verified files in", result["tag"])
