"""Repack upstream v1.11.6.2 without changing its ESM or legacy step functions."""
import hashlib
import sys
from pathlib import Path, PurePosixPath
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

root = Path(__file__).resolve().parent
release = Path(sys.argv[1])
digest = '89d2de8e5423fb2978e5c94754f546cd15dce160086cedf8d8e9860e9ee406bc'
if hashlib.sha256(release.read_bytes()).hexdigest() != digest:
    raise SystemExit('Expected the official noname.core.zip for v1.11.6.2')
folders = {'_virtual', 'noname', 'card', 'character', 'layout', 'theme', 'node_modules', 'src'}
files = {'noname.js', 'mode/identity.js', 'game/config.json', 'game/keyWords.js', 'game/package.js'}
with ZipFile(release) as source, ZipFile(root / 'core.zip', 'w') as out:
    for name in sorted(source.namelist()):
        path = PurePosixPath(name)
        if name.endswith('/') or (path.parts[0] not in folders and name not in files):
            continue
        info = ZipInfo(name)
        info.compress_type = ZIP_DEFLATED
        out.writestr(info, source.read(name))
