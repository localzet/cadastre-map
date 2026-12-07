#!/usr/bin/env python3
"""Consistent SQLite registry backup and offline restoration. POSIX host; no tokens in backups."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile

UUID=re.compile(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}",re.I)
MAX_STATE=16*1024*1024
def digest(path):
    h=hashlib.sha256()
    with Path(path).open("rb") as f:
        for chunk in iter(lambda:f.read(1024*1024),b""):h.update(chunk)
    return h.hexdigest()
def connect_ro(path):
    return sqlite3.connect(Path(path).resolve(strict=True).as_uri()+"?mode=ro",uri=True,timeout=10)
def validate(path):
    with contextlib.closing(connect_ro(path)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        if db.execute("PRAGMA integrity_check").fetchall()!=[("ok",)]:raise ValueError("Invalid SQLite integrity")
        rows=db.execute("SELECT singleton,revision,state FROM registry").fetchall()
        if len(rows)!=1:raise ValueError("Expected one registry state")
        singleton,revision,raw=rows[0]
        if singleton!=1 or not isinstance(revision,int) or revision<0 or not isinstance(raw,str) or len(raw.encode())>MAX_STATE:raise ValueError("Invalid registry metadata")
        state=json.loads(raw)
        if state.get("schema")!=1 or not isinstance(state.get("records"),list):raise ValueError("Invalid state schema")
        ids=set();keys=set();accepted=set();events=0
        for record in state["records"]:
            ident=record.get("id","")
            if not isinstance(ident,str) or not UUID.fullmatch(ident) or ident in ids:raise ValueError("Invalid or duplicate UUID")
            ids.add(ident)
            refs=record.get("keys")
            history=record.get("history")
            if not isinstance(refs,list) or not refs or not isinstance(history,list) or not history:raise ValueError("Missing identity or history")
            for key in refs:
                if not isinstance(key,str) or key in keys:raise ValueError("Duplicate source identity")
                keys.add(key)
            number=record.get("accepted")
            if number is not None:
                if not isinstance(number,str) or not re.fullmatch(r"\d{2}:\d{2}:\d{6,7}:\d+",number) or number in accepted:raise ValueError("Invalid or duplicate accepted candidate")
                accepted.add(number)
            for event in history:
                if not isinstance(event,dict) or not isinstance(event.get("action"),str) or not isinstance(event.get("at"),str):raise ValueError("Invalid history")
                events+=1
        if events!=revision:raise ValueError("Revision/history count mismatch")
        return {"revision":revision,"records":len(ids),"history_events":events}
def no_sidecars(path):
    if any(Path(str(path)+suffix).exists() for suffix in ("-wal","-shm","-journal")):raise ValueError("Close writers and checkpoint SQLite before restoring")
def copy_db(source,output):
    with contextlib.closing(connect_ro(source)) as src,contextlib.closing(sqlite3.connect(output)) as dst:
        src.backup(dst,pages=256,sleep=.05)
        dst.commit()
def sync_dir(path):
    fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY)
    try:os.fsync(fd)
    finally:os.close(fd)
def snapshot(source,destination,restore=False,expected=None,stopped=False):
    source=Path(source).resolve(strict=True)
    destination=Path(destination).absolute()
    if source==destination.resolve():raise ValueError("Source and destination must differ")
    if destination.is_symlink():raise ValueError("Refusing symlink target")
    destination.parent.mkdir(parents=True,exist_ok=True)
    if restore:
        if not stopped:raise ValueError("Stop gateway and explicitly pass --gateway-stopped")
        if destination.exists():raise ValueError("Restore requires a new path; preserve the old registry separately")
        if not expected or not re.fullmatch(r"[a-fA-F0-9]{64}",expected):raise ValueError("Restore requires trusted backup SHA-256")
        no_sidecars(source);no_sidecars(destination)
        if digest(source)!=expected.lower():raise ValueError("Backup checksum mismatch")
    elif destination.exists():raise ValueError("Backup already exists; choose a new filename")
    fd,name=tempfile.mkstemp(prefix=".registry-",suffix=".sqlite",dir=destination.parent);os.close(fd)
    tmp=Path(name)
    try:
        copy_db(source,tmp)
        info=validate(tmp)
        if restore and digest(source)!=expected.lower():raise ValueError("Backup changed during restore")
        os.chmod(tmp,0o600)
        with tmp.open("rb") as f:os.fsync(f.fileno())
        sha=digest(tmp)
        # Exclusive destination creation; never overwrite a registry or prior backup.
        os.link(tmp,destination)
        sync_dir(destination.parent)
        return {**info,"sha256":sha,"path":str(destination),"status":"restored" if restore else "backed_up"}
    finally:tmp.unlink(missing_ok=True)
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("operation",choices=["backup","restore","verify"])
    p.add_argument("source",type=Path)
    p.add_argument("destination",type=Path,nargs="?")
    p.add_argument("--sha256")
    p.add_argument("--gateway-stopped",action="store_true")
    a=p.parse_args()
    if a.operation=="verify":
        no_sidecars(a.source)
        sha=digest(a.source)
        if a.sha256 and sha!=a.sha256.lower():raise ValueError("Checksum mismatch")
        result={**validate(a.source),"sha256":sha,"checksum_verified":bool(a.sha256),"status":"verified"}
    else:
        if not a.destination:p.error("destination required")
        result=snapshot(a.source,a.destination,a.operation=="restore",a.sha256,a.gateway_stopped)
    print(json.dumps(result,ensure_ascii=False,indent=2))
if __name__=="__main__":main()
