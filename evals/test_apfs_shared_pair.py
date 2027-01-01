import hashlib
import unittest

from apfs_shared_pair import paired_bytes


class SharedPairAccounting(unittest.TestCase):
    def setUp(self):
        digest = hashlib.sha256(b"fixture image").hexdigest()
        self.source = dict(device=7, inode=30, cloneID=50, sha256=digest)
        old = dict(device=7, ctimeNs=100, allocated=4096, private=0, fullReferences=2, links=1,
                   cloneID=60, sha256=digest)
        self.old = [dict(old, path=p, inode=i) for p, i in (("album.jpg", 31), ("select.jpg", 32))]
        self.last = dict(self.old[1], private=4096, fullReferences=1)
        self.new = [dict(v, inode=40+i, displacedID=v["inode"], keeperID=30, cloneID=50,
                         independentlyReopened=True) for i, v in enumerate(self.old)]

    def check(self, amounts=(0,4096)):
        return paired_bytes(self.old, self.last, self.new, self.source, amounts)

    def test_only_the_last_measured_allocation_counts(self):
        self.assertEqual(self.check(), 4096)
        for amounts in ([4096,4096], [0,0], [0,8192], [False,4096]):
            with self.subTest(amounts=amounts), self.assertRaises(ValueError):
                self.check(amounts)

    def test_partial_or_unseen_references_do_not_close_a_group(self):
        for target, key, wrong in ((self.old[0], "fullReferences", 3), (self.last,"fullReferences",2),
                                   (self.last,"private",512), (self.last,"ctimeNs",101),
                                   (self.old[1],"cloneID",51), (self.old[0],"links",2),
                                   (self.old[1],"path","album.jpg")):
            with self.subTest(key=key), self.assertRaises(ValueError):
                previous = target[key]
                try:
                    target[key] = wrong
                    self.check()
                finally:
                    target[key] = previous

    def test_each_replacement_must_reopen_at_its_own_original_path(self):
        for change in ({"private":1}, {"cloneID":60}, {"keeperID":32}, {"displacedID":31},
                       {"path":"other.jpg"}, {"independentlyReopened":False}, {"sha256":"0"*64}, {"inode":31}):
            previous = self.new[1]
            with self.subTest(change=change), self.assertRaises(ValueError):
                try:
                    self.new[1] = dict(previous, **change)
                    self.check()
                finally:
                    self.new[1] = previous
