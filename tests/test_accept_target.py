import importlib.util
import pathlib
import sqlite3
import tempfile
import unittest
spec=importlib.util.spec_from_file_location("accept_target",pathlib.Path(__file__).resolve().parents[1]/"scripts/accept_target.py")
mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
class ReferenceTest(unittest.TestCase):
    def test_selects_only_unique_pair(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d)
            with sqlite3.connect(root/"gar61.sqlite") as db:
                db.executescript("CREATE TABLE houses(object_id TEXT,guid TEXT); CREATE TABLE cadastre(object_id TEXT,cad_num TEXT); INSERT INTO houses VALUES('1','a'),('2','b'),('3','c'); INSERT INTO cadastre VALUES('1','x'),('2','y'),('3','z');")
            with sqlite3.connect(root/"housing61.sqlite") as db:
                db.executescript("CREATE TABLE houses(fias TEXT,cadastre TEXT); INSERT INTO houses VALUES('a','y'),('b','y'),('c','z');")
            self.assertEqual(mod.select_reference(root),("c","z"))
            with sqlite3.connect(root/"housing61.sqlite") as db: db.execute("INSERT INTO houses VALUES('c','z')")
            with self.assertRaises(ValueError):mod.select_reference(root)
