#!/usr/bin/env python3
"""Build a local read-only address index from an official FULL GAR XML snapshot.
No coordinates are invented. Never use a delta archive as a full snapshot.
"""
import argparse
import datetime as dt
import os
from pathlib import Path, PurePosixPath
import re
import sqlite3
import tempfile
import unicodedata
import xml.etree.ElementTree as ET
import zipfile
from gar_remote import RemoteZip, archive_date, latest

REGION = "61"
CAD = re.compile(r"61:\d{2}:\d{6,7}:\d+")
GUID = re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", re.I)

def norm(value):
    return " ".join(unicodedata.normalize("NFKC", value).lower().replace("ё", "е").split())

class Snapshot:
    def __init__(self, path):
        self.remote = path if isinstance(path, RemoteZip) else None
        self.path = None if self.remote else Path(path)
        self.zip = zipfile.ZipFile(path) if self.remote or self.path.is_file() else None
        self.names = self.zip.namelist() if self.zip else [
            p.relative_to(self.path).as_posix() for p in self.path.rglob("*.XML")
        ] + [p.relative_to(self.path).as_posix() for p in self.path.rglob("*.xml")]
    def rows(self, prefix, region=True):
        pattern = re.compile(re.escape(prefix) + r"_\d{8}_.*\.xml$", re.I)
        matches = [n for n in self.names if pattern.fullmatch(PurePosixPath(n).name)
                   and ((PurePosixPath(n).parent.name == REGION) if region else
                        PurePosixPath(n).parent.name != REGION)]
        if len(matches) != 1:
            raise ValueError(f"{prefix}: expected one full snapshot XML, found {len(matches)}")
        with (self.zip.open(matches[0]) if self.zip else (self.path / matches[0]).open("rb")) as source:
            iterator = ET.iterparse(source, events=("start", "end"))
            _, root = next(iterator)
            for event, elem in iterator:
                if event == "end" and elem is not root:
                    yield elem.attrib
                    root.clear()
    def close(self):
        if self.zip:
            self.zip.close()

def active(row, date, actual=True):
    return row.get("ISACTIVE") == "1" and (not actual or row.get("ISACTUAL") == "1") and valid_on(row, date)

def valid_on(row, date):
    return row.get("STARTDATE", "0001-01-01")[:10] <= date <= row.get("ENDDATE", "9999-12-31")[:10]

