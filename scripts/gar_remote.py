"""Read the official full GAR ZIP using bounded, sequential HTTP Range requests."""
import datetime as dt
import io
import http.client
import json
import re
import time
import urllib.request
import urllib.error
from html.parser import HTMLParser
from urllib.parse import urlsplit

METADATA_URL = "https://fias-file.nalog.ru/WebServices/Public/GetLastDownloadFileInfo"
CATALOG_URL = "https://www.nalog.gov.ru/opendata/7707329152-fias/"
BLOCK = 16 * 1024 * 1024
MAX_BYTES = 3 * 1024**3
MAX_READ = 128 * 1024**2
MAX_REQUESTS = 256

def archive_date(url):
    u = urlsplit(url)
    if u.scheme != "https" or u.query or u.fragment:
        raise ValueError("Expected official HTTPS full GAR ZIP URL from FNS")
    if u.netloc.lower() == "fias-file.nalog.ru":
        m = re.fullmatch(r"/downloads/(\d{4})\.(\d{2})\.(\d{2})/gar_xml\.zip", u.path, re.I)
        if m:
            return dt.date(*map(int, m.groups())).isoformat()
    if u.netloc.lower() == "fias.nalog.ru":
        m = re.fullmatch(r"/opendata/7707329152-fias/data-(\d{2})(\d{2})(\d{4})-structure-\d{8}\.zip", u.path, re.I)
        if m:
            day,month,year=map(int,m.groups())
            return dt.date(year,month,day).isoformat()
    raise ValueError("Expected official HTTPS full GAR ZIP URL from FNS")

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def opener():
    return urllib.request.build_opener(NoRedirect()).open

class CatalogLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.archives = []
    def handle_starttag(self, tag, attrs):
        if tag != "a":
            return
        href = dict(attrs).get("href", "")
        try:
            date = archive_date(href)
        except (ValueError, TypeError):
            return
        if date <= dt.date.today().isoformat():
            self.archives.append((date, href))

def catalog_latest(raw):
    parser = CatalogLinks()
    parser.feed(raw.decode("utf-8"))
    if not parser.archives:
        raise ValueError("FNS catalog has no recognized official archive links")
    date, url = max(parser.archives)
    return url, date

def latest(open_url=None):
    get = open_url or opener()
    try:
        with get(urllib.request.Request(METADATA_URL, headers={"Accept": "application/json"}), timeout=30) as r:
            raw = r.read(1024 * 1024 + 1)
        if len(raw) > 1024 * 1024:
            raise ValueError("FNS metadata exceeds limit")
        url = json.loads(raw)["GarXMLFullURL"]
        return url, archive_date(url)
    except (urllib.error.URLError, TimeoutError, ValueError, KeyError) as error:
        print("FNS metadata unavailable; checking official open-data catalog:", type(error).__name__, flush=True)
    with get(urllib.request.Request(CATALOG_URL, headers={"Accept": "text/html"}), timeout=30) as r:
        raw = r.read(2 * 1024 * 1024 + 1)
    if len(raw) > 2 * 1024 * 1024:
        raise ValueError("FNS catalog exceeds limit")
    return catalog_latest(raw)

class IncompleteRange(ValueError):
    """A short body following a validated range and version header."""

class RemoteZip(io.RawIOBase):
    def __init__(self, url, *, open_url=None, block=BLOCK, max_bytes=MAX_BYTES, interval=1):
        archive_date(url)
        self.url = url
        self.open_url = open_url or opener()
        self.block = block
        self.max_bytes = max_bytes
        self.interval = interval
        self.last = 0
        self.requests = 0
        self.downloaded = 0
        self.requested = 0  # charge failed attempts against the same transfer budget
        self.pos = 0
        self.total = None
        self.validator = None
        self.cached_start = -1
        self.cached = b""
        self._get(0, 0)
    def readable(self):
        return True
    def seekable(self):
        return True
    def tell(self):
        return self.pos
    def seek(self, offset, whence=io.SEEK_SET):
        pos = offset if whence == io.SEEK_SET else self.pos + offset if whence == io.SEEK_CUR else self.total + offset if whence == io.SEEK_END else None
        if pos is None or pos < 0:
            raise ValueError("Invalid archive seek")
        self.pos = pos
        return pos
    def _get(self, start, end):
        # Retry only a truncated, otherwise valid 206 response. Do not retry HTTP
        # denials, rate limits, wrong ranges or archive/version mismatches.
        for attempt in range(3):
            try:
                return self._get_once(start, end)
            except IncompleteRange:
                if attempt == 2:
                    raise
                time.sleep(self.interval * (attempt + 1))

    def _get_once(self, start, end):
        count = end - start + 1
        if self.requests >= MAX_REQUESTS or self.requested + count > self.max_bytes:
            raise ValueError("GAR transfer budget exceeded; use a local full archive instead")
        headers = {"Range": f"bytes={start}-{end}", "Accept-Encoding": "identity", "User-Agent": "CadastreMap GAR regional importer/1.0"}
        if self.validator:
            headers["If-Range"] = self.validator
        delay = self.interval - (time.monotonic() - self.last)
        if delay > 0:
            time.sleep(delay)
        self.last = time.monotonic()
        self.requests += 1
        self.requested += count
        with self.open_url(urllib.request.Request(self.url, headers=headers), timeout=90) as r:
            if r.status != 206:
                raise ValueError("FNS does not support byte ranges; use a local full archive instead")
            m = re.fullmatch(r"bytes (\d+)-(\d+)/(\d+)", r.headers.get("Content-Range", ""))
            if not m or tuple(map(int, m.groups()[:2])) != (start, end):
                raise ValueError("Invalid FNS Content-Range")
            total = int(m.group(3))
            if self.total is not None and total != self.total:
                raise ValueError("FNS archive size changed during transfer")
            etag = r.headers.get("ETag")
            validator = etag if etag and not etag.startswith("W/") else r.headers.get("Last-Modified")
            if self.total is not None and validator != self.validator:
                raise ValueError("FNS archive changed during transfer")
            if not validator:
                raise ValueError("FNS archive has no stable version validator")
            self.total, self.validator = total, validator
            try:
                raw = r.read(count + 1)
            except http.client.IncompleteRead as e:
                raise IncompleteRange("Incomplete FNS range") from e
            if len(raw) < count:
                raise IncompleteRange("Incomplete FNS range")
            if len(raw) > count:
                raise ValueError("Oversized FNS range")
            self.downloaded += count
            return raw
    def read(self, size=-1):
        if self.closed:
            raise ValueError("Closed archive")
        size = min(self.total - self.pos, size if size >= 0 else self.total - self.pos)
        if size <= 0:
            return b""
        if size > MAX_READ:
            raise ValueError("Oversized ZIP read")
        parts = []
        while size:
            start = self.pos // self.block * self.block
            if start != self.cached_start:
                self.cached = self._get(start, min(self.total - 1, start + self.block - 1))
                self.cached_start = start
            offset = self.pos - start
            take = min(size, len(self.cached) - offset)
            parts.append(self.cached[offset:offset+take])
            size -= take
            self.pos += take
        return b"".join(parts)
