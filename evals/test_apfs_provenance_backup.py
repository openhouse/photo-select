"""Synthetic Mac provenance backup and device observations."""
import hashlib
import json
import unittest

from apfs_provenance_backup import verify_provenance_backup


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


class ProvenanceBackup(unittest.TestCase):
    def test_separate_provenance_backup_names_the_original_volume_and_exact_exchange(self):
        source = dict(volumeUUID="source", physicalDisks=["disk1", "disk2"])
        recovery = dict(volumeUUID="backup", physicalDisks=["disk3"])
        choice = b'{"decision":"preserve the earlier record"}'
        choice_hash = hashlib.sha256(choice).hexdigest()
        row = dict(directory="album", name="study.jpg", asset="asset-a", sha256=digest("photo"),
                   oldID=21, newID=31, oldCtime=17, oldHex="0102", newHex="a7", decisionSha256=choice_hash)
        bundle = dict(volume="source", records=[row])

        def verify(content=bundle, target=recovery, expected_rows=None, decision_bytes=choice, checksum=None):
            raw = content if isinstance(content, bytes) else json.dumps(content).encode()
            return verify_provenance_backup(raw, checksum or hashlib.sha256(raw).hexdigest(),
                decision_bytes, choice_hash, source=source, recovery=target,
                records=[row] if expected_rows is None else expected_rows)

        self.assertEqual(verify(), 1)
        for change in [
            dict(content=dict(bundle, volume="other")),
            dict(target=dict(recovery, volumeUUID="source")),
            dict(target=dict(recovery, physicalDisks=["disk2", "disk3"])),
            dict(target=dict(recovery, physicalDisks=["disk2s3"])),
            dict(target=dict(recovery, physicalDisks=[])),
            dict(content=dict(bundle, records=[])),
            dict(expected_rows=[dict(row, sha256=digest("different photo"))]),
            dict(expected_rows=[dict(row, newID=32)]),
            dict(decision_bytes=choice+b" "),
            dict(checksum=digest("other archive")),
            dict(content=dict(bundle, records=[row,row]), expected_rows=[row,row]),
            dict(content=(b'{"volume":"wrong",' + json.dumps(bundle).encode()[1:])),
        ]:
            with self.subTest(change=change), self.assertRaises(ValueError):
                verify(**change)
