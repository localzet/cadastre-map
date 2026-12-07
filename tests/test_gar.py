import importlib.util
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
import zipfile
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
spec = importlib.util.spec_from_file_location("gar_import", Path(__file__).resolve().parents[1]/"scripts/import_gar.py")
gar = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gar)

class ImportTest(unittest.TestCase):
    def test_full_snapshot_and_atomic_failure(self):
        with tempfile.TemporaryDirectory() as d:
            root = Path(d)
            archive = root/"gar.zip"
            current = 'ISACTIVE="1" ISACTUAL="1" STARTDATE="2020-01-01" ENDDATE="2079-06-06"'
            def xml(z, prefix, body, regional=True):
                z.writestr(("61/" if regional else "")+prefix+"_20261204_a.XML", "<ROOT>"+body+"</ROOT>")
            with zipfile.ZipFile(archive,"w") as z:
                xml(z,"AS_HOUSE_TYPES",'<TYPE ID="2" SHORTNAME="д."/>',False)
                xml(z,"AS_ADDHOUSE_TYPES",'<TYPE ID="1" SHORTNAME="к."/>',False)
                xml(z,"AS_PARAM_TYPES",'<PARAM ID="8" NAME="Кадастровый номер"/>',False)
                xml(z,"AS_ADDR_OBJ",f'<OBJECT OBJECTID="10" NAME="Ростовская" TYPENAME="обл." LEVEL="1" {current}/><OBJECT OBJECTID="11" NAME="Ростов-на-Дону" TYPENAME="г." LEVEL="5" {current}/><OBJECT OBJECTID="12" NAME="Садовая" TYPENAME="ул." LEVEL="8" {current}/>')
                xml(z,"AS_ADM_HIERARCHY",'<ITEM OBJECTID="100" PATH="10.11.12.100" ISACTIVE="1" STARTDATE="2020-01-01" ENDDATE="2079-06-06"/>')
                xml(z,"AS_HOUSES",f'<HOUSE OBJECTID="100" OBJECTGUID="12345678-1234-1234-1234-123456789012" HOUSENUM="42" HOUSETYPE="2" ADDTYPE1="1" ADDNUM1="3" {current}/><HOUSE OBJECTID="101" OBJECTGUID="12345678-1234-1234-1234-123456789013" HOUSENUM="43" HOUSETYPE="2" {current}/>')
                xml(z,"AS_HOUSES_PARAMS",'<PARAM OBJECTID="100" TYPEID="8" VALUE="61:44:0000001:1" STARTDATE="2020-01-01" ENDDATE="2079-06-06"/><PARAM OBJECTID="100" TYPEID="8" VALUE="61:44:0000001:2" STARTDATE="2000-01-01" ENDDATE="2019-01-01"/>')
            output=root/"gar.sqlite"
            meta=gar.build(archive,output,"2026-12-04")
            self.assertEqual(meta["houses"],"1")
            self.assertEqual(meta["omitted"],"1")
            with sqlite3.connect(output) as db:
                self.assertEqual(db.execute("SELECT house FROM houses").fetchone()[0],"42 к. 3")
                self.assertEqual(db.execute("SELECT cad_num FROM cadastre").fetchall(),[("61:44:0000001:1",)])
            old=output.read_bytes()
            with zipfile.ZipFile(archive,"w") as z:
                z.writestr("invalid.xml","<ROOT/>")
            with self.assertRaises(ValueError):
                gar.build(archive,output,"2026-12-04")
            self.assertEqual(output.read_bytes(),old)
