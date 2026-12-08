#!/usr/bin/env python3
"""Import permitted GIS housing-registry data as reference attributes, never geometry."""
import argparse
import csv
import datetime
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile

GUID = re.compile(r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}",re.I)
CAD = re.compile(r"61:\d{2}:\d{6,7}:\d+")
FIELDS = ("address","year","floors","area","wall","condition","wear","management")
REGIONS = {"61","ростовская область","ростовская обл","ростовская обл."}

def rows(path):
    if path.suffix.lower()==".xlsx":
        import openpyxl
        book=openpyxl.load_workbook(path,read_only=True,data_only=True)
        try:
            for sheet in book:
                it=sheet.values
                header=next(it,None)
                if header is None: continue
                names=[str(v).strip() if v is not None else "" for v in header]
                yield names,(dict(zip(names,row)) for row in it)
        finally: book.close()
    else:
        with path.open(encoding="utf-8-sig",newline="") as stream:
            reader=csv.DictReader(stream,delimiter=";")
            yield reader.fieldnames or [],reader

def text(v):
    return str(v).strip() if v is not None else ""

def build(source,output,mapping,snapshot_date,provider,license,source_url,*,date_kind='snapshot',reference_period=None,upstream_sha256=None):
    datetime.date.fromisoformat(snapshot_date)
    if date_kind not in ('snapshot','publication'):raise ValueError('Invalid date kind')
    if date_kind=='publication' and not reference_period:raise ValueError('Publication date requires reference period')
    if reference_period and (not re.fullmatch(r'\d{4}-\d{2}',reference_period) or not 1<=int(reference_period[-2:])<=12 or reference_period>snapshot_date[:7]):raise ValueError('Invalid reference period')
    if upstream_sha256 and not re.fullmatch(r'[a-f0-9]{64}',upstream_sha256):raise ValueError('Invalid upstream SHA-256')
    if provider not in ("GIS ЖКХ","GIS ЖКХ / Если быть точным"): raise ValueError("Unrecognized provider")
    if not license.strip() or not source_url.startswith("https://"): raise ValueError("Specify source URL and applicable terms")
    if not {"region","address"}<=mapping.keys() or not {"fias","cadastre"}&mapping.keys(): raise ValueError("Map region, address and at least one exact identifier")
    if set(mapping)-set(("region","fias","cadastre",*FIELDS)): raise ValueError("Unknown mapping field")
    source,output=Path(source),Path(output)
    output.parent.mkdir(parents=True,exist_ok=True)
    fd,tmp=tempfile.mkstemp(prefix=".housing-",suffix=".sqlite",dir=output.parent);os.close(fd)
    db=None
    try:
        db=sqlite3.connect(tmp)
        db.executescript("CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL); CREATE TABLE houses(id INTEGER PRIMARY KEY,fias TEXT,cadastre TEXT,attrs TEXT NOT NULL,UNIQUE(fias,cadastre,attrs));")
        count=skipped=0
        for headers,records in rows(source):
            if not set(mapping.values())<=set(headers): continue
            for record in records:
                v=lambda k:text(record.get(mapping.get(k)))
                if v("region").lower() not in REGIONS: continue
                fias=v("fias").lower();cad=v("cadastre")
                if not GUID.fullmatch(fias): fias=""
                if not CAD.fullmatch(cad): cad=""
                if not fias and not cad: skipped+=1;continue
                attrs={k:v(k)[:500] for k in FIELDS if k in mapping and v(k)}
                if not attrs.get("address"): skipped+=1;continue
                cur=db.execute("INSERT OR IGNORE INTO houses(fias,cadastre,attrs) VALUES(?,?,?)",(fias,cad,json.dumps(attrs,ensure_ascii=False,sort_keys=True)))
                count+=cur.rowcount
        if not count: raise ValueError("No matching regional rows with exact identifiers; check column mapping and region")
        db.executescript("CREATE INDEX houses_fias ON houses(fias); CREATE INDEX houses_cad ON houses(cadastre);")
        h=hashlib.sha256()
        with source.open("rb") as f:
            for chunk in iter(lambda:f.read(1024*1024),b""):h.update(chunk)
        meta={"schema":"1","region":"61","source":provider,"snapshot_date":snapshot_date,"license":license,"source_url":source_url,"sha256":h.hexdigest(),"count":str(count),"skipped":str(skipped)}
        meta["snapshot_date_kind"]=date_kind
        if reference_period:meta["reference_period"]=reference_period
        if upstream_sha256:meta["upstream_sha256"]=upstream_sha256
        db.executemany("INSERT INTO metadata VALUES(?,?)",meta.items());db.commit();db.close();db=None
        os.chmod(tmp,0o644);os.replace(tmp,output);return meta
    finally:
        if db:db.close()
        if os.path.exists(tmp):os.unlink(tmp)

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("file");p.add_argument("--mapping",required=True,help="JSON file mapping canonical keys to source header names")
    p.add_argument("--date",required=True);p.add_argument("--provider",choices=["GIS ЖКХ","GIS ЖКХ / Если быть точным"],default="GIS ЖКХ")
    p.add_argument("--license",required=True);p.add_argument("--source-url",required=True)
    p.add_argument("--output",default="data/housing61.sqlite")
    p.add_argument("--date-kind",choices=["snapshot","publication"],default="snapshot")
    p.add_argument("--reference-period",help="YYYY-MM when only the reference month is known")
    p.add_argument("--upstream-sha256",help="Digest of original publisher archive before regional extraction")
    a=p.parse_args();print(build(a.file,a.output,json.loads(Path(a.mapping).read_text(encoding="utf-8")),a.date,a.provider,a.license,a.source_url,date_kind=a.date_kind,reference_period=a.reference_period,upstream_sha256=a.upstream_sha256))
