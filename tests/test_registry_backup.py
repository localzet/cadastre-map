import importlib.util
import json
import sqlite3
import tempfile
import unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("registry_backup",Path(__file__).resolve().parents[1]/"scripts/registry_backup.py")
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

def registry(path):
    db=sqlite3.connect(path)
    db.execute("CREATE TABLE registry(singleton INTEGER PRIMARY KEY,revision INTEGER NOT NULL,state TEXT NOT NULL)")
    state={"schema":1,"records":[{"id":"12345678-1234-1234-1234-123456789012","keys":["source1"],"accepted":None,"history":[{"at":"2026-12-01T00:00:00Z","action":"register"}]}]}
    db.execute("INSERT INTO registry VALUES(1,1,?)",(json.dumps(state),));db.commit()
    return db
class BackupTest(unittest.TestCase):
    def test_backup_live_and_restore_without_overwrite(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);source=root/"live.sqlite";backup=root/"backup.sqlite";out=root/"restore.sqlite"
            db=registry(source)
            try:
                db.execute("PRAGMA journal_mode=WAL")
                b=m.snapshot(source,backup)
                self.assertEqual(b["revision"],1);self.assertEqual(b["history_events"],1)
                self.assertEqual(backup.stat().st_mode&0o777,0o600)
                with self.assertRaisesRegex(ValueError,"already exists"):m.snapshot(source,backup)
                with self.assertRaisesRegex(ValueError,"Stop gateway"):m.snapshot(backup,out,True,b["sha256"])
                with self.assertRaisesRegex(ValueError,"checksum mismatch"):m.snapshot(backup,out,True,"0"*64,True)
                self.assertFalse(out.exists())
                restored=m.snapshot(backup,out,True,b["sha256"],True)
                self.assertEqual(restored["revision"],1);self.assertEqual(m.validate(out),m.validate(backup))
                with self.assertRaisesRegex(ValueError,"new path"):m.snapshot(backup,out,True,b["sha256"],True)
            finally:db.close()
    def test_invalid_revision_rejected_without_destination(self):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d);src=root/"bad.sqlite";out=root/"backup.sqlite";db=registry(src)
            db.execute("UPDATE registry SET revision=2");db.commit();db.close()
            with self.assertRaisesRegex(ValueError,"Revision/history"):m.snapshot(src,out)
            self.assertFalse(out.exists())
