"""Download and authenticate every source before extraction. Offline rebuilds use the same cache."""
import hashlib, json, pathlib, sys, urllib.request
cache = pathlib.Path(sys.argv[1])
cache.mkdir(parents=True, exist_ok=True)
manifest = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else pathlib.Path(__file__).with_name('sources.json')
for source in json.loads(manifest.read_text()):
    target = cache / source['file']
    if not target.exists():
        print('Downloading', source['name'], flush=True)
        urllib.request.urlretrieve(source['url'], target)
    if hashlib.sha256(target.read_bytes()).hexdigest() != source['sha256']:
        raise SystemExit('Source checksum mismatch: ' + str(target))
