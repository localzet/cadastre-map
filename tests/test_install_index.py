import importlib.util
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("install_index",Path(__file__).resolve().parents[1]/"scripts/install_index.py")
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

def index(path,release="2026-11-18.0",bounds=(38,45.9,44.4,50.4),orphan=False):
    with sqlite3.connect(path) as db:
        db.executescript("CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT); CREATE TABLE buildings(rowid INTEGER PRIMARY KEY,gers_id TEXT,feature TEXT); CREATE VIRTUAL TABLE spatial USING rtree(rowid,w,e,s,n);")
        db.executemany("INSERT INTO metadata VALUES(?,?)",dict(schema="1",source="Overture Maps GeoParquet",release=release,bounds=json.dumps(bounds),count="1").items())
        db.execute("INSERT INTO buildings VALUES(1,'id','{}')")
        db.execute("INSERT INTO spatial VALUES(?,39,40,47,48)",(2 if orphan else 1,))
    return path

class InstallTests(unittest.TestCase):
    def test_verify_atomic_replacement_backup_and_idempotence(self):
        with tempfile.TemporaryDirectory() as root:
            d=Path(root);data=d/"data"
            a=index(d/"a.sqlite",release="2026-11-18.0")
            b=index(d/"b.sqlite",release="2026-11-18.1")
            first=m.install("overture",a,data,m.digest(a))
            self.assertTrue(first["checksum_verified"])
            dest=data/m.FILES["overture"]
            old=m.digest(dest)
            with self.assertRaisesRegex(ValueError,"SHA-256 mismatch"):m.install("overture",b,data,"0"*64)
            self.assertEqual(m.digest(dest),old)
            second=m.install("overture",b,data)
            self.assertTrue(second["previous_available"])
            self.assertEqual(m.digest(data/(dest.name+".previous")),old)
            self.assertEqual(m.digest(dest),m.digest(b))
            self.assertEqual(m.install("overture",b,data)["status"],"unchanged")
            with self.assertRaisesRegex(ValueError,"older snapshot"):m.install("overture",a,data)
            self.assertEqual(m.digest(dest),m.digest(b))
    def test_reject_corrupt_orphan_smaller_and_sidecar(self):
        with tempfile.TemporaryDirectory() as root:
            d=Path(root);data=d/"data";a=index(d/"a.sqlite");m.install("overture",a,data)
            smaller=index(d/"small.sqlite",bounds=(39,47,40,48))
            with self.assertRaisesRegex(ValueError,"smaller coverage"):m.install("overture",smaller,data)
            bad=index(d/"bad.sqlite",orphan=True)
            with self.assertRaisesRegex(ValueError,"RTree mismatch"):m.install("overture",bad,data)
            corrupt=d/"corrupt";corrupt.write_bytes(b"not sqlite")
            with self.assertRaises(sqlite3.DatabaseError):m.install("overture",corrupt,data)
            Path(str(a)+"-wal").touch()
            with self.assertRaisesRegex(ValueError,"sidecar"):m.install("overture",a,data)
            self.assertEqual(m.digest(data/m.FILES["overture"]),m.digest(a))
    def test_wrong_kind_is_rejected(self):
        with tempfile.TemporaryDirectory() as root:
            d=Path(root);a=index(d/"a.sqlite")
            with self.assertRaises((ValueError,KeyError)):m.install("gar",a,d/"data")
