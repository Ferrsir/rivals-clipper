#!/usr/bin/env bash
# Run in MSYS2 MINGW64 on Windows; compiler/tool versions are recorded with each artifact.
set -euo pipefail
repo=$(cd "$(dirname "$0")/../.." && pwd)
work=${FFMPEG_BUILD_DIR:-/c/sixstack-ffmpeg-build}
mkdir -p "$work/sources" "$work/src" "$work/prefix" "$repo/native/bin"
export SOURCE_DATE_EPOCH=1785715200
export LC_ALL=C
# CMake compiles with absolute paths; normalize embedded __FILE__ strings.
maproot=$(cygpath -m "$work")
export CFLAGS="-ffile-prefix-map=$maproot=/sixstack"
export CXXFLAGS="$CFLAGS"
# Static compiler runtime inputs must match the published MSYS2 source packages.
for package in gcc libgcc libstdc++ headers crt winpthreads libwinpthread; do
  case "$package" in
    gcc|libgcc|libstdc++) expected=16.2.0-7 ;;
    *) expected=14.0.0.r777.g38da246f8-2 ;;
  esac
  test "$(pacman -Q "mingw-w64-x86_64-$package" | cut -d' ' -f2)" = "$expected" || {
    echo "Unpinned toolchain runtime: $package" >&2; exit 1;
  }
done
prefix="$work/prefix"
export PKG_CONFIG_PATH="$prefix/lib/pkgconfig"
export PATH="$prefix/bin:$PATH"
python "$repo/scripts/ffmpeg/fetch.py" "$work/sources"
python - "$repo/scripts/ffmpeg/sources.json" "$work" <<'PY'
import json,sys,tarfile,pathlib
for s in json.load(open(sys.argv[1])):
 dst=pathlib.Path(sys.argv[2])/'src'/s['name']
 dst.mkdir(parents=True,exist_ok=True)
 with tarfile.open(pathlib.Path(sys.argv[2])/'sources'/s['file'], mode='r|*') as t:
  # Strip archive's top-level directory.
  for m in t:
   m.name='/'.join(m.name.split('/')[1:])
   if s['name']=='amf' and not (m.name.startswith('amf/public/include/') or m.name=='LICENSE.txt'): continue
   if m.name: t.extract(m,dst,filter='data')
PY
cmake_build() {
  local name=$1; shift
  cmake -S "$work/src/$name" -B "$work/build-$name" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$prefix" -DCMAKE_INSTALL_LIBDIR=lib -DBUILD_SHARED_LIBS=OFF "$@"
  cmake --build "$work/build-$name" --parallel 4
  cmake --install "$work/build-$name"
}
cmake_build zlib -DZLIB_BUILD_EXAMPLES=OFF
# zlib 1.3.1 builds both kinds: force FFmpeg to see only the static archive.
cp "$prefix/lib/libzlibstatic.a" "$prefix/lib/libz.a"
rm -f "$prefix/lib/"*.dll.a "$prefix/bin/"*.dll
# Do not link optional system libraries: every linked third-party source is in sources.json.
cmake_build freetype -DFT_DISABLE_ZLIB=ON -DFT_DISABLE_BZIP2=ON -DFT_DISABLE_PNG=ON -DFT_DISABLE_HARFBUZZ=ON -DFT_DISABLE_BROTLI=ON
cmake -S "$work/src/harfbuzz" -B "$work/build-harfbuzz" -G Ninja -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$prefix" -DCMAKE_INSTALL_LIBDIR=lib -DBUILD_SHARED_LIBS=OFF -DHB_HAVE_FREETYPE=ON -DCMAKE_PREFIX_PATH="$prefix" -DHB_HAVE_GLIB=OFF -DHB_HAVE_ICU=OFF -DHB_HAVE_CAIRO=OFF -DHB_BUILD_UTILS=OFF -DHB_BUILD_TESTS=OFF -DHB_HAVE_DIRECTWRITE=OFF -DHB_HAVE_CORETEXT=OFF
cmake --build "$work/build-harfbuzz" --parallel 4
cmake --install "$work/build-harfbuzz"
make -C "$work/src/nv-codec-headers" PREFIX="$prefix" install
mkdir -p "$prefix/include/AMF"
cp -r "$work/src/amf/amf/public/include/"* "$prefix/include/AMF/"
patch -d "$work/src/libvpl" -p1 < "$repo/scripts/ffmpeg/patches/libvpl-mingw.patch"
cmake_build libvpl -DBUILD_DISPATCHER=ON -DBUILD_DEV=ON -DBUILD_TOOLS=OFF -DBUILD_EXAMPLES=OFF -DBUILD_TESTS=OFF -DINSTALL_EXAMPLES=OFF
cd "$work/src/ffmpeg"
./configure --prefix="$prefix" --target-os=mingw32 --arch=x86_64 \
 --disable-gpl --disable-nonfree --disable-autodetect --disable-everything \
 --disable-doc --disable-debug --disable-shared --enable-static --enable-small \
 --enable-ffmpeg --enable-ffprobe --enable-avdevice --enable-avfilter --enable-swscale --enable-swresample \
 --enable-protocol=file,pipe --enable-indev=lavfi \
 --enable-demuxer=asf,gif,avi,mov,matroska,mpegts,concat,wav,mp3,aac,flac,ogg,image2,image2pipe,image_png_pipe,image_jpeg_pipe,image_webp_pipe,image_bmp_pipe,pcm_f32le \
 --enable-muxer=ipod,mp4,mov,matroska,mpegts,wav,mp3,adts,flac,ogg,image2,image2pipe,rawvideo,pcm_f32le,pcm_s16le,null,ffmetadata \
 --enable-decoder=alac,wmav1,wmav2,wmapro,wmalossless,pcm_u8,gif,h264,hevc,av1,vp8,vp9,mpeg4,aac,mp3,flac,vorbis,opus,pcm_s16le,pcm_s24le,pcm_s32le,pcm_f32le,pcm_f64le,png,mjpeg,webp,bmp,rawvideo,wrapped_avframe \
 --enable-encoder=h264_nvenc,h264_amf,h264_qsv,h264_mf,aac_mf,aac,pcm_s16le,pcm_f32le,png,mjpeg,rawvideo,wrapped_avframe \
 --enable-parser=gif,h264,hevc,av1,vp8,vp9,mpeg4video,aac,aac_latm,mpegaudio,flac,vorbis,opus,png,mjpeg,webp \
 --enable-bsf=h264_mp4toannexb,hevc_mp4toannexb,aac_adtstoasc,extract_extradata \
 --enable-filter=aevalsrc,anullsrc,nullsrc,color,testsrc2,sine,gfxcapture,hwdownload,hwupload,format,aformat,scale,crop,pad,setsar,setpts,asetpts,trim,atrim,split,asplit,concat,fps,framerate,tpad,apad,overlay,drawtext,drawbox,geq,zoompan,lut,gblur,hue,curves,tmix,chromashift,fade,afade,amix,volume,aresample,asetrate,atempo,loudnorm,sidechaincompress,alimiter,adelay,aeval,silenceremove,areverse,select,showinfo,tile,hstack,vstack,minterpolate,volumedetect,highpass,lowpass,vignette,unsharp,anullsink,null,anull \
 --enable-d3d11va --enable-mediafoundation --enable-amf --enable-ffnvcodec --enable-nvenc --enable-libvpl \
 --enable-libfreetype --enable-libharfbuzz --enable-zlib \
 --extra-cflags="-I$prefix/include $CFLAGS" --extra-cxxflags="$CXXFLAGS" --extra-ldflags="-L$prefix/lib -static -static-libgcc -static-libstdc++ -Wl,--no-insert-timestamp" \
 --pkg-config-flags=--static --extra-libs=-lstdc++ --extra-version=sixstack-lgpl-1
