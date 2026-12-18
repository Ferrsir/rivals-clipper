"""Fail closed when required features silently disappear during configure."""
import pathlib, subprocess, sys
out = pathlib.Path(sys.argv[1])
ff = str(out / 'ffmpeg.exe')
def run(*args):
    return subprocess.check_output([ff, '-hide_banner', *args], stderr=subprocess.STDOUT, text=True)
conf = run('-buildconf')
assert 'sixstack-lgpl-1' in run('-version')
assert '--disable-gpl' in conf and '--disable-nonfree' in conf
assert '--enable-gpl' not in conf and '--enable-nonfree' not in conf
license_text = run('-L')
assert 'GNU Lesser General Public' in license_text and 'version 2.1' in license_text
enc = run('-encoders')
for e in ['h264_nvenc','h264_amf','h264_qsv','h264_mf','aac_mf','aac','pcm_s16le','png','mjpeg']:
    assert ' '+e+' ' in enc, e
for e in ['libx264','libx265','libsvtav1','libfdk_aac']:
    assert e not in enc, e
filters = run('-filters')
for f in ['gfxcapture','drawtext','geq','zoompan','lut','gblur','hue','overlay','loudnorm','minterpolate','amix','highpass','lowpass','scale','crop','fade','afade']:
    assert ' '+f+' ' in filters, f
for f in ['perspective','eq','boxblur']:
    assert ' '+f+' ' not in filters, f
subprocess.check_call([str(out/'ffprobe.exe'), '-version'])
# The configure identifiers differ from CLI format names. Exercise real frame and PCM I/O.
run('-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:d=0.1', '-f', 'null', '-')
assert ' ipod ' in run('-muxers'), 'M4A audio output is required for no-music exports'
pcm = subprocess.check_output([ff, '-v', 'error', '-f', 'lavfi', '-i', 'sine=d=0.1', '-f', 'f32le', 'pipe:1'])
assert pcm
subprocess.run([ff, '-v', 'error', '-f', 'f32le', '-i', 'pipe:0', '-f', 'null', '-'], input=pcm, check=True)
print('Minimal LGPL feature contract verified')
