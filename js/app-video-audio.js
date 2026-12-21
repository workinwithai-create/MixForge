'use strict';

// Camera recordings interleave a few MB of audio with hundreds of MB of video.
// Read only the movie index and the audio chunks. Keep the original timing,
// codec config and edits, and let Web Audio decode a single-track container.
async function mfCameraAudio(file, current) {
  const check = ok => { if (!ok) throw new Error('Unsupported movie index.'); };
  const tag = (v, i) => String.fromCharCode(...new Uint8Array(v.buffer, i, 4));
  const header = (v, pos, remaining) => {
    const size = v.getUint32(pos);
    const length = size === 1 ? Number(v.getBigUint64(pos + 8)) : size || remaining;
    const head = size === 1 ? 16 : 8;
    check(length >= head && length <= remaining);
    return { type: tag(v, pos + 4), start: pos, data: pos + head, end: pos + length };
  };
  let view;
  for (let pos = 0, n = 0; pos < file.size && n < 256; n++) {
    if (!current()) return null;
    const bytes = await file.slice(pos, pos + 16).arrayBuffer();
    const box = header(new DataView(bytes), 0, file.size - pos);
    if (box.type === 'moov') {
      check(box.end <= 24 * 1024 * 1024);
      view = new DataView(await file.slice(pos, pos + box.end).arrayBuffer());
      break;
    }
    pos += box.end;
  }
  check(view);
  function* children(parent) {
    for (let p = parent.data; p < parent.end;) {
      const box = header(view, p, parent.end - p);
      yield box;
      p = box.end;
    }
  }
  function child(parent, type) {
    for (const box of children(parent)) if (box.type === type) return box;
    throw new Error('Missing movie index table.');
  }
  const movie = header(view, 0, view.byteLength);
  const mvhd = child(movie, 'mvhd');
  let track, media;
  for (const box of children(movie)) {
    if (box.type !== 'trak') continue;
    const mdia = child(box, 'mdia');
    if (tag(view, child(mdia, 'hdlr').data + 8) === 'soun') {
      track = box;
      media = mdia;
      break;
    }
  }
  if (!track) throw Object.assign(new Error('This video has no audio track. Choose a recording with sound.'), { noAudio: true });
  const table = child(child(media, 'minf'), 'stbl');
  const offsets = [...children(table)].find(b => b.type === 'stco' || b.type === 'co64');
  const runs = child(table, 'stsc');
  const sizes = child(table, 'stsz');
  const word = (box, i) => {
    check(box.data + i * 4 + 4 <= box.end);
    return view.getUint32(box.data + i * 4);
  };
  const chunks = word(offsets, 1);
  const wide = offsets.type === 'co64';
  const runCount = word(runs, 1);
  const fixed = word(sizes, 1);
  const count = word(sizes, 2);
  check(chunks && chunks <= 50000 && runCount && word(runs, 2) === 1 && count <= 5000000);
  const ranges = [];
  let run = 0, sample = 0, total = 0;
  for (let i = 0; i < chunks; i++) {
    if (run + 1 < runCount && word(runs, 2 + (run + 1) * 3) === i + 1) run++;
    const n = word(runs, 3 + run * 3);
    check(n && sample + n <= count);
    let length = fixed * n;
    if (!fixed) for (let j = 0; j < n; j++) length += word(sizes, 3 + sample + j);
    sample += n;
    const p = offsets.data + 8 + i * (wide ? 8 : 4);
    check(p + (wide ? 8 : 4) <= offsets.end);
    const start = wide ? Number(view.getBigUint64(p)) : view.getUint32(p);
    check(start + length <= file.size && total + length <= file.size);
    ranges.push({ start, length });
    // 24-byte ftyp followed by the 8-byte mdat header.
    if (wide) view.setBigUint64(p, BigInt(32 + total));
    else view.setUint32(p, 32 + total);
    total += length;
  }
  check(sample === count && total > 0);
  const boxHeader = (name, size) => {
    const buf = new Uint8Array(8);
    new DataView(buf.buffer).setUint32(0, size);
    buf.set(new TextEncoder().encode(name), 4);
    return buf;
  };
  const parts = [boxHeader('ftyp', 24), 'M4A ', new Uint8Array(4), 'isommp42', boxHeader('mdat', total + 8)];
  for (const { start, length } of ranges) parts.push(file.slice(start, start + length));
  const section = box => new Uint8Array(view.buffer, box.start, box.end - box.start);
  const clock = section(mvhd), audio = section(track);
  parts.push(boxHeader('moov', 8 + clock.length + audio.length), clock, audio);
  return new Blob(parts, { type: 'audio/mp4' });
}
