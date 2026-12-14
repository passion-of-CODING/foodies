/* Pure-JS ISO/IEC 18004 QR Code Generator (Versions 1-10, Byte Mode, EC Level M) */
(function (global) {
  "use strict";

  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) {
      GF_EXP[i] = GF_EXP[i - 255];
    }
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeRemainder(data, ecLen) {
    const gen = rsGeneratorPoly(ecLen);
    const rem = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      rem.copyWithin(0, 1);
      rem[ecLen - 1] = 0;
      if (factor !== 0) {
        for (let j = 0; j < ecLen; j++) {
          rem[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return rem;
  }

  // Level M table for Versions 1..10
  // [version, dataCodewords, ecPerBlock, [[blockCount, dataLen], ...], alignmentCoords]
  const VERSION_SPECS = [
    null,
    { v: 1, data: 16, ec: 10, blocks: [[1, 16]], align: [] },
    { v: 2, data: 28, ec: 16, blocks: [[1, 28]], align: [6, 18] },
    { v: 3, data: 44, ec: 26, blocks: [[1, 44]], align: [6, 22] },
    { v: 4, data: 64, ec: 18, blocks: [[2, 32]], align: [6, 26] },
    { v: 5, data: 86, ec: 24, blocks: [[2, 43]], align: [6, 30] },
    { v: 6, data: 108, ec: 16, blocks: [[4, 27]], align: [6, 34] },
    { v: 7, data: 124, ec: 18, blocks: [[4, 31]], align: [6, 22, 38] },
    { v: 8, data: 154, ec: 22, blocks: [[2, 38], [2, 39]], align: [6, 24, 42] },
    { v: 9, data: 182, ec: 22, blocks: [[3, 36], [2, 37]], align: [6, 26, 46] },
    { v: 10, data: 216, ec: 26, blocks: [[4, 43], [1, 44]], align: [6, 28, 50] },
  ];

  function utf8Bytes(str) {
    if (typeof TextEncoder !== "undefined") {
      return Array.from(new TextEncoder().encode(str));
    }
    const out = [];
    for (let i = 0; i < str.length; i++) {
      let c = str.charCodeAt(i);
      if (c < 0x80) out.push(c);
      else if (c < 0x800) {
        out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      } else {
        out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
      }
    }
    return out;
  }

  function pickVersion(byteLen) {
    for (let v = 1; v <= 10; v++) {
      const spec = VERSION_SPECS[v];
      const countBits = v <= 9 ? 8 : 16;
      const totalBitsNeeded = 4 + countBits + byteLen * 8;
      if (totalBitsNeeded <= spec.data * 8) return spec;
    }
    throw new Error("QR payload too long (max ~213 bytes)");
  }

  function encodeData(bytes, spec) {
    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };

    // Byte mode indicator = 0100
    pushBits(0b0100, 4);
    pushBits(bytes.length, spec.v <= 9 ? 8 : 16);
    for (const b of bytes) pushBits(b, 8);

    const maxBits = spec.data * 8;
    const termLen = Math.min(4, maxBits - bits.length);
    pushBits(0, termLen);
    while (bits.length % 8 !== 0) bits.push(0);

    const codewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let byte = 0;
      for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i + j];
      codewords.push(byte);
    }

    const padBytes = [0xec, 0x11];
    let p = 0;
    while (codewords.length < spec.data) {
      codewords.push(padBytes[p % 2]);
      p++;
    }

    // Split into blocks and compute RS error correction
    const dataBlocks = [];
    const ecBlocks = [];
    let offset = 0;
    for (const [count, len] of spec.blocks) {
      for (let i = 0; i < count; i++) {
        const slice = codewords.slice(offset, offset + len);
        offset += len;
        dataBlocks.push(slice);
        ecBlocks.push(rsComputeRemainder(slice, spec.ec));
      }
    }

    // Interleave data codewords, then EC codewords
    const finalBytes = [];
    const maxDataLen = Math.max(...dataBlocks.map((b) => b.length));
    for (let i = 0; i < maxDataLen; i++) {
      for (const b of dataBlocks) {
        if (i < b.length) finalBytes.push(b[i]);
      }
    }
    for (let i = 0; i < spec.ec; i++) {
      for (const b of ecBlocks) {
        finalBytes.push(b[i]);
      }
    }
    return finalBytes;
  }

  function formatBits(mask) {
    // EC Level M = 00
    const data = (0b00 << 3) | mask;
    let rem = data << 10;
    for (let i = 14; i >= 10; i--) {
      if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
    }
    return ((data << 10) | rem) ^ 0x5412;
  }

  function versionBits(v) {
    let rem = v << 12;
    for (let i = 17; i >= 12; i--) {
      if ((rem >>> i) & 1) rem ^= 0x1f25 << (i - 12);
    }
    return (v << 12) | rem;
  }

  function buildMatrix(spec, codewords) {
    const size = spec.v * 4 + 17;
    const modules = Array.from({ length: size }, () => new Uint8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

    function setFunc(r, c, dark) {
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      modules[r][c] = dark ? 1 : 0;
      isFunc[r][c] = 1;
    }

    function drawFinder(r, c) {
      for (let dr = -1; dr <= 7; dr++) {
        for (let dc = -1; dc <= 7; dc++) {
          const rr = r + dr;
          const cc = c + dc;
          if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
          const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
          const dark = dist !== 2 && dist !== 4;
          setFunc(rr, cc, dark);
        }
      }
    }

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    // Timing patterns
    for (let i = 8; i < size - 8; i++) {
      setFunc(6, i, i % 2 === 0);
      setFunc(i, 6, i % 2 === 0);
    }

    // Alignment patterns
    const coords = spec.align;
    for (let i = 0; i < coords.length; i++) {
      for (let j = 0; j < coords.length; j++) {
        const cr = coords[i];
        const cc = coords[j];
        // Skip overlaps with finder patterns
        if (
          (cr <= 8 && cc <= 8) ||
          (cr <= 8 && cc >= size - 9) ||
          (cr >= size - 9 && cc <= 8)
        ) {
          continue;
        }
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            const dist = Math.max(Math.abs(dr), Math.abs(dc));
            setFunc(cr + dr, cc + dc, dist !== 1);
          }
        }
      }
    }

    // Reserve format info areas & dark module
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        setFunc(8, i, false);
        setFunc(i, 8, false);
      }
    }
    for (let i = 0; i < 8; i++) {
      setFunc(8, size - 1 - i, false);
    }
    for (let i = 0; i < 7; i++) {
      setFunc(size - 1 - i, 8, false);
    }
    setFunc(size - 8, 8, true);

    // Reserve & draw version info for V >= 7
    if (spec.v >= 7) {
      const vb = versionBits(spec.v);
      for (let i = 0; i < 18; i++) {
        const bit = ((vb >>> i) & 1) === 1;
        const a = Math.floor(i / 3);
        const b = size - 11 + (i % 3);
        setFunc(a, b, bit);
        setFunc(b, a, bit);
      }
    }

    // Place data bits in zigzag pattern
    const totalBits = codewords.length * 8;
    let bitIdx = 0;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        const r = upward ? size - 1 - vert : vert;
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          if (!isFunc[r][c]) {
            let dark = 0;
            if (bitIdx < totalBits) {
              dark = (codewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
              bitIdx++;
            }
            modules[r][c] = dark;
          }
        }
      }
      upward = !upward;
    }

    // Apply best mask (0..7)
    const maskFn = [
      (r, c) => (r + c) % 2 === 0,
      (r, c) => r % 2 === 0,
      (r, c) => c % 3 === 0,
      (r, c) => (r + c) % 3 === 0,
      (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
      (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
      (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
      (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
    ];

    function applyFormat(mat, mask) {
      const fb = formatBits(mask);
      for (let i = 0; i <= 5; i++) mat[8][i] = (fb >>> (14 - i)) & 1;
      mat[8][7] = (fb >>> 8) & 1;
      mat[8][8] = (fb >>> 7) & 1;
      mat[7][8] = (fb >>> 6) & 1;
      for (let i = 9; i < 15; i++) mat[14 - i][8] = (fb >>> (14 - i)) & 1;

      for (let i = 0; i < 8; i++) mat[8][size - 1 - i] = (fb >>> i) & 1;
      for (let i = 0; i < 7; i++) mat[size - 1 - i][8] = (fb >>> (14 - i)) & 1;
      mat[size - 8][8] = 1;
    }

    function penaltyScore(mat) {
      let score = 0;
      // Rule 1: runs of 5+ same color
      for (let r = 0; r < size; r++) {
        let run = 1;
        for (let c = 1; c < size; c++) {
          if (mat[r][c] === mat[r][c - 1]) run++;
          else {
            if (run >= 5) score += 3 + (run - 5);
            run = 1;
          }
        }
        if (run >= 5) score += 3 + (run - 5);
      }
      for (let c = 0; c < size; c++) {
        let run = 1;
        for (let r = 1; r < size; r++) {
          if (mat[r][c] === mat[r - 1][c]) run++;
          else {
            if (run >= 5) score += 3 + (run - 5);
            run = 1;
          }
        }
        if (run >= 5) score += 3 + (run - 5);
      }
      // Rule 2: 2x2 blocks
      for (let r = 0; r < size - 1; r++) {
        for (let c = 0; c < size - 1; c++) {
          const v = mat[r][c];
          if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) {
            score += 3;
          }
        }
      }
      // Rule 4: dark/light balance
      let dark = 0;
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) dark += mat[r][c];
      }
      const pct = (dark * 100) / (size * size);
      score += Math.floor(Math.abs(pct - 50) / 5) * 10;
      return score;
    }

    let bestMat = null;
    let bestScore = Infinity;

    for (let m = 0; m < 8; m++) {
      const candidate = modules.map((row) => new Uint8Array(row));
      const fn = maskFn[m];
      for (let r = 0; r < size; r++) {
        for (let c = 0; c < size; c++) {
          if (!isFunc[r][c] && fn(r, c)) {
            candidate[r][c] ^= 1;
          }
        }
      }
      applyFormat(candidate, m);
      const sc = penaltyScore(candidate);
      if (sc < bestScore) {
        bestScore = sc;
        bestMat = candidate;
      }
    }

    return bestMat;
  }

  function generateMatrix(text) {
    const bytes = utf8Bytes(String(text));
    const spec = pickVersion(bytes.length);
    const codewords = encodeData(bytes, spec);
    return buildMatrix(spec, codewords);
  }

  function toSVG(text, opts) {
    const options = Object.assign({ size: 220, margin: 4, dark: "#1C1715", light: "#FFFFFF" }, opts);
    const mat = generateMatrix(text);
    const n = mat.length;
    const total = n + options.margin * 2;
    let paths = "";
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (mat[r][c]) {
          paths += `M${c + options.margin},${r + options.margin}h1v1h-1z`;
        }
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${options.size}" height="${options.size}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${options.light}"/><path d="${paths}" fill="${options.dark}"/></svg>`;
  }

  function toDataURL(text, opts) {
    const svg = toSVG(text, opts);
    return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  }

  global.SteakhouseQR = { generateMatrix, toSVG, toDataURL };
})(window);
