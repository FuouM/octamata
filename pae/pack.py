"""Rebuild the Live session for PAE with Python 3 and the standard library."""
from pathlib import Path
import hashlib
import json
import zipfile

root = Path(__file__).resolve().parent
project = root / 'Shibamata_Live'
dest = root / 'Shibamata_Live.pae.zip'
with zipfile.ZipFile(dest, 'x') as archive:
    for name in json.loads((root / 'files.json').read_text()):
        info = zipfile.ZipInfo(name, (2000, 1, 1, 0, 0, 0))
        info.create_system = 0
        archive.writestr(info, (project / name).read_bytes())
        info.external_attr = 0
print(dest, hashlib.sha256(dest.read_bytes()).hexdigest())
