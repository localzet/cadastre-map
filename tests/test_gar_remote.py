import io
import sys
import unittest
import zipfile
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"scripts"))
from gar_remote import RemoteZip, archive_date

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
