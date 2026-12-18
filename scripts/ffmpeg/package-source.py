"""Create a deterministic build-recipe archive and checksums for the source release.
Run from the repository root after the final build recipe has been committed.
"""
import gzip, hashlib, io, json, pathlib, subprocess, sys, tarfile
root = pathlib.Path(__file__).resolve().parents[2]
out = pathlib.Path(sys.argv[1]); out.mkdir(parents=True, exist_ok=True)
files = sorted([p for p in (root/'scripts/ffmpeg').rglob('*') if p.is_file() and '__pycache__' not in p.parts] + [root/'.github/workflows/ffmpeg.yml', root/'LICENSE', root/'docs/release/ffmpeg-features.md'])
buffer = io.BytesIO()
with tarfile.open(fileobj=buffer, mode='w') as tar:
    for p in files:
        info = tar.gettarinfo(str(p), arcname=str(p.relative_to(root)))
        info.uid = info.gid = 0; info.uname = info.gname = ''; info.mtime = 1785715200
        info.mode = 0o755 if p.suffix == '.sh' else 0o644
        with p.open('rb') as source: tar.addfile(info, source)
archive = out/'sixstack-ffmpeg-build-source.tar.gz'
with archive.open('wb') as target:
    with gzip.GzipFile(fileobj=target, mode='wb', filename='', mtime=0) as compressed:
        compressed.write(buffer.getvalue())
(out/'build-recipe.json').write_text(json.dumps({'appCommit': subprocess.check_output(['git','rev-parse','HEAD'],cwd=root,text=True).strip(), 'recipeSha256': hashlib.sha256(archive.read_bytes()).hexdigest()},indent=2)+'\n')
print(archive)
