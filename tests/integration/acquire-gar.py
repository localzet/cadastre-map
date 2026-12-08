"""Try the official file portal independently of the old catalog download host."""
import sys, json, urllib.request, urllib.error
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/"scripts"))
from gar_remote import opener, archive_date, RemoteZip, CATALOG_URL, catalog_latest
from import_gar import build
from install_index import install
report={"source":"FNS official file portal","status":"blocked","attempts":[]}
def save():
    Path("gar-acquisition.json").write_text(json.dumps(report,ensure_ascii=False,indent=2))
    print(json.dumps(report,ensure_ascii=False),flush=True)
get=opener()
try:
    # The current official developer portal is hosted at fias-file.nalog.ru.
    try:
        with get(urllib.request.Request("https://fias-file.nalog.ru/WebServices/Public/GetLastDownloadFileInfo",headers={"Accept":"application/json"}),timeout=20) as res:
            url=json.loads(res.read(1024*1024))["GarXMLFullURL"]
        day=archive_date(url)
    except (OSError,ValueError,KeyError) as e:
        report["attempts"].append({"stage":"file portal metadata","error":str(e)})
        with get(urllib.request.Request(CATALOG_URL,headers={"Accept":"text/html"}),timeout=30) as res:
            _,day=catalog_latest(res.read(2*1024*1024))
        # Standard full-GAR archive URL pattern, using the published date; test availability, not a claimed published link.
        url="https://fias-file.nalog.ru/downloads/"+day.replace("-",".")+"/gar_xml.zip"
        archive_date(url)
    report.update(url=url,snapshot_date=day)
    save()
    with RemoteZip(url) as remote:
        meta=build(remote,"staging/gar61.sqlite",day)
        report["bytes_downloaded"]=remote.downloaded
    report["index"]=install("gar","staging/gar61.sqlite","data")
    report.update(status="installed",note="Official XML parsed; independent reference ID and target deployment still need verification.")
except Exception as e:
    report["attempts"].append({"stage":"archive acquisition/import","error":str(e),"type":type(e).__name__})
    sys.exit(1)
finally: save()
