"""Register a historical album and Export All clone, then use the ordinary route twice."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile

from apfs_filter_continuation_probe import ROUTES
from apfs_workflow import fixture, NAMES, digest, physical, receipt, require


def identity(file):
    st = file.stat()
    return {"dev": str(st.st_dev), "ino": str(st.st_ino)}


def run(root, checkout):
    env, dated, local, exports = fixture(root, checkout)
    name = NAMES[0]
    meta = Path(env["PF_ALBUM_METADATA_ROOT"]) / "albums/A/photos.json"
    photo = json.loads(meta.read_text())[0]
    meta.write_text(json.dumps([photo]))
    source = dated / name
    scratch = root / 'historical-reads'
    scratch.mkdir(mode=0o700)
    env['PF_HISTORICAL_HASH_SCRATCH'] = str(scratch.resolve())
    payload = source.read_bytes()
    marker = '0081;65540c01;PhotoFixture;'
    subprocess.run(['/usr/bin/xattr', '-w', 'com.apple.quarantine', marker, str(source)], check=True)
    album = local / "albums/A/images" / name
    target = exports / "A/_all" / name
    manifest = root / 'manifest.json'
    proof = dict(albumUUID='A', filename=name, assetId=photo['uuid'], resource='2020/01/02/'+name,
                 sha256=digest(source), libraryId=identity(source), copies=[])

    os.utime(source, ns=(1000000000000000000, source.stat().st_mtime_ns))
    before = source.stat()

    def adopt(ok):
        manifest.write_text(json.dumps(proof))
        p = subprocess.run(['node','backend/scripts/adopt-historical-clones.mjs',str(manifest)],
                           cwd=checkout,env=env,capture_output=True,text=True)
        require((p.returncode == 0) == ok, p.stderr[-500:] or 'unexpected adoption result')

    for kind, dest in [('album',album),('export-all',target)]:
        dest.parent.mkdir(parents=True)
        old = root / (kind + '.displaced')
        old.write_bytes(payload)
        subprocess.run(['/bin/cp','-c',str(source),str(dest)],check=True)
        require(physical(dest) == physical(source) and physical(dest)['privateBytes'] == 0, 'unverified clone')
        entry = dict(kind=kind,destinationId=identity(dest),displaced=dict(id=identity(old),path=str(old)))
        proof['copies'].append(entry)
        if kind == 'album':
            saved = proof['resource']
            proof['resource'] = 'wrong-edition.jpg'
            adopt(False)
            require(not (dest.parent / '.photo-materialization').exists(), 'mismatched rendition credited')
            proof['resource'] = saved
            adopt(True)
    adopt(True)  # Fresh process after only the album receipt was written.
    ops = [receipt(p)['operationId'] for p in (album,target)]
    for _ in range(2):
        raw = subprocess.check_output(['node','--input-type=module','-e',ROUTES,str(root),'export-all','false'],
                                      cwd=checkout,env=env,text=True)
        res = json.loads(raw.splitlines()[-1])
        require(res['code'] == 200 and res['body']['stats']['reused'] == 1, 'historical export not reused')
    for entry in proof['copies']:
        Path(entry['displaced']['path']).unlink()
    adopt(True)
    require([receipt(p)['operationId'] for p in (album,target)] == ops, 'retry changed identity')
    after = source.stat()
    require(all(getattr(before, k) == getattr(after, k) for k in
                ('st_ino', 'st_atime_ns', 'st_mtime_ns', 'st_ctime_ns')) and
            getattr(before, 'st_birthtime_ns', before.st_birthtime) == getattr(after, 'st_birthtime_ns', after.st_birthtime),
            'keeper dates or identity changed')
    for file in (source, album, target):
        value = subprocess.check_output(['/usr/bin/xattr', '-p', 'com.apple.quarantine', str(file)], text=True).strip()
        require(value == marker, 'keeper quarantine was not inherited')
    require(not list(scratch.iterdir()), 'a disposable verification clone remains')
    # A later reader can advance atime after a valid release. Do that on a
    # generated destination and independently verify its bytes and sharing.
    os.utime(target, ns=(1000000000000000000, target.stat().st_mtime_ns))
    released = target.stat()
    require(target.read_bytes() == payload, 'later read returned different data')
    readback = target.stat()
    require(readback.st_atime_ns > released.st_atime_ns and
            (readback.st_ino, readback.st_mtime_ns, readback.st_ctime_ns) ==
            (released.st_ino, released.st_mtime_ns, released.st_ctime_ns) and
            physical(target) == physical(source), 'unexpected later read result')
    with target.open('r+b') as f:
        f.seek(1000); old = f.read(1); f.seek(1000); f.write(bytes([old[0]^1]))
    require(digest(source) == digest(album) == proof['sha256'] and digest(target) != proof['sha256'], 'edit leaked')
    return dict(status='pass', twoIndexedClones=True, keeperReadDatesPreserved=True, keeperQuarantineInherited=True,
                laterReadAdvancedOnlyAccessDate=True, incorrectEditionHeld=True,
                retryAfterAlbumReceipt=True, restartedExportReuses=[1,1], retryAfterRelease=True,
                siblingHashesPreservedAfterEdit=2, targetPrivateBytesAfterEdit=physical(target)['privateBytes'])


if __name__ == '__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--filter-checkout',type=Path,required=True)
    parser.add_argument('--scratch-parent',type=Path,required=True)
    args=parser.parse_args()
    with tempfile.TemporaryDirectory(dir=args.scratch_parent.resolve(),prefix='pf-adoption-eval-') as folder:
        result=run(Path(folder),args.filter_checkout.resolve())
    checkout=args.filter_checkout.resolve()
    result['sourceSha256']={name:digest(checkout/name) for name in [
        'backend/scripts/adopt-historical-clones.mjs','backend/storage/materialize.js','backend/storage/native.js',
        'backend/controllers/api/export-all.js','backend/utils/materialize-album-image.js']}
    result['probeSha256']=digest(Path(__file__))
    print(json.dumps(result,indent=2))