make -j4
make install
out="$repo/native/bin"
cp ffmpeg.exe ffprobe.exe "$out/"
cp COPYING.LGPLv2.1 "$out/ffmpeg-LICENSE.txt"
"$out/ffmpeg.exe" -buildconf > "$out/ffmpeg-buildconf.txt" 2>&1
"$out/ffmpeg.exe" -version > "$out/ffmpeg-version.txt" 2>&1
cp "$repo/scripts/ffmpeg/runtime-sources.json" "$out/ffmpeg-runtime-sources.json"
cp "$repo/scripts/ffmpeg/sources.json" "$out/ffmpeg-sources.json"
cp "$repo/scripts/ffmpeg/README.md" "$out/ffmpeg-build-README.txt"
mkdir -p "$out/ffmpeg-licenses"
cp "$work/src/freetype/docs/FTL.TXT" "$out/ffmpeg-licenses/FreeType.txt"
cp "$work/src/harfbuzz/COPYING" "$out/ffmpeg-licenses/HarfBuzz.txt"
for header in "$work/src/nv-codec-headers/include/ffnvcodec/"*.h; do
  sed -n '1,/\*\//p' "$header" > "$out/ffmpeg-licenses/$(basename "$header").txt"
done
cp "$work/src/amf/LICENSE.txt" "$out/ffmpeg-licenses/AMF.txt"
cp "$work/src/libvpl/LICENSE" "$out/ffmpeg-licenses/oneVPL.txt"
cp "$work/src/zlib/LICENSE" "$out/ffmpeg-licenses/zlib.txt"
# Include licenses for every statically linked compiler/CRT runtime package.
for package in libgcc libstdc++ crt headers libwinpthread; do
  mkdir -p "$out/ffmpeg-licenses/runtime-$package"
  while IFS= read -r license; do
    test ! -f "$license" || cp "$license" "$out/ffmpeg-licenses/runtime-$package/"
  done < <(pacman -Ql "mingw-w64-x86_64-$package" | awk '$2 ~ /\/share\/licenses\// {print $2}')
done
{ gcc --version; cmake --version; pacman -Q; } > "$out/ffmpeg-toolchain.txt"
sha256sum "$out/ffmpeg.exe" "$out/ffprobe.exe" > "$out/ffmpeg-SHA256SUMS.txt"
python "$repo/scripts/ffmpeg/verify.py" "$out"
