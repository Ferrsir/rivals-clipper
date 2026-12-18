/** Minimal MP4 probe: confirms an ISO base media file and reads its duration from moov/mvhd. No ffmpeg needed. */
import fs from 'node:fs';

export interface Mp4Info { durationMs: number }

export function probeMp4(file: string): Mp4Info | { error: string } {
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, 'r');
    const total = fs.fstatSync(fd).size;
    const head = Buffer.alloc(16);
    let pos = 0;
    let sawFtyp = false;
    let duration: number | undefined;
    let boxes = 0;
    while (pos + 8 <= total && boxes++ < 64) {
      fs.readSync(fd, head, 0, 16, pos);
      let size = head.readUInt32BE(0);
      const type = head.toString('latin1', 4, 8);
      let header = 8;
      if (size === 1) { size = Number(head.readBigUInt64BE(8)); header = 16; }
      else if (size === 0) size = total - pos;
      if (size < header || pos + size > total) return { error: 'The file is truncated or not a valid MP4.' };
      if (pos === 0 && type !== 'ftyp') return { error: 'Not an MP4 file.' };
      if (type === 'ftyp') sawFtyp = true;
      if (type === 'moov') {
        if (size > 8 * 1024 * 1024) return { error: 'Unsupported MP4 header.' };
        const moov = Buffer.alloc(size - header);
        fs.readSync(fd, moov, 0, moov.length, pos + header);
        duration = mvhdDuration(moov);
      }
      pos += size;
    }
    if (!sawFtyp) return { error: 'Not an MP4 file.' };
    if (duration === undefined) return { error: 'The MP4 has no readable duration (is it fast-start?).' };
    return { durationMs: duration };
  } catch {
    return { error: 'Could not read the upload.' };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function mvhdDuration(moov: Buffer): number | undefined {
  let p = 0;
  while (p + 8 <= moov.length) {
    const size = moov.readUInt32BE(p);
    const type = moov.toString('latin1', p + 4, p + 8);
    if (size < 8 || p + size > moov.length) return undefined;
    if (type === 'mvhd') {
      const v = moov[p + 8];
      const base = p + 12; // after size, type, version+flags
      const [timescale, dur] = v === 1
        ? [moov.readUInt32BE(base + 16), Number(moov.readBigUInt64BE(base + 20))]
        : [moov.readUInt32BE(base + 8), moov.readUInt32BE(base + 12)];
      return timescale > 0 ? Math.round((dur / timescale) * 1000) : undefined;
    }
    p += size;
  }
  return undefined;
}
