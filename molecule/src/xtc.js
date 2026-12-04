// Gromacs XTC: the compressed trajectory gromacs writes. The bit-level format is xdrfile's (LGPL, Erik Lindahl and
// David van der Spoel); this is a port of its decompressor to plain JavaScript, by way of the published algorithm.

const MAGIC = 1995;
const MAGICINTS = [
  0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 10, 12, 16, 20, 25, 32, 40, 50, 64, 80, 101, 128, 161, 203, 256, 322, 406, 512, 645,
  812, 1024, 1290, 1625, 2048, 2580, 3250, 4096, 5060, 6501, 8192, 10321, 13003, 16384, 20642, 26007, 32768, 41285,
  52015, 65536, 82570, 104031, 131072, 165140, 208063, 262144, 330280, 416127, 524287, 660561, 832255, 1048576, 1321122,
  1664510, 2097152, 2642245, 3329021, 4194304, 5284491, 6658042, 8388607, 10568983, 13316085, 16777216,
];
const FIRSTIDX = 9;

function sizeofint(size) {
  let num = 1,
    bits = 0;
  while (size >= num && bits < 32) {
    bits++;
    num *= 2;
  }
  return bits;
}

export function sizeofints(sizes) {
  let bytes = [1],
    nbytes = 1;
  for (const size of sizes) {
    let tmp = 0,
      i = 0;
    for (i = 0; i < nbytes; i++) {
      tmp = bytes[i] * size + tmp;
      bytes[i] = tmp & 0xff;
      tmp = Math.floor(tmp / 256);
    }
    while (tmp !== 0) {
      bytes[i++] = tmp & 0xff;
      tmp = Math.floor(tmp / 256);
    }
    nbytes = i;
  }
  let num = 1,
    bits = 0;
  nbytes--;
  while (bytes[nbytes] >= num) {
    bits++;
    num *= 2;
  }
  return bits + nbytes * 8;
}

function decodebits(st, data, n) {
  let num = 0,
    nb = n;
  let cnt = st.cnt,
    lastbits = st.lastbits,
    lastbyte = st.lastbyte;
  const mask = n >= 32 ? 0xffffffff : (1 << n) - 1;
  while (nb >= 8) {
    lastbyte = ((lastbyte << 8) | data[cnt++]) >>> 0;
    num = (num | ((lastbyte >>> lastbits) << (nb - 8))) >>> 0;
    nb -= 8;
  }
  if (nb > 0) {
    if (lastbits < nb) {
      lastbits += 8;
      lastbyte = ((lastbyte << 8) | data[cnt++]) >>> 0;
    }
    lastbits -= nb;
    num = (num | ((lastbyte >>> lastbits) & ((1 << nb) - 1))) >>> 0;
  }
  st.cnt = cnt;
  st.lastbits = lastbits;
  st.lastbyte = lastbyte;
  return (num & mask) >>> 0;
}

function decodeints(st, data, nints, nbits, sizes, nums) {
  const bytes = [0, 0, 0, 0];
  let nb = nbits,
    nbytes = 0;
  while (nb > 8) {
    bytes[nbytes++] = decodebits(st, data, 8);
    nb -= 8;
  }
  if (nb > 0) bytes[nbytes++] = decodebits(st, data, nb);
  for (let i = nints - 1; i > 0; i--) {
    let num = 0;
    for (let j = nbytes - 1; j >= 0; j--) {
      num = num * 256 + bytes[j];
      const p = Math.floor(num / sizes[i]);
      bytes[j] = p;
      num -= p * sizes[i];
    }
    nums[i] = num;
  }
  const v = bytes[0] + bytes[1] * 256 + bytes[2] * 65536 + bytes[3] * 16777216;
  nums[0] = v >= 2147483648 ? v - 4294967296 : v;
}

