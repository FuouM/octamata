"""Run after pack.py to refresh the web download headers for an edited session."""
import base64, json, hashlib, zipfile
from pathlib import Path
root = Path(__file__).resolve().parent
data = (root/'Shibamata_Live.pae.zip').read_bytes()
def encode(b):
    return base64.b64encode(b).decode()
files = []
offset = 0
with zipfile.ZipFile(root/'Shibamata_Live.pae.zip') as z:
    for i in z.infolist():
        start = i.header_offset + 30 + len(i.filename.encode()) + len(i.extra)
        files.append([i.filename, encode(data[offset:start])])
        offset = start + i.file_size
(root/'layout.json').write_text(json.dumps(dict(files=files,tail=encode(data[offset:]),sha256=hashlib.sha256(data).hexdigest()),indent=2))
