import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
spec=importlib.util.spec_from_file_location("overture_import",Path(__file__).resolve().parents[1]/"scripts/import_overture.py")
imp=importlib.util.module_from_spec(spec)
spec.loader.exec_module(imp)
class OvertureTest(unittest.TestCase):
    def test_index_and_atomic_failure(self):
        with tempfile.TemporaryDirectory() as d:
            output=Path(d)/"o.sqlite"
            geom={"type":"Polygon","coordinates":[[[39.7,47.22],[39.71,47.22],[39.71,47.23],[39.7,47.23],[39.7,47.22]]]}
            row=("gers-1",json.dumps(geom),'{"sources":[{"dataset":"OpenStreetMap"}]}',39.7,47.22,39.71,47.23)
            meta=imp.build([row],output,imp.PILOT,imp.RELEASE)
            self.assertEqual(meta["count"],"1")
            with sqlite3.connect(output) as db:
                self.assertEqual(json.loads(db.execute("SELECT feature FROM buildings").fetchone()[0])["geometry"],geom)
                self.assertEqual(db.execute("SELECT count(*) FROM spatial").fetchone()[0],1)
            old=output.read_bytes()
            with self.assertRaises(ValueError): imp.build([],output,imp.PILOT,imp.RELEASE)
            self.assertEqual(output.read_bytes(),old)
            with self.assertRaises(ValueError): imp.bounds("0,0,1,1")
