"""Rebuild the OL portrait sheets and card art from the pinned upstream Git tree."""
import hashlib
import io
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import Request, urlopen
from zipfile import ZipFile, ZipInfo
from PIL import Image, ImageOps

base = Path(__file__).resolve().parent
assets = base.parents[1] / 'games' / 'assets'
revision = 'fb3f2011d0631effec3edea26cbd61157ea00ada'
cache = Path(sys.argv[1])
cache.mkdir(parents=True, exist_ok=True)

def download(url):
    with urlopen(Request(url, headers={'User-Agent':'OL-table-asset-builder'}), timeout=40) as response:
        return response.read()

tree = json.loads(download(f'https://api.github.com/repos/libnoname/noname/git/trees/{revision}?recursive=1'))
if tree['truncated']:
    raise RuntimeError('Incomplete Git tree')
blobs = {e['path']:e['sha'] for e in tree['tree'] if e['type'] == 'blob'}

def content(name):
    sha = blobs[name]
    dest = cache / sha
    body = dest.read_bytes() if dest.is_file() else download(f'https://raw.githubusercontent.com/libnoname/noname/{revision}/{name}')
    if hashlib.sha1(b'blob '+str(len(body)).encode()+b'\0'+body).hexdigest() != sha:
        raise ValueError(f'Invalid image {name}')
    if not dest.is_file():
        dest.write_bytes(body)
    return body

portraits = json.loads((base/'portraits.json').read_text())
cards = sorted(p for p in blobs if p.startswith('apps/core/image/card/'))
with ThreadPoolExecutor(max_workers=6) as pool:
    names = [portraits[i] for i in sorted(portraits,key=int)]
    for index,data in enumerate(pool.map(content,names)):
        page,cell = divmod(index,64)
        if cell == 0:
            sheet = Image.new('RGB',(1024,1344),'#454e45')
        with Image.open(io.BytesIO(data)) as image:
            thumb = ImageOps.fit(image.convert('RGB'),(128,168),centering=(.5,.22))
        sheet.paste(thumb,(cell%8*128,cell//8*168))
        if cell == 63 or index == len(names)-1:
            sheet.save(assets/f'sanguosha-ol-art-{page}.webp',quality=78,method=5)
    with ZipFile(base/'cards.zip','w') as archive:
        for name,data in zip(cards,pool.map(content,cards)):
            archive.writestr(ZipInfo(name.removeprefix('apps/core/')),data)