/** One frame's coordinates, from the frame's own offset. */
function frameCoords(view, bytes, offset, natoms) {
  // each frame repeats magic, natoms, step and time, then its box, then the compressed block
  let o = offset + 16 + 36;
  const lsize = view.getInt32(o, false);
  o += 4;
  const out = new Float32Array(natoms * 3);
  if (lsize <= 9) {
    for (let i = 0; i < lsize * 3; i++) {
      out[i] = view.getFloat32(o, false);
      o += 4;
    }
    return out;
  }
  const precision = view.getFloat32(o, false);
  o += 4;
  const minint = [view.getInt32(o, false), view.getInt32(o + 4, false), view.getInt32(o + 8, false)];
  o += 12;
  const maxint = [view.getInt32(o, false), view.getInt32(o + 4, false), view.getInt32(o + 8, false)];
  o += 12;
  let smallidx = view.getInt32(o, false);
  o += 4;
  const bufsize = view.getInt32(o, false);
  o += 4;
  if (bufsize <= 0 || o + bufsize > bytes.length) throw new Error('xtc');
  const data = bytes.subarray(o, o + bufsize);

  const sizeint = [maxint[0] - minint[0] + 1, maxint[1] - minint[1] + 1, maxint[2] - minint[2] + 1];
  let bitsize = 0;
  let bitsizeint = [0, 0, 0];
  if ((sizeint[0] | sizeint[1] | sizeint[2]) > 0xffffff) {
    bitsizeint = sizeint.map(sizeofint);
  } else {
    bitsize = sizeofints(sizeint);
  }
  const maxidx = Math.min(MAGICINTS.length, smallidx + 8);
  const minidx = maxidx - 8;
  const tmpi = Math.max(FIRSTIDX, smallidx - 1);
  let smaller = Math.floor(MAGICINTS[tmpi] / 2);
  let smallnum = Math.floor(MAGICINTS[smallidx] / 2);
  const sizesmall = [MAGICINTS[smallidx], MAGICINTS[smallidx], MAGICINTS[smallidx]];
  let larger = MAGICINTS[maxidx];

  const st = { cnt: 0, lastbits: 0, lastbyte: 0 };
  const inv = 1 / precision;
  let i = 0,
    lfp = 0,
    run = 0;
  let prev = [0, 0, 0];
  const thisc = [0, 0, 0];

  while (i < lsize) {
    if (bitsize === 0) {
      thisc[0] = decodebits(st, data, bitsizeint[0]);
      thisc[1] = decodebits(st, data, bitsizeint[1]);
      thisc[2] = decodebits(st, data, bitsizeint[2]);
    } else {
      decodeints(st, data, 3, bitsize, sizeint, thisc);
    }
    i++;
    thisc[0] += minint[0];
    thisc[1] += minint[1];
    thisc[2] += minint[2];
    prev = [thisc[0], thisc[1], thisc[2]];

    const flag = decodebits(st, data, 1);
    let isSmaller = 0;
    if (flag === 1) {
      run = decodebits(st, data, 5);
      isSmaller = run % 3;
      run -= isSmaller;
      isSmaller--;
    }
    if (run > 0) {
      for (let k = 0; k < run; k += 3) {
        decodeints(st, data, 3, smallidx, sizesmall, thisc);
        i++;
        thisc[0] += prev[0] - smallnum;
        thisc[1] += prev[1] - smallnum;
        thisc[2] += prev[2] - smallnum;
        if (k === 0) {
          const t0 = thisc[0];
          thisc[0] = prev[0];
          prev[0] = t0;
          const t1 = thisc[1];
          thisc[1] = prev[1];
          prev[1] = t1;
          const t2 = thisc[2];
          thisc[2] = prev[2];
          prev[2] = t2;
          out[lfp++] = prev[0] * inv;
          out[lfp++] = prev[1] * inv;
          out[lfp++] = prev[2] * inv;
        } else {
          prev = [thisc[0], thisc[1], thisc[2]];
        }
        out[lfp++] = thisc[0] * inv;
        out[lfp++] = thisc[1] * inv;
        out[lfp++] = thisc[2] * inv;
      }
    } else {
      out[lfp++] = thisc[0] * inv;
      out[lfp++] = thisc[1] * inv;
      out[lfp++] = thisc[2] * inv;
    }
    smallidx += isSmaller;
    if (isSmaller < 0) {
      smallnum = smaller;
      smaller = smallidx > FIRSTIDX ? Math.floor(MAGICINTS[smallidx - 1] / 2) : 0;
    } else if (isSmaller > 0) {
      smaller = smallnum;
      smallnum = Math.floor(MAGICINTS[Math.min(smallidx, MAGICINTS.length - 1)] / 2);
    }
    const mi = MAGICINTS[Math.min(smallidx, MAGICINTS.length - 1)];
    sizesmall[0] = sizesmall[1] = sizesmall[2] = mi;
  }
  return out;
}

/** A whole XTC file: its frames' offsets, decoded one at a time. */
export function readXtc(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 8 || view.getInt32(0, false) !== MAGIC) throw new Error('xtc');
  const natoms = view.getInt32(4, false);
  if (!(natoms > 0)) throw new Error('xtc');
  const offsets = [];
  let o = 0; // a frame begins with the magic, natoms, step and time
  while (o + 64 <= bytes.length) {
    const start = o;
    if (view.getInt32(o, false) !== MAGIC) break;
    o += 16; // magic, natoms, step, time
    o += 36; // box
    const lsize = view.getInt32(o, false);
    o += 4;
    if (lsize <= 0) break;
    if (lsize <= 9) {
      o += lsize * 12;
    } else {
      o += 4 + 12 + 12 + 4; // precision, minint, maxint, smallidx
      const bufsize = view.getInt32(o, false);
      o += 4;
      if (bufsize <= 0) break;
      o += bufsize;
      o = (o + 3) & ~3; // XDR pads opaque data to four bytes
    }
    if (o > bytes.length) break;
    offsets.push(start);
  }
  if (!offsets.length) throw new Error('xtc');
  return {
    format: 'XTC',
    natoms,
    frames: offsets.length,
    coords: (i) => frameCoords(view, bytes, offsets[i], natoms),
  };
}
