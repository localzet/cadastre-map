#!/usr/bin/env python3
"""Build a read-only spatial index of original Overture building polygons.
The region is a bounding rectangle, not a legal administrative boundary.
"""
import argparse
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import tempfile

RELEASE = "2026-11-18.0"
REGION = (38.0,45.9,44.4,50.4)
PILOT = (39.69,47.215,39.725,47.24)

def bounds(value):
    b = tuple(float(x) for x in value.split(",")) if isinstance(value,str) else tuple(value)
    if len(b)!=4 or not all(math.isfinite(x) for x in b):
        raise ValueError("Invalid bbox")
    w,s,e,n=b
    if not REGION[0]<=w<e<=REGION[2] or not REGION[1]<=s<n<=REGION[3]:
        raise ValueError("BBox outside Rostov demo rectangle")
    return b

def build(rows, output, extent, release):
    extent = bounds(extent)
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}\.\d+",release):
        raise ValueError("Invalid release")
    output=Path(output)
    output.parent.mkdir(parents=True,exist_ok=True)
    fd,tmp=tempfile.mkstemp(prefix=".overture-",suffix=".sqlite",dir=output.parent)
    os.close(fd)
    db=None
    try:
        db=sqlite3.connect(tmp)
        db.executescript("""
        CREATE TABLE metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
        CREATE TABLE buildings(rowid INTEGER PRIMARY KEY,gers_id TEXT NOT NULL UNIQUE,feature TEXT NOT NULL);
        CREATE VIRTUAL TABLE spatial USING rtree(rowid,w,e,s,n);
        """)
        count=0
        for ident,geometry,attrs,w,s,e,n in rows:
            g=json.loads(geometry)
            if g.get("type") not in ("Polygon","MultiPolygon") or not ident or not all(math.isfinite(x) for x in (w,s,e,n)) or not (-180<=w<e<=180 and -90<=s<n<=90):
                raise ValueError("Invalid building from GeoParquet")
            p=json.loads(attrs) if attrs else {}
            feature={"type":"Feature","id":ident,"geometry":g,"properties":p}
            cur=db.execute("INSERT INTO buildings(gers_id,feature) VALUES(?,?)",(ident,json.dumps(feature,ensure_ascii=False,separators=(",",":"))))
            db.execute("INSERT INTO spatial VALUES(?,?,?,?,?)",(cur.lastrowid,w,e,s,n))
            count+=1
        if not count:
            raise ValueError("No buildings returned; retaining previous index")
        meta={"schema":"1","source":"Overture Maps GeoParquet","release":release,"bounds":json.dumps(extent),"count":str(count)}
        db.executemany("INSERT INTO metadata VALUES(?,?)",meta.items())
        db.commit()
        db.close()
        db=None
        os.chmod(tmp,0o644)
        os.replace(tmp,output)
        return meta
    finally:
        if db: db.close()
        if os.path.exists(tmp): os.unlink(tmp)

def download(extent,release,output):
    import duckdb
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}\.\d+",release): raise ValueError("Invalid release")
    w,s,e,n=bounds(extent)
    path=f"s3://overturemaps-us-west-2/release/{release}/theme=buildings/type=building/*.parquet"
    with duckdb.connect() as con:
        con.execute("INSTALL spatial; LOAD spatial; INSTALL httpfs; LOAD httpfs; SET s3_region='us-west-2'; SET threads=4; SET memory_limit='2GB'")
        cursor=con.execute("""
        SELECT id, ST_AsGeoJSON(geometry),
          to_json(struct_pack(subtype:=subtype, class:=class, height:=height,
              name:=names.primary, sources:=sources, version:=version)),
          bbox.xmin,bbox.ymin,bbox.xmax,bbox.ymax
        FROM read_parquet(?, hive_partitioning=true)
        WHERE bbox.xmin<=? AND bbox.xmax>=? AND bbox.ymin<=? AND bbox.ymax>=?
        """,[path,e,w,n,s])
        def rows():
            while True:
                batch=cursor.fetchmany(2048)
                if not batch: return
                yield from batch
        return build(rows(),output,extent,release)

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--scope",choices=["pilot","region"],default="pilot")
    p.add_argument("--bbox",help="custom west,south,east,north inside demo rectangle")
    p.add_argument("--release",default=RELEASE)
    p.add_argument("--output",default="data/overture61.sqlite")
    a=p.parse_args()
    extent=bounds(a.bbox) if a.bbox else REGION if a.scope=="region" else PILOT
    print(download(extent,a.release,a.output),flush=True)