def build(snapshot, output, date):
    dt.date.fromisoformat(date)
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".gar-", suffix=".sqlite", dir=output.parent)
    os.close(fd)
    src = None
    db = None
    try:
        src = Snapshot(snapshot)
        db = sqlite3.connect(tmp)
        db.executescript("""
            CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
            CREATE TABLE houses(object_id TEXT PRIMARY KEY,guid TEXT NOT NULL UNIQUE,
                address TEXT NOT NULL,city TEXT NOT NULL,street TEXT NOT NULL,house TEXT NOT NULL,
                city_key TEXT NOT NULL,street_key TEXT NOT NULL,street_label_key TEXT NOT NULL,
                house_key TEXT NOT NULL);
            CREATE TABLE cadastre(object_id TEXT NOT NULL REFERENCES houses(object_id),
                cad_num TEXT NOT NULL,PRIMARY KEY(object_id,cad_num));
        """)
        types = {x["ID"]: x.get("SHORTNAME") or x.get("NAME", "")
                 for x in src.rows("AS_HOUSE_TYPES", False)}
        extra = {x["ID"]: x.get("SHORTNAME") or x.get("NAME", "")
                 for x in src.rows("AS_ADDHOUSE_TYPES", False)}
        paramtypes = [x["ID"] for x in src.rows("AS_PARAM_TYPES", False)
                      if "кадастров" in norm(x.get("NAME", "")) and "номер" in norm(x.get("NAME", ""))]
        if len(paramtypes) != 1:
            raise ValueError("Cannot identify cadastral number parameter in AS_PARAM_TYPES")
        addr = {}
        for x in src.rows("AS_ADDR_OBJ"):
            if active(x, date):
                key = x["OBJECTID"]
                if key in addr:
                    raise ValueError("Duplicate active address object: " + key)
                addr[key] = (x["NAME"], x.get("TYPENAME", ""), x.get("LEVEL", ""))
        hierarchy = {}
        for x in src.rows("AS_ADM_HIERARCHY"):
            if active(x, date, False):
                key = x["OBJECTID"]
                if key in hierarchy:
                    raise ValueError("Duplicate active hierarchy: " + key)
                hierarchy[key] = x.get("PATH", "").split(".")
        omitted = 0
        count = 0
        for x in src.rows("AS_HOUSES"):
            if not active(x, date):
                continue
            oid, guid = x["OBJECTID"], x["OBJECTGUID"].lower()
            chain = [addr[k] for k in hierarchy.get(oid, []) if k != oid and k in addr]
            # Require a resolved regional hierarchy rather than guessing an address.
            if not chain or not any(level == "1" and "ростов" in norm(name) for name, _, level in chain) or not GUID.fullmatch(guid) or not x.get("HOUSENUM"):
                omitted += 1
                continue
            street = next((v for v in reversed(chain) if v[2] == "8"), ("", "", ""))
            city = next((v for v in reversed(chain) if v[2] in ("5", "6")), ("", "", ""))
            def label(v):
                return " ".join(p for p in (v[1], v[0]) if p)
            house = x["HOUSENUM"]
            for i in ("1", "2"):
                number = x.get("ADDNUM" + i)
                if number:
                    house += " " + " ".join(p for p in (extra.get(x.get("ADDTYPE" + i), ""), number) if p)
            address = ", ".join([label(v) for v in chain] +
                                [" ".join(p for p in (types.get(x.get("HOUSETYPE"), ""), house) if p)])
            db.execute("INSERT INTO houses VALUES(?,?,?,?,?,?,?,?,?,?)",
                       (oid, guid, address, city[0], street[0], house,
                        norm(city[0]), norm(street[0]), norm(label(street)), norm(house)))
            count += 1
        if not count:
            raise ValueError("No current houses with resolved regional hierarchy")
        for x in src.rows("AS_HOUSES_PARAMS"):
            if x.get("TYPEID") != paramtypes[0] or not valid_on(x, date):
                continue
            cad = x.get("VALUE", "").strip()
            if CAD.fullmatch(cad):
                db.execute("INSERT OR IGNORE INTO cadastre SELECT object_id,? FROM houses WHERE object_id=?",
                           (cad, x["OBJECTID"]))
        db.executescript("""
            CREATE INDEX houses_street ON houses(street_key,house_key,city_key);
            CREATE INDEX houses_street_label ON houses(street_label_key,house_key,city_key);
            CREATE INDEX cadastre_number ON cadastre(cad_num);
        """)
        meta = {"schema": "1", "region": REGION, "snapshot_date": date, "houses": str(count),
                "omitted": str(omitted), "source": "FNS GAR full XML"}
        db.executemany("INSERT INTO metadata VALUES(?,?)", meta.items())
        db.commit()
        db.close()
        db = None
        os.chmod(tmp, 0o644)
        os.replace(tmp, output)
        return meta
    finally:
        if db:
            db.close()
        if src:
            src.close()
        if os.path.exists(tmp):
            os.unlink(tmp)

if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", nargs="?", help="full official GAR ZIP, extracted root, or official HTTPS full ZIP URL")
    parser.add_argument("--latest", action="store_true", help="discover current official full ZIP through the FNS metadata service")
    parser.add_argument("--date", help="official snapshot date YYYY-MM-DD (required for local archives)")
    parser.add_argument("--output", default="data/gar61.sqlite")
    args = parser.parse_args()
    if args.latest:
        if args.snapshot or args.date:
            parser.error("--latest cannot be combined with snapshot or --date")
        args.snapshot, args.date = latest()
    if not args.snapshot:
        parser.error("provide snapshot or --latest")
    if args.snapshot.startswith("https://"):
        date = archive_date(args.snapshot)
        if args.date and args.date != date:
            parser.error("--date disagrees with official URL")
        print("FNS full snapshot:", date, flush=True)
        with RemoteZip(args.snapshot) as source:
            print(build(source, args.output, date), flush=True)
            print("Downloaded bytes:", source.downloaded, "range requests:", source.requests, flush=True)
    else:
        if not args.date:
            parser.error("--date required for local snapshot")
        print(build(args.snapshot, args.output, args.date))
