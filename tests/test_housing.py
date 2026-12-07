import importlib.util
import sqlite3
import tempfile
import unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("housing",Path(__file__).resolve().parents[1]/"scripts/import_housing.py")
housing=importlib.util.module_from_spec(spec);spec.loader.exec_module(housing)
class HousingTest(unittest.TestCase):
    def test_exact_region_and_ids(self):
        with tempfile.TemporaryDirectory() as d:
            src=Path(d)/"source.csv";out=Path(d)/"housing.sqlite"
            src.write_text("region;address;id;year\nРостовская область;Дом 1;61:44:0000001:1;1980\nМосква;Дом 2;77:44:0000001:1;1981\n61;Дом 3;invalid;1982\n",encoding="utf-8")
            mapping={"region":"region","address":"address","cadastre":"id","year":"year"}
            meta=housing.build(src,out,mapping,"2026-08-01","GIS ЖКХ","fixture","https://dom.gosuslugi.ru/")
            self.assertEqual(meta["count"],"1");self.assertEqual(meta["skipped"],"1")
            with sqlite3.connect(out) as db:self.assertEqual(db.execute("SELECT cadastre FROM houses").fetchone()[0],"61:44:0000001:1")
            old=out.read_bytes()
            with self.assertRaises(ValueError): housing.build(src,out,{"region":"missing","address":"address","cadastre":"id"},"2026-08-01","GIS ЖКХ","fixture","https://dom.gosuslugi.ru/")
            self.assertEqual(out.read_bytes(),old)
