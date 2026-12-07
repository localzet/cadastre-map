#!/usr/bin/env python3
"""Verify and atomically install one stand index. Linux/POSIX, Python standard library."""
import argparse
import contextlib
import datetime
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import sqlite3
import tempfile

FILES = {"gar":"gar61.sqlite", "housing":"housing61.sqlite", "overture":"overture61.sqlite"}
SCHEMA = {
    "gar":{"houses":{"object_id","guid","address","city","street","house","city_key","street_key","street_label_key","house_key"}, "cadastre":{"object_id","cad_num"}},
    "housing":{"houses":{"id","fias","cadastre","attrs"}},
    "overture":{"buildings":{"rowid","gers_id","feature"},"spatial":{"rowid","w","e","s","n"}}
}
def digest(path):
    h=hashlib.sha256()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda:stream.read(1024*1024),b""): h.update(chunk)
    return h.hexdigest()
def valid_date(value):
    return datetime.date.fromisoformat(value).isoformat()==value and value<=datetime.date.today().isoformat()
def validate(path,kind):
    with contextlib.closing(sqlite3.connect(Path(path).resolve().as_uri()+"?mode=ro&immutable=1",uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        if db.execute("PRAGMA integrity_check").fetchall()!=[("ok",)]: raise ValueError("SQLite integrity check failed")
        meta=dict(db.execute("SELECT key,value FROM metadata"))
        if meta.get("schema")!="1" or not meta.get("source"): raise ValueError("Unsupported metadata")
        tables={r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        for name,columns in SCHEMA[kind].items():
            if name not in tables or not columns<={r[1] for r in db.execute('PRAGMA table_info('+name+')')}:
                raise ValueError("Missing or incompatible table: "+name)
        if kind=="overture":
            if not re.fullmatch(r"\d{4}-\d{2}-\d{2}\.\d+",meta.get("release","")): raise ValueError("Invalid Overture release")
            if not valid_date(meta["release"].split(".")[0]): raise ValueError("Invalid release date")
            w,s,e,n=json.loads(meta["bounds"])
            if not all(math.isfinite(x) for x in (w,s,e,n)) or not (38<=w<e<=44.4 and 45.9<=s<n<=50.4): raise ValueError("Invalid Overture extent")
            count=db.execute("SELECT count(*) FROM buildings").fetchone()[0]
            if count!=db.execute("SELECT count(*) FROM spatial").fetchone()[0] or db.execute("SELECT 1 FROM spatial s LEFT JOIN buildings b ON b.rowid=s.rowid WHERE b.rowid IS NULL LIMIT 1").fetchone(): raise ValueError("RTree mismatch")
            if db.execute("SELECT rtreecheck('spatial')").fetchone()[0]!="ok": raise ValueError("RTree integrity check failed")
        else:
            if meta.get("region")!="61" or not valid_date(meta["snapshot_date"]): raise ValueError("Invalid regional snapshot")
            count=db.execute("SELECT count(*) FROM houses").fetchone()[0]
            if kind=="gar" and db.execute("SELECT 1 FROM cadastre c LEFT JOIN houses h ON c.object_id=h.object_id WHERE h.object_id IS NULL LIMIT 1").fetchone(): raise ValueError("Orphan GAR link")
            if kind=="housing" and (not meta.get("license") or not meta.get("source_url","").startswith("https://") or not re.fullmatch(r"[a-f0-9]{64}",meta.get("sha256",""))): raise ValueError("Missing housing provenance")
        if count<=0 or int(meta["houses" if kind=="gar" else "count"])!=count: raise ValueError("Invalid record count")
        return {"kind":kind,"count":count,"source":meta["source"],"snapshot_date":meta.get("snapshot_date"),"release":meta.get("release"),"bounds":json.loads(meta["bounds"]) if kind=="overture" else None}
def sync_dir(path):
    fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY)
    try: os.fsync(fd)
    finally: os.close(fd)
def assert_standalone(path):
    if any(Path(str(path)+suffix).exists() for suffix in ("-wal","-shm","-journal")):
        raise ValueError("SQLite has sidecar files; close writer and checkpoint before installation")
def freshness(info):
    if info["kind"]=="overture":
        day,revision=info["release"].split(".")
        return (day,int(revision))
    return (info["snapshot_date"],0)
def install(kind,source,data_dir,expected=None,allow_older=False,allow_smaller_extent=False):
    source=Path(source).resolve(strict=True)
    if not source.is_file(): raise ValueError("Expected standalone SQLite file")
    assert_standalone(source)
    if expected is not None and not re.fullmatch(r"[a-fA-F0-9]{64}",expected): raise ValueError("Invalid expected SHA-256")
    data_dir=Path(data_dir).resolve()
    data_dir.mkdir(parents=True,exist_ok=True)
    dest=data_dir/FILES[kind]
    previous=data_dir/(FILES[kind]+".previous")
    if source==dest: raise ValueError("Use a separate staged file, not active index")
    with (data_dir/".install.lock").open("a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX)
        if dest.is_symlink() or previous.is_symlink(): raise ValueError("Refusing symlink target")
        assert_standalone(dest)
        fd,tmp_name=tempfile.mkstemp(prefix=".install-",dir=data_dir)
        tmp=Path(tmp_name)
        try:
            with os.fdopen(fd,"wb") as target,source.open("rb") as original:
                shutil.copyfileobj(original,target,1024*1024)
                target.flush()
                os.fsync(target.fileno())
            assert_standalone(source)
            sha=digest(tmp)
            if expected and sha!=expected.lower(): raise ValueError("SHA-256 mismatch")
            info=validate(tmp,kind)
            info.update(sha256=sha,checksum_verified=expected is not None)
            if dest.exists():
                old=validate(dest,kind)
                if freshness(info)<freshness(old) and not allow_older: raise ValueError("Refusing older snapshot; use --allow-older explicitly")
                if kind=="overture" and not allow_smaller_extent:
                    a,b=info["bounds"],old["bounds"]
                    if not (a[0]<=b[0] and a[1]<=b[1] and a[2]>=b[2] and a[3]>=b[3]): raise ValueError("Refusing smaller coverage; use --allow-smaller-extent explicitly")
                if digest(dest)==sha:
                    return {**info,"status":"unchanged"}
                # Preserve the active index by a hard link. Atomic replace leaves in-flight readers on their original inode.
                backup=data_dir/(".backup-"+tmp.name)
                try:
                    os.link(dest,backup)
                    os.replace(backup,previous)
                    sync_dir(data_dir)
                finally: backup.unlink(missing_ok=True)
            os.chmod(tmp,0o644)
            os.replace(tmp,dest)
            sync_dir(data_dir)
            return {**info,"status":"installed","path":str(dest),"previous_available":previous.exists()}
        finally: tmp.unlink(missing_ok=True)
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("kind",choices=FILES)
    p.add_argument("source",type=Path)
    p.add_argument("--data-dir",default="data")
    p.add_argument("--sha256",help="Expected digest of the SQLite file from a trusted source")
    p.add_argument("--allow-older",action="store_true")
    p.add_argument("--allow-smaller-extent",action="store_true")
    p.add_argument("--verify-only",action="store_true")
    a=p.parse_args()
    if a.verify_only:
        assert_standalone(a.source)
        sha=digest(a.source)
        if a.sha256 and sha!=a.sha256.lower(): raise ValueError("SHA-256 mismatch")
        result={**validate(a.source,a.kind),"sha256":sha,"checksum_verified":bool(a.sha256),"status":"verified"}
    else: result=install(a.kind,a.source,a.data_dir,a.sha256,a.allow_older,a.allow_smaller_extent)
    print(json.dumps(result,ensure_ascii=False,indent=2))
if __name__=="__main__": main()
