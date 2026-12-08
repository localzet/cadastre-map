"""Independent exact-reference comparison between the official GAR and published housing data."""
import csv, json, pathlib, sqlite3, sys
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parents[2]/"scripts"))
from install_index import install
hashes={"gar":"ede2015f0e121ab4bff8d7cba691f5902657a2b2ff523142efdd5aba81121b44","housing":"94c82e166b6cac2cb7f5abf1033c60ecc6b1dfdaa51f0aa4be788bd9f54c2bb3","overture":"31c74c1fc074088183e3d4acf69756913513ea4af4fc239e0d7f184619e6d417"}
for kind,sha in hashes.items():
    info=install(kind,"staging/"+kind+"61.sqlite","data",sha)
    print(json.dumps(info,ensure_ascii=False),flush=True)
db=sqlite3.connect("file:data/gar61.sqlite?mode=ro",uri=True)
db.execute("ATTACH DATABASE 'file:data/housing61.sqlite?mode=ro' AS housing")
counts={}
for key,sql in {
    "gar_houses":"SELECT count(*) FROM main.houses",
    "gar_cadastral_links":"SELECT count(*) FROM main.cadastre",
    "housing_rows":"SELECT count(*) FROM housing.houses",
    "housing_fias_found_in_gar":"SELECT count(*) FROM housing.houses h WHERE h.fias<>'' AND EXISTS(SELECT 1 FROM main.houses g WHERE g.guid=h.fias)",
    "housing_cadastral_found_in_gar":"SELECT count(*) FROM housing.houses h WHERE h.cadastre<>'' AND EXISTS(SELECT 1 FROM main.cadastre c WHERE c.cad_num=h.cadastre)",
    "both_identifiers_same_gar_house":"SELECT count(*) FROM housing.houses h JOIN main.houses g ON g.guid=h.fias WHERE h.cadastre<>'' AND EXISTS(SELECT 1 FROM main.cadastre c WHERE c.object_id=g.object_id AND c.cad_num=h.cadastre)",
    "both_identifiers_different_gar_house":"SELECT count(*) FROM housing.houses h JOIN main.houses g ON g.guid=h.fias WHERE h.cadastre<>'' AND EXISTS(SELECT 1 FROM main.cadastre c WHERE c.cad_num=h.cadastre) AND NOT EXISTS(SELECT 1 FROM main.cadastre c WHERE c.object_id=g.object_id AND c.cad_num=h.cadastre)"
}.items():counts[key]=db.execute(sql).fetchone()[0]
assert counts["gar_houses"]==1127708 and counts["housing_rows"]==21725
assert counts["housing_fias_found_in_gar"]>0
sample=db.execute("SELECT h.fias,h.cadastre,g.address,g.city FROM housing.houses h JOIN main.houses g ON g.guid=h.fias WHERE h.fias<>'' AND h.cadastre<>'' AND EXISTS(SELECT 1 FROM main.cadastre c WHERE c.object_id=g.object_id AND c.cad_num=h.cadastre) AND (SELECT count(*) FROM main.cadastre c WHERE c.cad_num=h.cadastre)=1 AND (SELECT count(*) FROM housing.houses k WHERE k.cadastre=h.cadastre)=1 LIMIT 1").fetchone()
assert sample,"No unique independent FIAS/cadastral pair in both real sources"
pathlib.Path("staging/cross-source-sample.json").write_text(json.dumps({"fias":sample[0],"cadastre":sample[1],"garAddress":sample[2]},ensure_ascii=False))
db.close()
report={"status":"cross_source_checked","counts":counts,"note":"Exact identifier intersection, not geometry or legal registration. Differences retained, never silently reconciled. Dates: GAR 2026-12-08, housing reference 2026-08."}
pathlib.Path("cross-source-report.json").write_text(json.dumps(report,ensure_ascii=False,indent=2))
print(json.dumps(report,ensure_ascii=False),flush=True)
