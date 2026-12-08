"""Report file type, digest, member names (region 61 only), and actual column headers; never print row data."""
import csv, hashlib, io, json, pathlib, re, sys, zipfile
import openpyxl
p=pathlib.Path("staging/housing-download")
report=pathlib.Path("housing-acquisition.json")
meta=json.loads(report.read_text())
def csv_headers(raw):
    with io.TextIOWrapper(raw,encoding="utf-8-sig",newline="") as stream:
        return next(csv.reader(stream,delimiter=";"))
def xlsx_headers(raw):
    with __import__("contextlib").closing(openpyxl.load_workbook(raw,read_only=True,data_only=True)) as book:
        return [{"sheet":str(s.title)[:100],"columns":[str(x)[:200] if x is not None else "" for x in next(s.values,())]} for s in book][:20]
def hashes(path):
    h=hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda:f.read(1024*1024),b""):h.update(chunk)
    return h.hexdigest()
try:
    meta["sha256"]=hashes(p)
    headers=[]
    if zipfile.is_zipfile(p):
        with zipfile.ZipFile(p) as z:
            names=z.namelist()
            if "xl/workbook.xml" in names:
                headers=xlsx_headers(p)
            else:
                files=[x for x in z.infolist() if x.filename.lower().endswith((".xlsx",".csv"))]
                regional=[x for x in files if re.search(r"(^|[^0-9])61([^0-9]|$)|ростов",x.filename,re.I)]
                selected=regional if regional else files if len(files)==1 else []
                meta["archive_member_count"]=len(files)
                meta["regional_members"]=[x.filename for x in regional][:20]
                for item in selected[:5]:
                    if item.file_size>256*1024**2: continue
                    with z.open(item) as raw:
                        if item.filename.lower().endswith(".csv"): headers.append({"file":item.filename,"columns":csv_headers(raw)})
                        else:headers.extend(xlsx_headers(io.BytesIO(raw.read())))
    else:
        with p.open("rb") as raw:headers=[{"columns":csv_headers(raw)}]
    if not headers:raise ValueError("No unambiguous bounded regional table found")
    for item in headers:
        if len(item["columns"])>250:raise ValueError("Unexpected table width")
    meta.update(status="schema_checked",headers=headers,note="Actual downloaded bytes; header semantics and terms require review before using as exact identifier index.")
except Exception as e:
    meta.update(status="schema_error",message=str(e));raise
finally:
    print(json.dumps(meta,ensure_ascii=False),flush=True)
    report.write_text(json.dumps(meta,ensure_ascii=False,indent=2))
    p.unlink(missing_ok=True)
