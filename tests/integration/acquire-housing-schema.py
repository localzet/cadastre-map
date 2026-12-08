"""Inspect real regional data by values, not assumed filename. Never log row values."""
import contextlib, csv, hashlib, io, json, pathlib, re, sys, zipfile
import openpyxl
p=pathlib.Path("staging/housing-download")
report=pathlib.Path("housing-acquisition.json")
meta=json.loads(report.read_text())
REGIONS={"ростовская область","ростовская обл","ростовская обл.","ростовская"}
def norm(v):return " ".join(str(v or "").casefold().replace("ё","е").split())
def digest(path):
    h=hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda:f.read(1024*1024),b""):h.update(chunk)
    return h.hexdigest()
def region_column(header, rows):
    matches=[]
    for i,name in enumerate(header):
        n=norm(name)
        if not ("region" in n or "регион" in n or "субъект" in n or n in {"область","regionname"}):continue
        if any(i<len(row) and norm(row[i]) in REGIONS for row in rows):matches.append(i)
    return matches[0] if len(matches)==1 else None
def scan_book(raw,name):
    with contextlib.closing(openpyxl.load_workbook(raw,read_only=True,data_only=True)) as book:
        for sheet in book:
            it=sheet.values
            header=[str(v or "").strip() for v in next(it,())]
            if not header or len(header)>250:continue
            sample=[]
            for _ in range(12):
                row=next(it,None)
                if row is None:break
                sample.append(row)
            col=region_column(header,sample)
            yield {"file":name,"sheet":str(sheet.title)[:150],"columns":header,"region_column":header[col] if col is not None else None,"_col":col}
def scan_csv(raw,name):
    with io.TextIOWrapper(raw,encoding="utf-8-sig",newline="") as s:
        it=csv.reader(s,delimiter=";")
        header=next(it,[])
        sample=[row for _,row in zip(range(12),it)]
        if len(header)>250:raise ValueError("Unexpected width")
        col=region_column(header,sample)
        return [{"file":name,"sheet":None,"columns":header,"region_column":header[col] if col is not None else None,"_col":col}]
def member_name(item):
    name=item.filename
    if not item.flag_bits & 0x800:
        try: return name.encode('cp437').decode('utf-8')
        except (UnicodeEncodeError,UnicodeDecodeError): pass
    return name
def real_table(item):
    parts=pathlib.PurePosixPath(item.filename).parts
    return not item.is_dir() and '__MACOSX' not in parts and not pathlib.PurePosixPath(item.filename).name.startswith('._') and item.filename.lower().endswith(('.xlsx','.csv'))
def inspect_member(z,item):
    if item.file_size>256*1024**2:raise ValueError("Uncompressed member exceeds 256 MiB budget")
    with z.open(item) as raw:
        if item.filename.lower().endswith(".csv"):return scan_csv(raw,item.filename)
        return list(scan_book(io.BytesIO(raw.read()),item.filename))
def save_regional_csv(z,match):
    out=pathlib.Path("staging/housing61-source.csv")
    header=match["columns"];col=match["_col"]
    count=0
    def write_rows(it):
        nonlocal count
        with out.open("w",encoding="utf-8",newline="") as stream:
            writer=csv.writer(stream,delimiter=";")
            writer.writerow(header)
            for row in it:
                if col<len(row) and norm(row[col]) in REGIONS:
                    writer.writerow(row);count+=1
    with z.open(match["file"]) as raw:
        if match["sheet"] is None:
            with io.TextIOWrapper(raw,encoding="utf-8-sig",newline="") as f:
                it=csv.reader(f,delimiter=";");assert next(it)==header;write_rows(it)
        else:
            with contextlib.closing(openpyxl.load_workbook(io.BytesIO(raw.read()),read_only=True,data_only=True)) as book:
                it=book[match["sheet"]].values
                assert [str(v or "").strip() for v in next(it)]==header
                write_rows(it)
    if not count:raise ValueError("No matching regional rows")
    meta["regional_rows"]=count
    meta["regional_csv_sha256"]=digest(out)
    # Redistribution of regional subset is permitted for the CC BY 4.0 publisher dataset only.
    meta["license"]="CC BY 4.0"
    meta["attribution"]="Износ и аварийность многоквартирных домов / Минстрой, ГИС ЖКХ; обработка «Если быть точным»; https://tochno.st/datasets/gisgkh ; опубликовано 17.09.2026, сведения на август 2026. Преобразование: региональный фильтр и CSV."
    pathlib.Path("staging/housing61-source.json").write_text(json.dumps(meta,ensure_ascii=False,indent=2))
try:
    meta["sha256"]=digest(p)
    headers=[]
    if zipfile.is_zipfile(p):
        with zipfile.ZipFile(p) as z:
            names=z.namelist()
            if "xl/workbook.xml" in names:
                headers=list(scan_book(p,p.name))
            else:
                files=[x for x in z.infolist() if real_table(x)]
                meta["archive_member_count"]=len(files)
                meta["member_names"]=[member_name(x) for x in files][:100]
                if len(files)>200:raise ValueError("Too many archive members for bounded inspection")
                scanned=0
                # Prioritize human-readable regional filename hints, then inspect table contents.
                named=[x for x in files if re.search(r"ростовская область|rostov|ru[-_]ros",member_name(x),re.I)]
                if named:files=named
                candidates=[]
                for item in files:
                    if scanned+item.file_size>1024*1024**2:break
                    scanned+=item.file_size
                    for entry in inspect_member(z,item):
                        entry["decoded_file"]=member_name(item)
                        if len(headers)<2:headers.append(entry)
                        if entry["_col"] is not None:candidates.append(entry)
                meta["scanned_uncompressed_bytes"]=scanned
                meta["regional_candidates"]=[{k:v for k,v in x.items() if k!="_col"} for x in candidates]
                if len(candidates)==1 and meta["source"]=="https://tochno.st/datasets/gisgkh":
                    meta["status"]="regional_extracted"
                    save_regional_csv(z,candidates[0])
                    headers=candidates
                elif candidates:
                    headers=candidates
                else:
                    meta["status"]="region_not_identified"
    else:
        with p.open("rb") as raw:headers=scan_csv(raw,p.name)
    if not headers:raise ValueError("No readable table headers")
    meta["headers"]=[{k:v for k,v in x.items() if k!="_col"} for x in headers]
    if meta["status"]=="downloaded":meta["status"]="schema_checked"
    meta["note"]="Real downloaded bytes. Exact identifier semantics and source freshness still require verification."
except Exception as e:
    meta.update(status="schema_error",message=str(e));raise
finally:
    print(json.dumps(meta,ensure_ascii=False),flush=True)
    report.write_text(json.dumps(meta,ensure_ascii=False,indent=2))
    p.unlink(missing_ok=True)
