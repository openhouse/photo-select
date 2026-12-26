"""Exercise the real HTTP routes, Finder and recursive launcher using only generated images."""
import argparse
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
from threading import Thread
import time
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from apfs_materialization import physical, SIZE

SELECT = Path(__file__).resolve().parents[1]
DATE = "2020-01-02T03:04:05Z"
NAMES = ["20200102T030405000000Z-" + x + ".jpg" for x in "abc"]


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def digest(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def receipt(file):
    key = hashlib.sha256(file.name.encode()).hexdigest()
    return json.loads((file.parent / ".photo-materialization" / key[:2] / (key + ".json")).read_text())["current"]


def request(url, payload=None, expected=200):
    data = None if payload is None else json.dumps(payload).encode()
    try:
        response = urlopen(Request(url, data=data, headers={"Content-Type": "application/json"}), timeout=60)
    except HTTPError as error:
        response = error
    with response:
        raw = response.read()
        require(response.status in (expected if isinstance(expected, tuple) else (expected,)),
                f"{url}: HTTP {response.status}: {raw[:400]!r}")
        return json.loads(raw) if "json" in response.headers.get("Content-Type", "") else raw


class Decisions(BaseHTTPRequestHandler):
    calls = 0

    def log_message(self, *args):
        pass

    def do_POST(self):
        if self.path != "/api/chat":
            self.send_error(404)
            return
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        props = body["format"]["properties"]
        names = sorted(props["decisions"]["items"]["properties"]["filename"]["enum"])
        require(set(names) <= set(NAMES), "unexpected model input")
        Decisions.calls += 1
        decisions = [{"filename": name, "decision": "aside" if len(names) > 1 and name == names[-1] else "keep",
                      "reason": "Deterministic synthetic storage exercise."} for name in names]
        minutes = [{"speaker": "Fixture", "text": "Inspect the generated frame."}] * props["minutes"]["minItems"]
        reply = {"message": {"role": "assistant", "content": json.dumps({"decisions": decisions, "minutes": minutes})},
                 "done": True, "model": "fixture"}
        raw = json.dumps(reply).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def fixture(root, checkout):
    library = root / "library"
    dated = library / "2020/01/02"
    dated.mkdir(parents=True)
    local = root / "local"
    local.mkdir()
    export = root / "exports"
    export.mkdir()
    metadata = root / "metadata"
    env_file = root / "fixture.env"
    env_file.write_text("# Synthetic storage profile\n")
    env = {**os.environ, "PF_ENV_FILE": str(env_file), "PF_LOCAL_ROOT": str(local),
           "PF_EXPORT_ROOT": str(export), "PF_LIBRARY_ROOT": str(library),
           "PF_ALBUM_METADATA_ROOT": str(metadata), "PF_SKIP_LEGACY_SYMLINK": "1",
           "PHOTO_COPY_POLICY": "require-clone", "DOTENV_CONFIG_PATH": str(env_file)}
    # A valid JPEG plus dense trailing data exercises both the image decoder and extent accounting.
    make_jpeg = "import sharp from 'sharp';process.stdout.write(await sharp({create:{width:32,height:32,channels:3,background:'navy'}}).jpeg().toBuffer());"
    header = subprocess.check_output(["node", "--input-type=module", "-e", make_jpeg], cwd=SELECT, env=env)
    photos = []
    with sqlite3.connect(library / ".osxphotos_export.db") as db:
        db.execute("CREATE TABLE export_data(filepath_normalized TEXT PRIMARY KEY, filepath TEXT, uuid TEXT)")
        for i, name in enumerate(NAMES):
            file = dated / name
            file.write_bytes(header + os.urandom(SIZE - len(header)))
            rel = str(file.relative_to(library))
            asset = "synthetic-asset-" + str(i)
            db.execute("INSERT INTO export_data VALUES(?,?,?)", (rel.lower(), rel, asset))
            photos.append({"uuid": asset, "original_filename": name.split("-")[-1], "date": DATE,
                           "score": {"overall": 10-i}, "persons": ["Fixture"]})
    for album in ("A", "B", "Lazy"):
        folder = metadata / "albums" / album
        folder.mkdir(parents=True)
        (folder / "photos.json").write_text(json.dumps(photos))
    return env, dated, local, export


def finder_copy(files, target):
    # Every Apple event receives explicit files in the disposable fixture as arguments.
    script = """on run argv
        set targetDir to POSIX file (item 1 of argv) as alias
        repeat with i from 2 to count of argv
            set sourceFile to POSIX file (item i of argv) as alias
            with timeout of 30 seconds
                tell application "Finder" to duplicate sourceFile to targetDir
            end timeout
        end repeat
    end run"""
    subprocess.run(["/usr/bin/osascript", "-e", script, str(target), *map(str, files)], check=True, timeout=100, stdout=subprocess.DEVNULL)


def other_volume(parent, root, env):
    if not parent or parent.stat().st_dev == root.stat().st_dev:
        return {"status": "unmeasured"}
    with tempfile.TemporaryDirectory(dir=parent, prefix="photo-cross-") as folder:
        source = Path(folder) / "synthetic"
        source.write_bytes(os.urandom(SIZE))
        code = """
          import {materialize} from './src/storage/materialize.js';
          const [src,dest] = process.argv.slice(1);
          let required; try { await materialize(src,dest,{policy:'require-clone'}); } catch (e) { required=e.code; }
          const {outcome,reason,logicalBytes} = await materialize(src,dest,{policy:'allow-copy'});
          console.log(JSON.stringify({required,outcome,reason,logicalBytes}));
        """
        dest = root / "cross-volume.jpg"
        row = json.loads(subprocess.check_output(["node", "--input-type=module", "-e", code, str(source), str(dest)],
                                                cwd=SELECT, env=env))
        require(row["required"] == row["reason"] == "EXDEV" and row["outcome"] == "copied" and
                row["logicalBytes"] == SIZE and digest(source) == digest(dest), "cross-volume policy")
        return {"status": "pass", **row}


def run(root, checkout, finder, alternate):
    env, dated, local, export = fixture(root, checkout)
    snapshot = {name: digest(dated/name) for name in NAMES}
    project = root / "project"
    project.mkdir()
    port = root / "port"
    log = root / "application.log"
    server_js = """
      import fs from 'node:fs';
      const {getLocalRoot,getLibraryRoot,getExportRoot,getAlbumMetadataRoot} = await import('./backend/config/storage-paths.js');
      for (const dir of [getLocalRoot(),getLibraryRoot(),getExportRoot(),getAlbumMetadataRoot()]) {
        if (!dir.startsWith(process.argv[1] + '/')) throw Error('Storage profile escaped the fixture');
      }
      const {app} = await import('./backend/app.js');
      const server = app.listen(0,'127.0.0.1',()=>fs.writeFileSync(process.argv[2],String(server.address().port)));
    """
    with log.open("w+") as stream:
        service = subprocess.Popen(["node", "--input-type=module", "-e", server_js, str(root), str(port)],
                                   cwd=checkout, env=env, stdout=stream, stderr=stream)
        try:
            for _ in range(300):
                if port.exists() or service.poll() is not None:
                    break
                time.sleep(.1)
            require(port.exists(), "Filter did not start: " + log.read_text()[-1200:])
            base = "http://127.0.0.1:" + port.read_text()
            api = base + "/api/albums/"
            request(api + "A/prepare", {}, expected=(200, 202))
            for _ in range(300):
                status = request(api + "A/status")
                if status["status"] in ("ready","error"):
                    break
                time.sleep(.1)
            require(status["status"] == "ready" and status["materialization"]["cloned"] == 3, str(status))
            a = request(api + "A/export-all", {})["stats"]
            b = request(api + "B/export-all", {})["stats"]
            replay = request(api + "A/export-all", {})["stats"]
            top = request(api + "A/export-top-n", {"n":1,"persons":["Fixture"]})["stats"]
            require(a["cloned"] == b["cloned"] == replay["reused"] == 3, "album membership counts")
            require(top["cloned"] >= 22 and top["reused"] >= 1, str(top))
            require(request(base + "/images/Lazy/" + NAMES[0]) == (dated/NAMES[0]).read_bytes(), "lazy bytes")
            sources = [export / "A/_all" / name for name in NAMES]
            if finder:
                finder_copy(sources, project)
            else:
                for file in sources:
                    subprocess.run(["/bin/cp", "-c", str(file), str(project/file.name)], check=True)
            before_moves = {name:(project/name).stat().st_ino for name in NAMES}
            mock = ThreadingHTTPServer(("127.0.0.1",0), Decisions)
            thread = Thread(target=mock.serve_forever,daemon=True)
            thread.start()
            try:
                url = f"http://127.0.0.1:{mock.server_port}"
                cmd = ["bash", str(SELECT/"photo-select-here.sh"), "--dir", str(project), "--provider", "ollama",
                       "--ollama-base-url", url, "--model", "fixture", "--disable-photo-filter", "--workers", "1",
                       "--batch-size", "3", "--target-level-size", "2", "--copy-policy", "require-clone"]
                for attempt in range(2):
                    cli = subprocess.run(cmd, env={**env,"OLLAMA_BASE_URL":url}, capture_output=True, text=True, timeout=100)
                    require(cli.returncode == 0, cli.stderr[-1500:] + cli.stdout[-1800:])
                    require(Decisions.calls == 2, f"expected two selection batches across resume; got {Decisions.calls}: {cli.stdout[-1500:]}")
            finally:
                mock.shutdown()
                mock.server_close()
                thread.join()
            moved = [project/"_keep/_keep"/NAMES[0], project/"_keep/_aside"/NAMES[1], project/"_aside"/NAMES[2]]
            for file in moved:
                record = receipt(file)
                require(record["outcome"] == "moved" and file.stat().st_ino == before_moves[file.name] and
                        record["assetId"] == "synthetic-asset-" + str(NAMES.index(file.name)), "move identity or asset tag")
            require(all((project / d / ".ok").is_file() for d in ("_level-001","_keep/_level-002")), "level completion")
            files = [f for f in root.rglob("*.jpg") if ".photo-materialization" not in f.parts]
            unknown = 0
            for name in NAMES:
                siblings = [f for f in files if f.name == name]
                require(len({(f.stat().st_dev,f.stat().st_ino) for f in siblings}) == len(siblings), "aliased sibling")
                require(all(digest(f) == snapshot[name] for f in siblings), "sibling version")
                for f in siblings:
                    if f.parent != dated:
                        require(receipt(f)["assetId"] == "synthetic-asset-" + str(NAMES.index(name)), "asset provenance")
                observations = [physical(f) for f in siblings]
                if any(v is None for v in observations):
                    unknown += 1
                else:
                    require(len({v["cloneId"] for v in observations}) == 1 and all(v["privateBytes"] == 0 for v in observations),
                            "pre-edit sharing: " + str(observations))
            edited = moved[0]
            with edited.open("r+b") as h:
                h.seek(SIZE-1)
                byte = h.read(1)[0]
                h.seek(-1,2)
                h.write(bytes([byte ^ 255]))
                h.flush()
                os.fsync(h.fileno())
            require(digest(edited) != snapshot[edited.name] and all(digest(f) == snapshot[f.name] for f in files if f != edited),
                    "edit isolation")
            after = physical(edited)
            if after:
                require(0 < after["privateBytes"] < SIZE, "private allocation after edit")
            frozen = digest(edited)
            canonical_edit = dated / (Path(NAMES[0]).stem + "_edited.jpg")
            canonical_edit.write_bytes((dated/NAMES[0]).read_bytes() + b"new rendered edition")
            metadata_path = root / "metadata/albums/A/photos.json"
            metadata = json.loads(metadata_path.read_text())
            metadata[0]["hasadjustments"] = True
            metadata_path.write_text(json.dumps(metadata))
            with sqlite3.connect(root / "library/.osxphotos_export.db") as db:
                relative = str(canonical_edit.relative_to(root / "library"))
                db.execute("INSERT INTO export_data VALUES(?,?,?)", (relative.lower(), relative, metadata[0]["uuid"]))
            held = request(api + "A/export-all", {}, expected=409)["stats"]
            require(held["unknown"] == 1 and held["reused"] == 2, str(held))
            refreshed = request(api + "A/export-all", {"refreshRenditions":True})["stats"]
            require(refreshed["cloned"] == 1 and refreshed["reused"] == 2, str(refreshed))
            require(digest(edited) == frozen and digest(export/"B/_all"/NAMES[0]) == snapshot[NAMES[0]], "frozen editions")
            require(digest(sources[0]) == digest(canonical_edit) and digest(dated/NAMES[0]) == snapshot[NAMES[0]]
                    and receipt(sources[0])["resource"].endswith("_edited.jpg"), "explicit Photos edit refresh failed")
            inventory = subprocess.check_output([sys.executable, str(SELECT/"evals/apfs_materialization.py"),
                                                 "--inventory", str(project)], text=True)
            rows = [json.loads(line) for line in inventory.splitlines()]
            require(len(rows) == 8 and all("sha256" in row for row in rows), "read-only inventory")
            return {"status": "unknown" if unknown or after is None else "pass",
                    "staging": "Finder duplicate" if finder else "cp -c", "bytesPerSource":SIZE,
                    "syntheticAssets":3,"distinctFilesBeforeEdit":len(files),"verifiedSiblingHashesAfterEdit":len(files)-1,
                    "preEditPrivateBytesPerFile":None if unknown else 0, "editedPrivateBytes":after and after["privateBytes"],
                    "exportAllClonesPerAlbum":[a["cloned"], b["cloned"]],"exportAllReusedOnRepeat":replay["reused"],
                    "topN":top,"lazyImage":"pass","archiveSizes":[3,2],"movedWorkingFiles":3,
                    "localDecisionCallsAcrossTwoRuns":Decisions.calls, "changedRenditionHeld":held["unknown"],
                    "explicitRefreshFrozenSelections":"pass","inventoryRows":len(rows),
                    "crossVolume":other_volume(alternate,root,env)}
        finally:
            service.terminate()
            service.wait(timeout=15)


def code_binding(checkout):
    files = {
        "photo-select": (SELECT, ["photo-select-here.sh", "package-lock.json", "src/index.js", "src/fsx.js",
            "src/storage/*.js", "src/archive/*.js", "src/orchestrator.js", "src/imageSelector.js",
            "evals/apfs_materialization.py", "evals/apfs_workflow.py"]),
        "photo-filter": (checkout, ["package-lock.json", "backend/app.js",
            "backend/config/storage-paths.js", "backend/config/load-env.js", "backend/routes/api.js",
            "backend/controllers/api/export-*.js", "backend/controllers/api/photos-controller.js",
            "backend/middleware/images.js", "backend/storage/*.js", "backend/utils/clone-file.js",
            "backend/utils/materialize-album-image.js", "backend/utils/export-status.js", "backend/utils/run-python-script.js",
            "backend/utils/prepare-album.js", "backend/utils/export-copies.js",
            "backend/scripts/resolve_exported_renditions.py"]),
    }
    result = {}
    for name, (directory, patterns) in files.items():
        paths = sorted({p for pattern in patterns for p in directory.glob(pattern)})
        manifest = {str(p.relative_to(directory)): digest(p) for p in paths}
        result[name] = hashlib.sha256(json.dumps(manifest, sort_keys=True).encode()).hexdigest()
    return result


def controls(parent, checkout):
    script = str(SELECT / "evals/apfs_materialization.py")
    command = [sys.executable, script, "--scratch-parent", str(parent), "--check-select", "--check-filter", str(checkout)]
    run = subprocess.run(command, capture_output=True, text=True)
    require(run.returncode in (0,2), "Storage controls failed: " + run.stderr[-500:])
    result = json.loads(run.stdout)
    def summarize(row):
        return {"observed":row["observed"], "privateBytesBefore":(row.get("destinationBefore") or {}).get("privateBytes"),
                "privateBytesAfter":(row.get("destinationAfterEdit") or {}).get("privateBytes"), "sourceUnchanged":row.get("sourceUnchanged")}
    return {"status":result["status"], "observations":{r["primitive"]:summarize(r) for r in result["controls"]["results"] + result["helpers"]}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--filter-checkout", type=Path, required=True)
    parser.add_argument("--scratch-parent", type=Path, required=True)
    parser.add_argument("--other-volume", type=Path)
    parser.add_argument("--finder", action="store_true", help="duplicate only the three generated files using Finder")
    args = parser.parse_args()
    if sys.platform != "darwin":
        parser.exit(2, "APFS workflow requires macOS\n")
    checkout = args.filter_checkout.resolve()
    binding = code_binding(checkout)
    calibration = controls(args.scratch_parent,checkout)
    with tempfile.TemporaryDirectory(dir=args.scratch_parent.resolve(), prefix="photo-workflow-") as scratch:
        report = run(Path(scratch), args.filter_checkout.resolve(), args.finder, args.other_volume)
    require(binding == code_binding(checkout), "application or evaluator changed during measurement")
    report["controls"] = calibration
    if calibration["status"] != "pass":
        report["status"] = calibration["status"]
    report["codeSha256"] = binding
    report["runtime"] = json.loads(subprocess.check_output(["node", "-p",
        "JSON.stringify({node:process.version,libuv:process.versions.uv,arch:process.arch})"], text=True))
    report["runtime"]["macOS"] = subprocess.check_output(["sw_vers","-productVersion"], text=True).strip()
    print(json.dumps(report, indent=2))
    sys.exit(0 if report["status"] == "pass" else 2)
