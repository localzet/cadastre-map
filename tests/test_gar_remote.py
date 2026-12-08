import io
import sys
import unittest
import zipfile
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from gar_remote import RemoteZip, archive_date, catalog_latest, latest, METADATA_URL, CATALOG_URL
import urllib.error

URL = "https://fias-file.nalog.ru/downloads/2026.12.04/gar_xml.zip"

class Response(io.BytesIO):
    def __init__(self, payload, headers, status=206):
        super().__init__(payload)
        self.headers = headers
        self.status = status

class RemoteTest(unittest.TestCase):
    def test_selective_zip_and_limits(self):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf,"w") as z:
            z.writestr("61/AS_HOUSES_20261204_x.XML","<ROOT/>")
            z.writestr("other",b"x"*8192)
        data = buf.getvalue()
        requests=[]
        def fetch(req, timeout):
            first,last=map(int,req.get_header("Range")[6:].split("-"))
            requests.append((first,last))
            return Response(data[first:last+1],{"Content-Range":f"bytes {first}-{last}/{len(data)}","ETag":'"version1"'})
        with RemoteZip(URL,open_url=fetch,block=128,interval=0) as remote:
            with zipfile.ZipFile(remote) as archive:
                self.assertEqual(archive.read("61/AS_HOUSES_20261204_x.XML"),b"<ROOT/>")
            self.assertLess(remote.downloaded,len(data))
            self.assertGreater(len(requests),1)
        with self.assertRaises(ValueError):
            RemoteZip(URL,open_url=lambda *args,**kw:Response(b"",{},200),interval=0)
        with RemoteZip(URL,open_url=fetch,block=128,max_bytes=5,interval=0) as remote:
            with self.assertRaises(ValueError):
                remote.read(128)
        self.assertEqual(archive_date(URL),"2026-12-04")
        for bad in ("http://fias-file.nalog.ru/downloads/2026.12.04/gar_xml.zip",
                    "https://evil.example/downloads/2026.12.04/gar_xml.zip",
                    URL.replace("gar_xml","gar_delta_xml"),URL+"?x=1"):
            with self.assertRaises(ValueError):
                archive_date(bad)

    def test_primary_file_portal_metadata(self):
        import json
        calls=[]
        def fetch(req,timeout):
            calls.append(req.full_url)
            return Response(json.dumps({"GarXMLFullURL":URL}).encode(),{},200)
        self.assertEqual(latest(fetch),(URL,"2026-12-04"))
        self.assertEqual(calls,["https://fias-file.nalog.ru/WebServices/Public/GetLastDownloadFileInfo"])

    def test_catalog_fallback_uses_only_official_full_archive(self):
        older="https://fias.nalog.ru/opendata/7707329152-fias/data-01122026-structure-20191024.zip"
        current="https://fias.nalog.ru/opendata/7707329152-fias/data-04122026-structure-20191024.zip"
        # Historic dates ensure the fixture remains valid regardless of runner wall clock.
        older=older.replace("122026","122024")
        current=current.replace("122026","122024")
        raw=('<a href="'+older+'">old</a><a href="'+current+'">new</a><a href="https://evil.example/gar.zip">wrong</a>').encode()
        self.assertEqual(archive_date(current),"2024-12-04")
        self.assertEqual(catalog_latest(raw),(current,"2024-12-04"))
        called=[]
        def fetch(req, timeout):
            called.append(req.full_url)
            if req.full_url==METADATA_URL:
                raise urllib.error.URLError("timeout")
            return Response(raw,{},200)
        self.assertEqual(latest(fetch),(current,"2024-12-04"))
        self.assertEqual(called,[METADATA_URL,CATALOG_URL])

    def test_incomplete_range_retry_preserves_validator_and_budgets(self):
        calls=[]
        data=b"abcdefghi"
        def fetch(req,timeout):
            first,last=map(int,req.get_header("Range")[6:].split("-"))
            calls.append((first,last,req.get_header("If-range")))
            body=data[first:last+1]
            if len(calls)==2:body=body[:-1]
            return Response(body,{"Content-Range":f"bytes {first}-{last}/{len(data)}","ETag":'"same"'})
        with RemoteZip(URL,open_url=fetch,block=4,interval=0,max_bytes=9) as remote:
            self.assertEqual(remote.read(4),b"abcd")
            self.assertEqual(remote.requests,3)
            self.assertEqual(remote.requested,9)
            self.assertEqual(remote.downloaded,5)
            self.assertEqual(calls,[(0,0,None),(0,3,'"same"'),(0,3,'"same"')])
            with self.assertRaisesRegex(ValueError,"transfer budget"):remote.read(4)
    def test_short_range_exhaustion_and_changed_validator_fail_closed(self):
        for changed in (False,True):
            calls=[]
            def fetch(req,timeout):
                first,last=map(int,req.get_header("Range")[6:].split("-"))
                calls.append((first,last))
                body=b"x" if len(calls)==1 else b""
                tag='"changed"' if changed and len(calls)>=3 else '"same"'
                return Response(body,{"Content-Range":f"bytes {first}-{last}/16","ETag":tag})
            with RemoteZip(URL,open_url=fetch,block=4,interval=0) as remote:
                with self.assertRaisesRegex(ValueError,"archive changed" if changed else "Incomplete FNS range"):
                    remote.read(4)
                self.assertEqual(len(calls),3 if changed else 4)
    def test_denial_is_not_retried(self):
        calls=[]
        def fetch(req,timeout):
            calls.append(req.full_url)
            raise urllib.error.HTTPError(URL,429,"Too Many Requests",{},None)
        with self.assertRaises(urllib.error.HTTPError):
            RemoteZip(URL,open_url=fetch,interval=0)
        self.assertEqual(len(calls),1)
