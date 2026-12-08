"""Import the verified CC BY 4.0 regional subset, and count exact identifier coverage."""
import collections, csv, hashlib, json, pathlib, re, sqlite3, sys
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[2]/"scripts"))
from import_housing import build, GUID, CAD, REGIONS
from install_index import install, digest
source=pathlib.Path("staging/housing61-source.csv")
metadata=json.loads(pathlib.Path("staging/housing61-source.json").read_text())
mapping=json.loads(pathlib.Path("scripts/mappings/housing-tochno-20260917.json").read_text())
expected="3675f93ea7d2b5688ee9e1c4c6c1b2f45a07ebd5cdb312fd6f63b6aded578e0a"
upstream="82c959214ea9d8418dbff9861e63496f501a267c98ac558cdfd0bc29fe7823d0"
assert digest(source)==expected==metadata["regional_csv_sha256"]
assert metadata["sha256"]==upstream and metadata["license"]=="CC BY 4.0"
stats=collections.Counter()
fias_counts=collections.Counter();cad_counts=collections.Counter()
samples={"fias":None,"cadastre":None}
with source.open(encoding="utf-8",newline="") as stream:
    reader=csv.DictReader(stream,delimiter=";")
    assert set(mapping.values())<=set(reader.fieldnames)
    for row in reader:
        assert row["region_name"].strip().lower() in REGIONS
        stats["source_rows"]+=1
        fias=row["fias_id"].strip().lower();cad=row["cadastral_number"].strip()
        good_fias=bool(GUID.fullmatch(fias));good_cad=bool(CAD.fullmatch(cad))
        stats["valid_fias"]+=good_fias;stats["valid_cadastral_number"]+=good_cad
        stats["both"]+=good_fias and good_cad;stats["neither"]+=not(good_fias or good_cad)
        if good_fias:fias_counts[fias]+=1
        if good_cad:cad_counts[cad]+=1
assert stats["source_rows"]==21725
stats["duplicate_fias_keys"]=sum(v>1 for v in fias_counts.values())
stats["duplicate_cadastral_keys"]=sum(v>1 for v in cad_counts.values())
# Select samples directly from independently acquired publisher CSV, never from derived SQLite.
with source.open(encoding="utf-8",newline="") as stream:
    for row in csv.DictReader(stream,delimiter=";"):
        if not row["full_address"].strip():continue
        for kind,counts,key in [("fias",fias_counts,row["fias_id"].strip().lower()),("cadastre",cad_counts,row["cadastral_number"].strip())]:
            if samples[kind] is None and counts[key]==1:samples[kind]={"id":key,"address":row["full_address"].strip()[:500]}
        if all(samples.values()):break
assert all(samples.values()),"No unique identifiers of both kinds for actual lookup smoke"
dbmeta=build(source,"staging/housing61.sqlite",mapping,"2026-09-17","GIS ЖКХ / Если быть точным","CC BY 4.0","https://tochno.st/datasets/gisgkh",date_kind="publication",reference_period="2026-08",upstream_sha256=upstream)
info=install("housing","staging/housing61.sqlite","data",digest("staging/housing61.sqlite"))
stats["indexed_rows"]=int(dbmeta["count"])
stats["skipped_rows"]=int(dbmeta["skipped"])
with sqlite3.connect("file:data/housing61.sqlite?mode=ro",uri=True) as db:
    assert db.execute("PRAGMA integrity_check").fetchall()==[("ok",)]
    for kind in ("fias","cadastre"):
        rows=db.execute("SELECT attrs FROM houses WHERE "+kind+"=?",(samples[kind]["id"],)).fetchall()
        assert len(rows)==1 and json.loads(rows[0][0])["address"]==samples[kind]["address"]
# Samples stay in runner only; report never publishes individual addresses or identifiers.
pathlib.Path("staging/housing-lookup-samples.json").write_text(json.dumps(samples,ensure_ascii=False))
report={"status":"installed","stats":dict(stats),"index":info,"source":dbmeta,"note":"Exact identifiers as published by the licensed processor, not independent legal confirmation. Publication date 17.09.2026; data reference month 2026-08."}
pathlib.Path("housing-real-report.json").write_text(json.dumps(report,ensure_ascii=False,indent=2))
print(json.dumps(report,ensure_ascii=False),flush=True)
