# FFmpeg inventory and LGPL migration

Inventory: `rg -n 'ffmpeg|ffprobe|filter_complex|drawtext|libx264|\\-vf|\\-af' src/main test` (2026-12-17). The executable component lists in `scripts/ffmpeg/build.sh` are the build contract; `verify.py` rejects missing core features and GPL configuration.

| Call site | Required features |
| --- | --- |
| `capture/encoder.ts`, `local-recorder.ts`, `ts-buffer.ts` | lavfi gfxcapture (game window only), D3D11 device enumeration, hwdownload/format/scale, native H.264 NVENC/AMF/QSV/Media Foundation, MPEG-TS pipe replay buffer, H.264 stream copy into MP4, WAV/PCM game and mic tracks encoded to native AAC |
| `ffmpeg.ts`, `audio-streams.ts` | MP4 stream mapping/copy, volume/amix, native AAC. Stream count is parsed from ffmpeg diagnostics. |
| `studio/render.ts`, `pipeline.ts`, `formats.ts` | MP4/MOV, Matroska/WebM and AVI inputs; MP4 and Matroska intermediates, H.264/PCM, trim/atrim/setpts/asetpts, split/asplit/anullsink, crop/scale/pad/setsar, concat demuxer/filter, fps/framerate/minterpolate/tmix/tpad, curves, geq, zoompan, lut, gblur, hue, chromashift, vignette/unsharp, overlay, drawbox/drawtext, fade/afade; generated color/anullsrc/aevalsrc; stereo mix, sidechaincompress, loudnorm, alimiter, aresample, volume/apad/atempo. All platform formats export H.264 + AAC MP4. |
| `studio/overlay.ts`, intro cards, tracking/review/contact sheets, OCR | PNG/JPEG/WebP/BMP image decode; image2 looping inputs, PNG/JPEG output, rawvideo RGB/gray pipe, crop/scale/fps/format/overlay/geq, tile/hstack/vstack/select/showinfo |
| `studio/assets.ts`, `ffmpeg-bin.ts`, music, moments, voices, speech | ffmpeg metadata/stream diagnostics and ffmetadata output; WAV/MP3/AAC/FLAC/Ogg/Opus/Vorbis and float PCM decode; f32le/s16le pipe output; adelay/aeval/amix, asetrate/aresample/atempo, silenceremove/areverse |
| Subtitles | Whisper generates text; Studio burns it using drawtext with an explicit local fontfile. No libass/ASS renderer is used. FreeType (FTL) and HarfBuzz (MIT) are required. No fonts are shipped. |
| Tests | ffprobe JSON stream/duration inspection; lavfi testsrc2/sine/color/anullsrc, volumedetect, null output. ffprobe is now packaged alongside ffmpeg. Production currently probes through ffmpeg diagnostics. |

Changes: x264/x265/SVT-AV1/fdk and every other external software codec are excluded. Windows CPU recording, intermediate, preview and final encodes use `h264_mf -hw_encoding 0`; native AAC remains the audio default (`aac_mf` is available). Saved x264 preferences migrate to Media Foundation. CPU capture retains the 1080p/60 cap. GPU capture/export remains NVENC/AMF/QSV with runtime probing; unavailable hardware falls back to Media Foundation. No runtime download of an alternative full build is allowed.

GPL-only `perspective`, `eq`, `boxblur` are replaced by LGPL `zoompan` and `lut` luma grade, `hue` saturation, and `gblur`. Zoom/shake use zoompan's crop/scale sampling instead of perspective's cubic sampling; grade/blur appearance and render performance can differ. Media Foundation uses bitrate targets instead of x264 CRF/preset tuning. These differences require visual acceptance on Windows. AV1 software decoding and unsupported arbitrary codecs/containers from the old full build have no automatic fallback; transcode those imports externally to H.264/AAC MP4.

Source release: https://github.com/Ferrsir/sixstack-third-party-source/releases/tag/ffmpeg-9.0.2-sixstack-lgpl-1 . All application library inputs have exact SHA-256 pins. Complete-source closure additionally requires the actual Windows toolchain/runtime receipt and successful package verification; do not claim closure from the recipe alone. Previously distributed Gyan binaries retain their original source-offer obligations.
