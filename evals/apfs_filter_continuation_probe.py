"""Exercise Photo Filter's legacy export and stale-receipt behavior on generated photos."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile

from apfs_workflow import code_binding, digest, fixture, NAMES, physical, receipt, require

# Invoke the normal route handlers without opening a network port.
ROUTES = """
const [root, route, refresh] = process.argv.slice(1);
const storage = await import('./backend/config/storage-paths.js');
for (const key of ['getLocalRoot', 'getLibraryRoot', 'getExportRoot', 'getAlbumMetadataRoot']) {
  if (!storage[key]().startsWith(root + '/')) throw Error('Storage escaped the fixture');
}
const {getAlbumExportStatus} = await import('./backend/controllers/api/export-status.js');
const {exportAll} = await import('./backend/controllers/api/export-all.js');
const res = {code:200, set(){return this}, status(value){this.code=value; return this},
  json(body){console.log(JSON.stringify({code:this.code, body}))}};
await (route === 'status' ? getAlbumExportStatus : exportAll)(
  {params:{albumUUID:'A'}, body:{refreshRenditions:refresh === 'true'}}, res);
"""


def run(root, checkout):
    env, dated, local, export = fixture(root, checkout)
    def route(name, refresh=False):
        out = subprocess.check_output(["node", "--input-type=module", "-e", ROUTES, str(root), name,
                                       str(refresh).lower()], cwd=checkout, env=env, text=True)
        return json.loads(out.splitlines()[-1])

    folder = export / "A" / "_all"
    folder.mkdir(parents=True)
    (folder.parent / "status.json").write_text(json.dumps({"status": "ready", "exportedCount": 3}))
    status = route("status")
    require(status["code"] == 200 and status["body"]["status"] == "needs-prep", "legacy status accepted")
    untracked, tracked, control = (folder / name for name in NAMES)
    untracked.write_bytes((dated / untracked.name).read_bytes())
    def verify_export(unknown, reused, cloned, refresh=False):
        res = route("export-all", refresh)
        stats = res["body"]["stats"]
        require(res["code"] == 409 and res["body"]["complete"] is False and stats["total"] == 3
                and (stats["unknown"], stats["reused"], stats["cloned"]) == (unknown, reused, cloned)
                and all(v["code"] == "ERENDITIONCONFLICT" for v in stats["issues"]), "unexpected export result")
    inode = untracked.stat().st_ino
    verify_export(1, 0, 2)
    require(untracked.stat().st_ino == inode and receipt(untracked) is None, "legacy entry changed")
    frozen = (control.stat().st_ino, digest(control), receipt(control)["destination"])
    def replace_fixture(file):
        keeper = local / "albums" / "A" / "images" / file.name
        stage = root / "staged-clone"
        subprocess.run(["/bin/cp", "-c", str(keeper), str(stage)], check=True)
        old = file.stat().st_ino
        os.replace(stage, file)  # Only disposable synthetic entries can reach this function.
        obs = physical(file)
        require(file.stat().st_ino != old and obs and obs == physical(keeper) and obs["privateBytes"] == 0
                and digest(file) == digest(keeper), "fixture clone unverified")
        return file.stat().st_ino
    new_legacy = replace_fixture(untracked)
    for refresh in (False, True):
        verify_export(1, 2, 0, refresh)
        require(untracked.stat().st_ino == new_legacy and receipt(untracked) is None, "legacy file adopted")
    prior = receipt(tracked)["destination"]
    new_tracked = replace_fixture(tracked)
    verify_export(2, 1, 0)
    require(tracked.stat().st_ino == new_tracked and receipt(tracked)["destination"] == prior
            and str(new_tracked) != prior["ino"], "stale receipt adopted")
    require((control.stat().st_ino, digest(control), receipt(control)["destination"]) == frozen,
            "unaffected sibling changed")
    return {"status": "pass", "scope": "synthetic historical Photo Filter export",
            "legacyStatus": "needs-prep", "untrackedCloneHeldOnExport": True,
            "untrackedCloneHeldOnRefresh": True, "staleDestinationReceiptHeld": True,
            "unaffectedSiblingReused": True, "privateBytesOnVerifiedReplacements": 0}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--filter-checkout", type=Path, required=True)
    parser.add_argument("--scratch-parent", type=Path, required=True)
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.error("requires a macOS APFS scratch directory")
    checkout = args.filter_checkout.resolve()
    binding = code_binding(checkout)
    with tempfile.TemporaryDirectory(dir=args.scratch_parent.resolve(), prefix="photo-filter-continuation-") as tmp:
        result = run(Path(tmp), checkout)
    require(binding == code_binding(checkout), "sources changed during rehearsal")
    revision = subprocess.check_output(["git", "rev-parse", "HEAD"], cwd=checkout, text=True).strip()
    result.update(filterRevision=revision, codeSha256=binding, probeSha256=digest(Path(__file__)))
    print(json.dumps(result, indent=2))
