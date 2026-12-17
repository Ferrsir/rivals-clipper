"""Build the standalone offline HTML from auditable local sources (stdlib only)."""
from pathlib import Path
import base64, hashlib
P=Path(__file__).resolve().parent
def digest(src): return "'sha256-"+base64.b64encode(hashlib.sha256(src.encode()).digest()).decode()+"'"
assets={k:(P/v).read_text() for k,v in [('ENGINE','rank.cjs'),('DEMO','demo.js'),('STYLE','style.css')]}
policy="default-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; script-src "+digest(assets['ENGINE'])+' '+digest(assets['DEMO'])+'; style-src '+digest(assets['STYLE'])
html=(P/'frame.html').read_text().replace('__CSP__',policy).replace('__OPTIONS__',''.join(f'<option value="{i}"'+(' selected' if i==3 else '')+f'>{i}</option>' for i in range(1,11)))
for key,value in assets.items(): html=html.replace('__'+key+'__', value)
(P/'Top-Picks.html').write_text(html)
