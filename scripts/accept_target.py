#!/usr/bin/env python3
"""Run the final live acceptance against an installed gateway using a common exact ID."""
import argparse
import contextlib
import pathlib
import sqlite3
import subprocess
import sys
ROOT=pathlib.Path(__file__).resolve().parents[1]
def select_reference(directory):
    directory=pathlib.Path(directory)
    gar=(directory/"gar61.sqlite").resolve(strict=True)
    housing=(directory/"housing61.sqlite").resolve(strict=True)
    with contextlib.closing(sqlite3.connect(gar.as_uri()+"?mode=ro",uri=True)) as db:
        db.execute("ATTACH DATABASE ? AS housing",(housing.as_uri()+"?mode=ro",))
        result=db.execute("""
            SELECT h.fias,h.cadastre FROM housing.houses h
            JOIN main.houses g ON g.guid=h.fias
            WHERE h.fias<>'' AND h.cadastre<>''
              AND EXISTS(SELECT 1 FROM main.cadastre c WHERE c.object_id=g.object_id AND c.cad_num=h.cadastre)
              AND (SELECT count(*) FROM main.cadastre c WHERE c.cad_num=h.cadastre)=1
              AND (SELECT count(*) FROM housing.houses k WHERE k.cadastre=h.cadastre)=1
              AND (SELECT count(*) FROM housing.houses k WHERE k.fias=h.fias)=1
            LIMIT 1
        """).fetchone()
        if not result:raise ValueError("No unambiguous exact common pair in installed GAR/housing sources")
        return result
def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--gateway",required=True,help="Authorized HTTPS or local loopback gateway")
    p.add_argument("--data-dir",default=str(ROOT/"data"))
    p.add_argument("--report",default="acceptance.json")
    args=p.parse_args()
    try:
        fias,cadastre=select_reference(args.data_dir)
        print("Independent common identifier pair selected; identifiers not printed.",flush=True)
        return subprocess.run(["node",str(ROOT/"tests/integration/source-acceptance.mjs"),"--gateway",args.gateway,"--gar-id",fias,"--housing-id",cadastre,"--all","--report",args.report],check=False).returncode
    except (OSError,sqlite3.Error,ValueError) as e:
        print("Acceptance blocked: "+str(e),file=sys.stderr)
        return 1
if __name__=="__main__":sys.exit(main())
