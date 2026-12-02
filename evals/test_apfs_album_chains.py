import hashlib
import unittest

from apfs_album_chains import chain_bytes, STAGES


def fingerprint(value):
    return hashlib.sha256(value.encode()).hexdigest()


def fixture():
    chains = []
    batches = [dict(stage=s, releaseSHA256=fingerprint(s), independentSHA256=fingerprint(s + " readback"),
                    files=[], releasedBytes=0) for s in STAGES]
    for i, allocation in enumerate((4096, 8192)):
        start = i * 100
        digest = fingerprint(str(i))
        keeper = dict(device=5, inode=start+1, cloneID=start+1, sha256=digest)
        originals, replacements = [], []
        for j, stage in enumerate(STAGES):
            path = f"{stage}/photo-{i}.jpg"
            prior = dict(path=path, device=5, inode=start+10+j, ctimeNs=1000, allocated=allocation,
                         private=allocation if j == 0 else 0, fullReferences=1 if j == 0 else 2, links=1,
                         cloneID=start+(10 if j == 0 else 20), sha256=digest)
            new = dict(path=path, device=5, inode=start+30+j, links=1, private=0, cloneID=keeper["cloneID"],
                       sha256=digest, independentlyReopened=True, keeperID=keeper["inode"], displacedID=prior["inode"])
            originals.append(prior)
            replacements.append(new)
            amount = 0 if stage == "export" else allocation
            batches[j]["files"].append(dict(path=path, device=5, oldInode=prior["inode"], newInode=new["inode"],
                                            sha256=digest, privateBytes=amount))
            batches[j]["releasedBytes"] += amount
        pair = dict(keeper=keeper, originals=originals[1:], replacements=replacements[1:],
                    lastOriginal=dict(originals[2], fullReferences=1, private=allocation), releasedBytes=[0, allocation])
        source = {key: replacements[0][key] for key in ("path", "device", "inode")}
        proofs = {b["stage"]: {k:b[k] for k in ("independentSHA256", "releaseSHA256")} for b in batches}
        chains.append(dict(albumOriginal=originals[0], albumReplacement=replacements[0], pair=pair,
                           exportParent=source, readbacks=proofs))
    return chains, batches


class AlbumChainAccounting(unittest.TestCase):
    def test_reconcile_two_distinct_allocations_per_chain(self):
        chains, batches = fixture()
        self.assertEqual(chain_bytes(chains, batches), dict(album=12288, export=0, working=12288))

    def test_equal_batch_total_cannot_hide_crossed_files_or_missing_releases(self):
        for change in ("amounts", "path", "original", "stage", "missing", "duplicate batch", "swapped readback", "batch total"):
            with self.subTest(change=change), self.assertRaises(ValueError):
                chains, batches = fixture()
                first, second = batches[2]["files"]
                if change == "amounts":
                    first["privateBytes"], second["privateBytes"] = second["privateBytes"], first["privateBytes"]
                elif change == "path":
                    first["path"] = second["path"]
                elif change == "original":
                    first["oldInode"] = second["oldInode"]
                elif change == "stage":
                    batches[0]["stage"] = "export"
                elif change == "missing":
                    batches.pop()
                elif change == "duplicate batch":
                    batches.append(batches[2])
                elif change == "swapped readback":
                    batches[0]["independentSHA256"], batches[2]["independentSHA256"] = (
                        batches[2]["independentSHA256"], batches[0]["independentSHA256"])
                else:
                    batches[2]["releasedBytes"] *= 2
                chain_bytes(chains, batches)

    def test_wrong_parent_or_overlapping_native_allocations_hold(self):
        for change in ("upstream", "old group", "keeper group", "identity", "historical private", "live private"):
            with self.subTest(change=change), self.assertRaises(ValueError):
                chains, batches = fixture()
                first, second = chains
                if change == "upstream":
                    second["exportParent"] = first["exportParent"]
                elif change == "old group":
                    second["albumOriginal"]["cloneID"] = first["pair"]["originals"][0]["cloneID"]
                elif change == "keeper group":
                    second["albumOriginal"]["cloneID"] = first["pair"]["keeper"]["cloneID"]
                elif change == "identity":
                    second["albumReplacement"]["inode"] = first["albumOriginal"]["inode"]
                elif change == "historical private":
                    second["albumOriginal"]["private"] -= 512
                else:
                    second["albumReplacement"]["private"] = 512
                chain_bytes(chains, batches)
