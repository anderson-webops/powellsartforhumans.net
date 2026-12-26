"""Offline acceptance of a Linux ARM64 release with external synthetic state."""
import importlib.util
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import tempfile

scripts = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("artifact", scripts / "runtime-artifact.py")
artifact = importlib.util.module_from_spec(spec)
spec.loader.exec_module(artifact)
check = artifact.check
commit = os.environ["SOURCE_COMMIT"]
output = Path(sys.argv[1]).resolve()
provenance = artifact.read(output / "provenance.json")
contract = artifact.read(artifact.CONTRACT)
runtime = contract["runtime"]
check(platform.system() == "Linux" and platform.machine() == "aarch64" and
      os.confstr("CS_GNU_LIBC_VERSION").startswith("glibc "), "Linux ARM64 glibc required")
check(subprocess.check_output(["node", "-v"], text=True).strip() == "v" + runtime["node"], "Wrong Node runtime")
check((output / "runtime-artifact.json").read_bytes() == artifact.CONTRACT.read_bytes(), "Unexpected contract")
check(provenance["commit"] == commit and provenance["contractSha256"] == artifact.sha(artifact.CONTRACT),
      "Unverified source or contract")
archive = output / provenance["archive"]
check(archive.parent == output and not archive.is_symlink() and archive.is_file(), "Unsafe archive path")
manifest = output / artifact.MANIFEST
check(artifact.sha(manifest) == provenance["manifestSha256"], "Manifest digest mismatch")
check(archive.name == artifact.SITE + "-" + provenance["tag"] + "-linux-arm64.tar.gz", "Wrong archive name")
expected = {archive.name, artifact.MANIFEST, "provenance.json", "runtime-artifact.json"}
check({p.name for p in output.iterdir()} == expected, "Staging requires exactly the four candidate assets")
check(not any(p.is_symlink() for p in output.iterdir()), "Linked asset rejected")


def expect_rejection(directory, reason):
    try:
        artifact.verify(directory, commit)
    except ValueError as error:
        check(reason in str(error), "Wrong verification failure: " + str(error))
    else:
        raise RuntimeError("Invalid tree was accepted")


with tempfile.TemporaryDirectory() as temp:
    base = Path(temp)
    state = base / "state"

    def exercise(tree, mode):
        subprocess.run(["node", str(scripts / "exercise.mjs"), str(state), mode, commit],
                       check=True, cwd=tree, timeout=45, env={"PATH": os.environ["PATH"]})

    def deploy(name):
        unpacked = base / (name + "-unpacked")
        unpacked.mkdir()
        result = artifact.unpack(unpacked, archive, provenance["sha256"], commit)
        check(result == artifact.read(manifest), "Internal and external manifests differ")
        for key in ("application", "repository", "commit", "tag", "contractSha256", "runtime", "entrypoints"):
            check(result[key] == provenance[key], "Mismatched provenance " + key)
        check(artifact.sha(unpacked / "package-lock.json") == provenance["lockSha256"], "Lock digest mismatch")
        stage = base / name
        shutil.copytree(unpacked, stage)
        shutil.rmtree(unpacked)
        artifact.verify(stage, commit)
        return stage

    first = deploy("initial")
    exercise(first, "first")
    # Reinstall the exact retained archive into independent slots.
    for mode in ("upgrade", "repeat"):
        candidate = deploy(mode)
        exercise(candidate, mode)
        artifact.verify(candidate, commit)
        shutil.rmtree(candidate)
    damaged = deploy("bad")
    (damaged / "back-end/dist/page.js").unlink()
    expect_rejection(damaged, "Required file missing")
    exercise(damaged, "missing")
    shutil.rmtree(damaged)
    (first / "front-end/dist/assets/site.css").write_text("unexpected")
    expect_rejection(first, "file hash mismatch")
    shutil.rmtree(first)
    recovered = deploy("recovered")
    exercise(recovered, "rollback")
    artifact.verify(recovered, commit)

receipt = {"version": 1, "commit": commit, "application": artifact.SITE, "runtime": runtime,
           "archiveSha256": provenance["sha256"], "manifestSha256": provenance["manifestSha256"],
           "contractSha256": provenance["contractSha256"], "provenanceSha256": artifact.sha(output / "provenance.json"),
           "checks": ["unpacked-tree", "staged-copy", "initial-setup", "upload-publish", "independent-client-login",
                      "same-version-upgrade", "repeat", "lost-database", "missing-module",
                      "corrupt-static-asset", "retained-archive-recovery", "graceful-stop"],
           "productionActivated": False}
(output / "acceptance.json").write_bytes(artifact.canonical(receipt))
expected.add("acceptance.json")
(output / "SHA256SUMS").write_text("".join(artifact.sha(output / name) + "  " + name + "\n" for name in sorted(expected)))
print("Accepted", archive.name, provenance["sha256"])
