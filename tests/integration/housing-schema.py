"""Inspect only CSV headers; never print any address, identifier or row value."""
import csv, io, json, pathlib, sys, zipfile
path=pathlib.Path(sys.argv[1])
report=pathlib.Path("housing-schema.json")
meta=json.loads(report.read_text())
def header(raw):
    with io.TextIOWrapper(raw,encoding="utf-8-sig",newline="") as stream:
        return next(csv.reader(stream,delimiter=";"))
try:
    if zipfile.is_zipfile(path):
        with zipfile.ZipFile(path) as z:
            csvs=[x for x in z.infolist() if x.filename.lower().endswith(".csv")]
            if len(csvs)!=1: raise ValueError("Expected exactly one CSV in archive")
            with z.open(csvs[0]) as raw: columns=header(raw)
    else:
        with path.open("rb") as raw: columns=header(raw)
    if not 3<=len(columns)<=200 or any(len(c)>200 or "\n" in c for c in columns): raise ValueError("Unexpected CSV header")
    normalized=[c.casefold().strip() for c in columns]
    exact_aliases={"fias","fias_id","fias_guid","house_fias_id","house_fias_guid","кадастровый номер","кадастровый номер здания","cadastre","cadastral_number","cad_num","uuid фиас","код фиас"}
    ids=[c for c,n in zip(columns,normalized) if n in exact_aliases]
    meta.update(status="schema_checked",columns=columns,possibleExactIdentifierColumns=ids,
                note="Header candidates only. Semantics, region and record values require verification before import.")
    print(json.dumps(meta,ensure_ascii=False))
except Exception as e:
    meta.update(status="schema_error",message=str(e))
    raise
finally:
    report.write_text(json.dumps(meta,ensure_ascii=False,indent=2))
    path.unlink(missing_ok=True)
