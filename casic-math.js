// ==========================================
// 1. 乱数・ハッシュ計算 (MD5 / SHA-256 / 64bit Hash)
// ==========================================

function nextRandomFloat01() {
    if (state.rngSeed === null) {
        return Math.random();
    }
    let t = (state.rngSeed + 0x6D2B79F5) | 0;
    state.rngSeed = t;
    t = Math.imul(xor32(t, t >>> 15), t | 1);
    t = (t + Math.imul(xor32(t, t >>> 7), t | 61)) | 0;
    return (xor32(t, t >>> 14) >>> 0) / 4294967296;
}

function computeHash64BigInt(str) {
    const bytes = new TextEncoder().encode(String(str));
    let h = 14695981039346656037n;
    const prime = 1099511628211n;
    const mask64 = 18446744073709551615n;
    for (let i = 0; i < bytes.length; i++) {
        h = xorBig(h, BigInt(bytes[i]));
        h = (h * prime) & mask64;
    }
    h = xorBig(h, h >> 30n);
    h = (h * 13787848793156543929n) & mask64;
    h = xorBig(h, h >> 27n);
    h = (h * 10723151780598845931n) & mask64;
    h = xorBig(h, h >> 31n);
    return h;
}

function hashRandomFloat01(str) {
    const h = computeHash64BigInt(str);
    const top53 = Number(h >> 11n);
    return top53 / 9007199254740992;
}

function computeMd5Hex(str) {
    const bytes = new TextEncoder().encode(String(str));
    const bitLen = bytes.length * 8;
    const padLen = (((bytes.length + 8) >>> 6) + 1) << 6;
    const buf = new Uint8Array(padLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(padLen - 8, bitLen >>> 0, true);
    view.setUint32(padLen - 4, Math.floor(bitLen / 4294967296) >>> 0, true);

    const K = new Uint32Array(64);
    for (let i = 0; i < 64; i++) {
        K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
    }
    const S = [
        7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
        5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20,
        4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
        6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
    ];

    let a0 = 0x67452301;
    let b0 = 0xefcdab89;
    let c0 = 0x98badcfe;
    let d0 = 0x10325476;

    for (let offset = 0; offset < padLen; offset += 64) {
        let A = a0, B = b0, C = c0, D = d0;
        for (let i = 0; i < 64; i++) {
            let F = 0, g = 0;
            if (i < 16) {
                F = (B & C) | (~B & D);
                g = i;
            } else if (i < 32) {
                F = (D & B) | (~D & C);
                g = (5 * i + 1) % 16;
            } else if (i < 48) {
                F = xor32(xor32(B, C), D);
                g = (3 * i + 5) % 16;
            } else {
                F = xor32(C, B | ~D);
                g = (7 * i) % 16;
            }
            const M = view.getUint32(offset + g * 4, true);
            F = (F + A + K[i] + M) | 0;
            A = D;
            D = C;
            C = B;
            const rotated = (F << S[i]) | (F >>> (32 - S[i]));
            B = (B + rotated) | 0;
        }
        a0 = (a0 + A) | 0;
        b0 = (b0 + B) | 0;
        c0 = (c0 + C) | 0;
        d0 = (d0 + D) | 0;
    }

    const outBuf = new ArrayBuffer(16);
    const outView = new DataView(outBuf);
    outView.setUint32(0, a0, true);
    outView.setUint32(4, b0, true);
    outView.setUint32(8, c0, true);
    outView.setUint32(12, d0, true);
    const outBytes = new Uint8Array(outBuf);
    let hex = '';
    for (let i = 0; i < 16; i++) {
        hex += outBytes[i].toString(16).padStart(2, '0');
    }
    return hex;
}

function computeSha256Hex(str) {
    const bytes = new TextEncoder().encode(String(str));
    const bitLen = bytes.length * 8;
    const padLen = (((bytes.length + 8) >>> 6) + 1) << 6;
    const buf = new Uint8Array(padLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(padLen - 8, Math.floor(bitLen / 4294967296) >>> 0, false);
    view.setUint32(padLen - 4, bitLen >>> 0, false);

    const K = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];

    const H = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
        0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
    ];

    function rotr(n, x) {
        return (x >>> n) | (x << (32 - n));
    }

    const W = new Uint32Array(64);

    for (let offset = 0; offset < padLen; offset += 64) {
        for (let i = 0; i < 16; i++) {
            W[i] = view.getUint32(offset + i * 4, false);
        }
        for (let i = 16; i < 64; i++) {
            const s0 = xor32(xor32(rotr(7, W[i - 15]), rotr(18, W[i - 15])), W[i - 15] >>> 3);
            const s1 = xor32(xor32(rotr(17, W[i - 2]), rotr(19, W[i - 2])), W[i - 2] >>> 10);
            W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
        }

        let a = H[0], b = H[1], c = H[2], d = H[3];
        let e = H[4], f = H[5], g = H[6], h = H[7];

        for (let i = 0; i < 64; i++) {
            const S1 = xor32(xor32(rotr(6, e), rotr(11, e)), rotr(25, e));
            const ch = xor32(e & f, ~e & g);
            const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
            const S0 = xor32(xor32(rotr(2, a), rotr(13, a)), rotr(22, a));
            const maj = xor32(xor32(a & b, a & c), b & c);
            const temp2 = (S0 + maj) >>> 0;

            h = g;
            g = f;
            f = e;
            e = (d + temp1) >>> 0;
            d = c;
            c = b;
            b = a;
            a = (temp1 + temp2) >>> 0;
        }

        H[0] = (H[0] + a) >>> 0;
        H[1] = (H[1] + b) >>> 0;
        H[2] = (H[2] + c) >>> 0;
        H[3] = (H[3] + d) >>> 0;
        H[4] = (H[4] + e) >>> 0;
        H[5] = (H[5] + f) >>> 0;
        H[6] = (H[6] + g) >>> 0;
        H[7] = (H[7] + h) >>> 0;
    }

    let hex = '';
    for (let i = 0; i < 8; i++) {
        hex += H[i].toString(16).padStart(8, '0');
    }
    return hex;
}

// ==========================================
// 1.5 高精度小数 (quad: 10^40 固定小数点 BigInt) 演算基盤 & 55桁超越関数
// ==========================================

const QUAD_DECIMALS = 40;
const QUAD_SCALE = 10000000000000000000000000000000000000000n; // 10^40
const QUAD_W_DEC = 55;
const QUAD_W_SCALE = 10n ** 55n;
const QUAD_W_EXTRA = 10n ** 15n;
const QUAD_W_BITLEN = QUAD_W_SCALE.toString(2).length;

let _quadConstsCache = null;

function quadWorkMul(a, b) {
    const neg = (a < 0n) !== (b < 0n);
    const absA = a < 0n ? -a : a;
    const absB = b < 0n ? -b : b;
    const q = (absA * absB + (QUAD_W_SCALE >> 1n)) / QUAD_W_SCALE;
    return neg ? -q : q;
}

function quadWorkDiv(a, b) {
    if (b === 0n) throw new Error('0による除算です');
    const neg = (a < 0n) !== (b < 0n);
    const absA = a < 0n ? -a : a;
    const absB = b < 0n ? -b : b;
    const q = (absA * QUAD_W_SCALE + (absB >> 1n)) / absB;
    return neg ? -q : q;
}

function quadFromWork(w) {
    const neg = w < 0n;
    const absW = neg ? -w : w;
    const q = (absW + (QUAD_W_EXTRA >> 1n)) / QUAD_W_EXTRA;
    return neg ? -q : q;
}

function bigIntISqrt(n) {
    if (n < 0n) throw new Error('負の数の平方根は計算できません');
    if (n < 2n) return n;
    let x = 1n << (BigInt(n.toString(2).length + 1) >> 1n);
    while (true) {
        const y = (x + n / x) >> 1n;
        if (y >= x) return x;
        x = y;
    }
}

function quadWorkSqrt(aW) {
    if (aW < 0n) throw new Error('sqrt関数に負の数は指定できません');
    if (aW === 0n) return 0n;
    const target = aW * QUAD_W_SCALE;
    const r = bigIntISqrt(target);
    return (r * (r + 1n) < target) ? (r + 1n) : r;
}

function _quadWorkAtanInv(invK) {
    const inv2 = invK * invK;
    let term = QUAD_W_SCALE / invK;
    let sum = term;
    let sign = -1n;
    for (let n = 3n; ; n += 2n) {
        term = term / inv2;
        if (term === 0n) break;
        const add = term / n;
        if (add === 0n) break;
        sum += sign * add;
        sign = -sign;
    }
    return sum;
}

function _quadWorkAtanhInv(invK) {
    const inv2 = invK * invK;
    let term = QUAD_W_SCALE / invK;
    let sum = term;
    for (let n = 3n; ; n += 2n) {
        term = term / inv2;
        if (term === 0n) break;
        const add = term / n;
        if (add === 0n) break;
        sum += add;
    }
    return sum;
}

function getQuadConsts() {
    if (_quadConstsCache) return _quadConstsCache;
    // Machin の公式: pi = 16*atan(1/5) - 4*atan(1/239)
    const piW = 16n * _quadWorkAtanInv(5n) - 4n * _quadWorkAtanInv(239n);
    // ln(2) = 2*atanh(1/3), ln(5/4) = 2*atanh(1/9), ln(10) = 3*ln(2) + ln(5/4)
    const ln2W = 2n * _quadWorkAtanhInv(3n);
    const ln10W = 3n * ln2W + 2n * _quadWorkAtanhInv(9n);
    _quadConstsCache = { piW: piW, ln2W: ln2W, ln10W: ln10W };
    return _quadConstsCache;
}

function quadWorkLn(xW) {
    if (xW <= 0n) throw new Error('対数の真数には正の数を指定してください');
    const { ln2W } = getQuadConsts();
    const hiBound = (QUAD_W_SCALE * 3n) >> 1n; // 1.5
    const loBound = (QUAD_W_SCALE * 3n) >> 2n; // 0.75

    let k = 0n;
    let m = xW;
    const bLen = m.toString(2).length;
    if (bLen > QUAD_W_BITLEN + 1) {
        const sh = BigInt(bLen - QUAD_W_BITLEN);
        m = (m + (1n << (sh - 1n))) >> sh;
        k += sh;
    } else if (bLen < QUAD_W_BITLEN - 1) {
        const sh = BigInt(QUAD_W_BITLEN - bLen);
        m = m << sh;
        k -= sh;
    }
    while (m >= hiBound) { m = (m + 1n) >> 1n; k += 1n; }
    while (m < loBound) { m = m << 1n; k -= 1n; }

    const t = quadWorkDiv(m - QUAD_W_SCALE, m + QUAD_W_SCALE);
    const t2 = quadWorkMul(t, t);
    let term = t;
    let sum = t;
    for (let n = 3n; ; n += 2n) {
        term = quadWorkMul(term, t2);
        if (term === 0n) break;
        const add = term / n;
        if (add === 0n) break;
        sum += add;
    }
    return 2n * sum + k * ln2W;
}

function quadWorkExp(xW) {
    if (xW === 0n) return QUAD_W_SCALE;
    const { ln2W } = getQuadConsts();
    const halfLn2 = ln2W >> 1n;
    const kBig = (xW >= 0n ? (xW + halfLn2) : (xW - halfLn2)) / ln2W;
    if (kBig < -200n) return 0n;
    if (kBig > 100000n) throw new Error('指数計算の結果が大きすぎます');

    const r = xW - kBig * ln2W;
    const u = r >> 8n; // 2^8 = 256 で縮小し超高速収束
    let term = QUAD_W_SCALE;
    let sum = QUAD_W_SCALE;
    for (let n = 1n; ; n += 1n) {
        term = quadWorkMul(term, u) / n;
        if (term === 0n) break;
        sum += term;
    }
    let res = sum;
    for (let i = 0; i < 8; i++) {
        res = quadWorkMul(res, res);
    }
    if (kBig > 0n) return res << kBig;
    if (kBig < 0n) {
        const sh = -kBig;
        return (res + (1n << (sh - 1n))) >> sh;
    }
    return res;
}

function quadWorkSinCosRad(rW) {
    const r2 = quadWorkMul(rW, rW);
    // sin(r)
    let sTerm = rW;
    let sSum = rW;
    for (let n = 2n; ; n += 2n) {
        sTerm = -quadWorkMul(sTerm, r2) / (n * (n + 1n));
        if (sTerm === 0n) break;
        sSum += sTerm;
    }
    // cos(r)
    let cTerm = QUAD_W_SCALE;
    let cSum = QUAD_W_SCALE;
    for (let n = 1n; ; n += 2n) {
        cTerm = -quadWorkMul(cTerm, r2) / (n * (n + 1n));
        if (cTerm === 0n) break;
        cSum += cTerm;
    }
    return { sinW: sSum, cosW: cSum };
}

function quadSinCosDegScaled(degQ) {
    const FULL = 360n * QUAD_SCALE;
    const D90 = 90n * QUAD_SCALE;
    const D180 = 180n * QUAD_SCALE;
    const D270 = 270n * QUAD_SCALE;
    const D45 = 45n * QUAD_SCALE;

    let d = ((degQ % FULL) + FULL) % FULL;
    if (d === 0n) return { sinQ: 0n, cosQ: QUAD_SCALE };
    if (d === D90) return { sinQ: QUAD_SCALE, cosQ: 0n };
    if (d === D180) return { sinQ: 0n, cosQ: -QUAD_SCALE };
    if (d === D270) return { sinQ: -QUAD_SCALE, cosQ: 0n };

    let sinSign = 1n;
    let cosSign = 1n;
    if (d > D270) {
        d = FULL - d;
        sinSign = -1n;
    } else if (d > D180) {
        d = d - D180;
        sinSign = -1n;
        cosSign = -1n;
    } else if (d > D90) {
        d = D180 - d;
        cosSign = -1n;
    }

    let swap = false;
    if (d > D45) {
        d = D90 - d;
        swap = true;
    }

    const { piW } = getQuadConsts();
    const rW = quadWorkDiv(quadWorkMul(d * QUAD_W_EXTRA, piW), 180n * QUAD_W_SCALE);
    const sc = quadWorkSinCosRad(rW);
    const sW = swap ? sc.cosW : sc.sinW;
    const cW = swap ? sc.sinW : sc.cosW;
    return {
        sinQ: sinSign * quadFromWork(sW),
        cosQ: cosSign * quadFromWork(cW)
    };
}

function quadTanDegScaled(degQ) {
    const FULL = 180n * QUAD_SCALE;
    const D45 = 45n * QUAD_SCALE;
    const D90 = 90n * QUAD_SCALE;
    const D135 = 135n * QUAD_SCALE;
    const d = ((degQ % FULL) + FULL) % FULL;
    if (d === 0n) return '0q';
    if (d === D45) return '1q';
    if (d === D135) return '-1q';
    if (d === D90) return 'inf';
    const sc = quadSinCosDegScaled(degQ);
    return formatQuadStorage(quadDivScaled(sc.sinQ, sc.cosQ));
}

function quadAtan2DegScaled(xQ, yQ) {
    if (xQ === 0n && yQ === 0n) return 0n;
    const D45 = 45n * QUAD_SCALE;
    const D90 = 90n * QUAD_SCALE;
    const D135 = 135n * QUAD_SCALE;
    const D180 = 180n * QUAD_SCALE;

    if (yQ === 0n) return xQ > 0n ? 0n : D180;
    if (xQ === 0n) return yQ > 0n ? D90 : -D90;

    const absX = xQ < 0n ? -xQ : xQ;
    const absY = yQ < 0n ? -yQ : yQ;

    let degAbsQ;
    if (absX === absY) {
        degAbsQ = D45;
    } else {
        const swap = absY > absX;
        const num = (swap ? absX : absY) * QUAD_W_EXTRA;
        const den = (swap ? absY : absX) * QUAD_W_EXTRA;
        let t = quadWorkDiv(num, den);
        // 半角公式を4回適用して |t| < 0.05 に縮小
        for (let i = 0; i < 4; i++) {
            const root = quadWorkSqrt(QUAD_W_SCALE + quadWorkMul(t, t));
            t = quadWorkDiv(t, QUAD_W_SCALE + root);
        }
        const t2 = quadWorkMul(t, t);
        let term = t;
        let sum = t;
        let sign = -1n;
        for (let n = 3n; ; n += 2n) {
            term = quadWorkMul(term, t2);
            if (term === 0n) break;
            const add = term / n;
            if (add === 0n) break;
            sum += sign * add;
            sign = -sign;
        }
        const radW = sum << 4n;
        const { piW } = getQuadConsts();
        let degW = quadWorkDiv(radW * 180n, piW);
        if (swap) degW = 90n * QUAD_W_SCALE - degW;
        degAbsQ = quadFromWork(degW);
    }

    if (xQ > 0n) return yQ > 0n ? degAbsQ : -degAbsQ;
    const res = D180 - degAbsQ;
    return yQ > 0n ? res : -res;
}

function toCasicQuad(v) {
    if (typeof v === 'bigint') return v * QUAD_SCALE;
    if (typeof v === 'number') {
        if (!Number.isFinite(v) || v === 0) return 0n;
        if (Number.isSafeInteger(v)) return BigInt(v) * QUAD_SCALE;
        return toCasicQuad(numToPlainString(v));
    }
    if (v === '' || v === '0' || v === false || v === null || v === undefined) return 0n;
    if (v === '1' || v === true) return QUAD_SCALE;
    if (Array.isArray(v) || isPlainDictObject(v)) return 0n;

    let s = cleanText(v);
    if (s === '' || s === '0') return 0n;
    if (s === '1') return QUAD_SCALE;
    const lower = s.toLowerCase();
    if (lower === 'true') return QUAD_SCALE;
    if (lower === 'false') return 0n;
    if (isBigIntString(s)) return BigInt(s.slice(0, -1)) * QUAD_SCALE;
    if (isQuadString(s)) s = s.slice(0, -1);
    if (/[eE]/.test(s)) s = expandScientificNumberStr(s);
    if (!isIntString(s) && !isFloatString(s)) return 0n;

    let neg = false;
    if (s[0] === '-') { neg = true; s = s.slice(1); }
    else if (s[0] === '+') { s = s.slice(1); }

    const parts = s.split('.');
    const intStr = parts[0] || '0';
    let decStr = parts.length > 1 ? parts[1] : '';
    let carry = 0n;
    if (decStr.length > QUAD_DECIMALS) {
        if (decStr.charCodeAt(QUAD_DECIMALS) >= 53) carry = 1n;
        decStr = decStr.slice(0, QUAD_DECIMALS);
    } else if (decStr.length < QUAD_DECIMALS) {
        decStr = decStr.padEnd(QUAD_DECIMALS, '0');
    }
    const scaled = BigInt(intStr) * QUAD_SCALE + BigInt(decStr) + carry;
    return neg ? -scaled : scaled;
}

function formatQuadStorage(scaledBig) {
    if (scaledBig === 0n) return '0q';
    const neg = scaledBig < 0n;
    const absVal = neg ? -scaledBig : scaledBig;
    const intPart = (absVal / QUAD_SCALE).toString();
    const fracRaw = (absVal % QUAD_SCALE).toString().padStart(QUAD_DECIMALS, '0');
    const fracTrim = fracRaw.replace(/0+$/, '');
    const sign = neg ? '-' : '';
    return fracTrim === '' ? (sign + intPart + 'q') : (sign + intPart + '.' + fracTrim + 'q');
}

function quadMulScaled(aQ, bQ) {
    const neg = (aQ < 0n) !== (bQ < 0n);
    const absA = aQ < 0n ? -aQ : aQ;
    const absB = bQ < 0n ? -bQ : bQ;
    const prod = absA * absB;
    const q = (prod + (QUAD_SCALE >> 1n)) / QUAD_SCALE;
    return neg ? -q : q;
}

function quadDivScaled(aQ, bQ) {
    if (bQ === 0n) throw new Error('0による除算です');
    const neg = (aQ < 0n) !== (bQ < 0n);
    const absA = aQ < 0n ? -aQ : aQ;
    const absB = bQ < 0n ? -bQ : bQ;
    const num = absA * QUAD_SCALE;
    const q = (num + (absB >> 1n)) / absB;
    return neg ? -q : q;
}

function quadSqrtScaled(aQ) {
    if (aQ < 0n) throw new Error('sqrt関数に負の数は指定できません');
    if (aQ === 0n) return 0n;
    const target = aQ * QUAD_SCALE;
    const r = bigIntISqrt(target);
    return (r * (r + 1n) < target) ? (r + 1n) : r;
}

function quadHypotScaled(dxQ, dyQ) {
    const sumSq = dxQ * dxQ + dyQ * dyQ;
    if (sumSq === 0n) return 0n;
    const r = bigIntISqrt(sumSq);
    return (r * (r + 1n) < sumSq) ? (r + 1n) : r;
}

function quadLnScaled(aQ) {
    return quadFromWork(quadWorkLn(aQ * QUAD_W_EXTRA));
}

function quadLog2Scaled(aQ) {
    const { ln2W } = getQuadConsts();
    return quadFromWork(quadWorkDiv(quadWorkLn(aQ * QUAD_W_EXTRA), ln2W));
}

function quadLog10Scaled(aQ) {
    const { ln10W } = getQuadConsts();
    return quadFromWork(quadWorkDiv(quadWorkLn(aQ * QUAD_W_EXTRA), ln10W));
}

function quadLogBaseScaled(aQ, baseQ) {
    return quadFromWork(quadWorkDiv(quadWorkLn(aQ * QUAD_W_EXTRA), quadWorkLn(baseQ * QUAD_W_EXTRA)));
}

function quadPowScaled(baseQ, expVal) {
    const expQ = toCasicQuad(expVal);
    if (expQ === 0n) return QUAD_SCALE;
    if (expQ % QUAD_SCALE === 0n) {
        let e = expQ / QUAD_SCALE;
        const negExp = e < 0n;
        if (negExp) e = -e;
        let res = QUAD_W_SCALE;
        let b = baseQ * QUAD_W_EXTRA;
        while (e > 0n) {
            if ((e & 1n) === 1n) res = quadWorkMul(res, b);
            e >>= 1n;
            if (e > 0n) b = quadWorkMul(b, b);
        }
        return quadFromWork(negExp ? quadWorkDiv(QUAD_W_SCALE, res) : res);
    }
    if (baseQ === 0n) {
        if (expQ > 0n) return 0n;
        throw new Error('0の負数乗は計算できません');
    }
    if (baseQ > 0n) {
        const lnW = quadWorkLn(baseQ * QUAD_W_EXTRA);
        const prodW = quadWorkMul(expQ * QUAD_W_EXTRA, lnW);
        return quadFromWork(quadWorkExp(prodW));
    }
    throw new Error('負の数の非整数乗は計算できません');
}

// ==========================================
// 2. 数値解釈（プリミティブ直接計算）・型昇格・四則演算・比較・ソート比較
// 型の強さ: 高精度小数(4) > 小数(3) > BigInt(2) > Number(1)
// ==========================================

function getCasicNumRank(v) {
    if (typeof v === 'number') return Number.isInteger(v) ? 1 : 3;
    if (typeof v !== 'string') return 1;
    const s = cleanText(v);
    if (s === '' || s === '0' || s === '1') return 1;
    if (isQuadString(s)) return 4;
    if (isFloatString(s) || isInfinityString(s)) return 3;
    if (isBigIntString(s)) return 2;
    return 1;
}

function promoteValueToRank(val, targetRank) {
    const curRank = getCasicNumRank(val);
    if (curRank >= targetRank) {
        if (curRank === 4 && typeof val === 'string') return formatQuadStorage(toCasicQuad(val));
        return val;
    }
    if (targetRank === 4) return formatQuadStorage(toCasicQuad(val));
    if (targetRank === 3) return formatFloatStorage(toCasicNum(val));
    if (targetRank === 2) return toCasicBig(val).toString() + 'n';
    return val;
}

function toCasicNum(v) {
    if (typeof v === 'number') return v;
    if (v === '' || v === '0' || v === false) return 0;
    if (v === '1' || v === true) return 1;
    if (Array.isArray(v) || isPlainDictObject(v)) return 0;
    const s = cleanText(v);
    if (s === '' || s === '0') return 0;
    if (s === '1') return 1;
    if (isIntString(s) || isFloatString(s)) return Number(s);
    if (isBigIntString(s)) return Number(BigInt(s.slice(0, -1)));
    if (isQuadString(s)) return Number(s.slice(0, -1));
    const lower = s.toLowerCase();
    if (lower === 'true') return 1;
    if (lower === 'false') return 0;
    if (isInfinityString(s)) return s.startsWith('-') ? -Infinity : Infinity;
    return 0;
}

function toCasicBig(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? BigInt(Math.trunc(v)) : 0n;
    if (v === '' || v === '0' || v === false) return 0n;
    if (v === '1' || v === true) return 1n;
    if (Array.isArray(v) || isPlainDictObject(v)) return 0n;
    const s = cleanText(v);
    if (s === '' || s === '0') return 0n;
    if (s === '1') return 1n;
    if (isIntString(s)) return BigInt(s);
    if (isBigIntString(s)) return BigInt(s.slice(0, -1));
    if (isQuadString(s)) return toCasicQuad(s) / QUAD_SCALE;
    if (isFloatString(s)) {
        const f = Number(s);
        return Number.isFinite(f) ? BigInt(Math.trunc(f)) : 0n;
    }
    if (s.toLowerCase() === 'true') return 1n;
    return 0n;
}

const PARSED_ZERO_INVALID = { kind: 'int', rank: 1, num: 0, big: 0n, isValidNum: false };
const PARSED_ZERO_VALID = { kind: 'int', rank: 1, num: 0, big: 0n, isValidNum: true };
const PARSED_ONE_VALID = { kind: 'int', rank: 1, num: 1, big: 1n, isValidNum: true };

function parseCasicNumber(rawVal) {
    if (typeof rawVal === 'number') {
        if (rawVal === 0) return PARSED_ZERO_VALID;
        if (rawVal === 1) return PARSED_ONE_VALID;
        if (Number.isInteger(rawVal)) {
            return { kind: 'int', rank: 1, num: rawVal, big: BigInt(rawVal), isValidNum: true };
        }
        return { kind: 'float', rank: 3, num: rawVal, big: Number.isFinite(rawVal) ? BigInt(Math.trunc(rawVal)) : 0n, isValidNum: true };
    }
    if (rawVal === '0') return PARSED_ZERO_VALID;
    if (rawVal === '1') return PARSED_ONE_VALID;
    if (rawVal === '' || Array.isArray(rawVal) || isPlainDictObject(rawVal)) {
        return PARSED_ZERO_INVALID;
    }
    const s = cleanText(rawVal);
    if (s === '') return PARSED_ZERO_INVALID;
    if (s === '0') return PARSED_ZERO_VALID;
    if (s === '1') return PARSED_ONE_VALID;
    if (isIntString(s)) {
        const n = Number(s);
        return { kind: 'int', rank: 1, num: n, big: s.length > 15 ? BigInt(s) : BigInt(Math.trunc(n)), isValidNum: true };
    }
    if (isFloatString(s)) {
        const f = Number(s);
        return { kind: 'float', rank: 3, num: f, big: Number.isFinite(f) ? BigInt(Math.trunc(f)) : 0n, isValidNum: true };
    }
    if (isBigIntString(s)) {
        const b = BigInt(s.slice(0, -1));
        return { kind: 'bigint', rank: 2, num: Number(b), big: b, isValidNum: true };
    }
    if (isQuadString(s)) {
        const q = toCasicQuad(s);
        return { kind: 'quad', rank: 4, num: Number(s.slice(0, -1)), big: q / QUAD_SCALE, quad: q, isValidNum: true };
    }
    const lower = s.toLowerCase();
    if (lower === 'true') return PARSED_ONE_VALID;
    if (lower === 'false') return PARSED_ZERO_VALID;
    if (isInfinityString(s)) {
        const isNeg = s.startsWith('-');
        return { kind: 'float', rank: 3, num: isNeg ? -Infinity : Infinity, big: 0n, isValidNum: true };
    }
    return PARSED_ZERO_INVALID;
}

function isCasicTruthy(val) {
    if (typeof val === 'number') return val !== 0;
    if (val === '0' || val === '' || val === false) return false;
    if (val === '1' || val === true) return true;
    if (typeof val === 'string') {
        const s = cleanText(val);
        if (isBigIntString(s)) return BigInt(s.slice(0, -1)) !== 0n;
        if (isQuadString(s)) return toCasicQuad(s) !== 0n;
        return toCasicNum(s) !== 0;
    }
    return false;
}

function bigIntPow(base, exp) {
    if (exp < 0n) return 0n;
    let result = 1n;
    let b = base;
    let e = exp;
    while (e > 0n) {
        if ((e & 1n) === 1n) result *= b;
        b *= b;
        e >>= 1n;
    }
    return result;
}

function bigIntModPow(base, exp, mod) {
    if (mod === 0n) throw new Error('0による剰余です');
    const m = mod < 0n ? -mod : mod;
    if (m === 1n) return 0n;
    if (exp < 0n) return 0n;
    let result = 1n;
    let b = ((base % m) + m) % m;
    let e = exp;
    while (e > 0n) {
        if ((e & 1n) === 1n) result = (result * b) % m;
        b = (b * b) % m;
        e >>= 1n;
    }
    return result;
}

function bigIntGcd(a, b) {
    let x = a < 0n ? -a : a;
    let y = b < 0n ? -b : b;
    while (y !== 0n) {
        const t = x % y;
        x = y;
        y = t;
    }
    return x;
}

function bigIntLcm(a, b) {
    if (a === 0n || b === 0n) return 0n;
    const x = a < 0n ? -a : a;
    const y = b < 0n ? -b : b;
    return (x / bigIntGcd(x, y)) * y;
}

function applyBigIntDivRound(val, unit, mode) {
    if (unit <= 1n) return val;
    const rem = val % unit;
    if (rem === 0n) return val;
    const q = val / unit;
    if (mode === 'trunc') return q * unit;
    if (mode === 'floor') return val < 0n ? (q - 1n) * unit : q * unit;
    if (mode === 'ceil') return val > 0n ? (q + 1n) * unit : q * unit;
    const absRem = rem < 0n ? -rem : rem;
    if (absRem * 2n >= unit) {
        return (val < 0n ? (q - 1n) : (q + 1n)) * unit;
    }
    return q * unit;
}

function applyRoundingFunction(mode, n1Val, n2Val) {
    const rank = getCasicNumRank(n1Val);
    const n2 = (n2Val === undefined || n2Val === null || cleanText(n2Val) === '')
        ? 0
        : Math.trunc(toCasicNum(n2Val));

    // 高精度小数 (quad) の丸め
    if (rank === 4) {
        const q = toCasicQuad(n1Val);
        const shiftExp = QUAD_DECIMALS + n2;
        if (shiftExp <= 0) return formatQuadStorage(q);
        const unit = 10n ** BigInt(shiftExp);
        const rounded = applyBigIntDivRound(q, unit, mode);
        return formatQuadStorage(rounded);
    }

    // BigInt の丸め
    if (rank === 2) {
        const b = toCasicBig(n1Val);
        if (n2 <= 0) return b.toString() + 'n';
        const unit = 10n ** BigInt(n2);
        return applyBigIntDivRound(b, unit, mode).toString() + 'n';
    }

    const x = toCasicNum(n1Val);
    if (!Number.isFinite(x)) return formatFloatStorage(x);

    const factor = Math.pow(10, -n2);
    const scaled = x * factor;
    const cleanScaled = Number(scaled.toPrecision(14));

    let roundedScaled = 0;
    if (mode === 'round') {
        roundedScaled = (cleanScaled < 0) ? -Math.round(-cleanScaled) : Math.round(cleanScaled);
    } else if (mode === 'floor') {
        roundedScaled = Math.floor(cleanScaled);
    } else if (mode === 'ceil') {
        roundedScaled = Math.ceil(cleanScaled);
    } else if (mode === 'trunc') {
        roundedScaled = Math.trunc(cleanScaled);
    }

    if (n2 >= 0) {
        const resInt = Math.round(roundedScaled / factor);
        if (Object.is(resInt, -0) || resInt === 0) return 0;
        return Number.isSafeInteger(resInt) ? resInt : numToPlainString(resInt);
    } else {
        const digits = Math.min(20, -n2);
        const resFloat = Number((roundedScaled / factor).toFixed(digits));
        if (Object.is(resFloat, -0) || resFloat === 0) return '0';
        return numToPlainString(resFloat);
    }
}

function convertBaseCasic(n1Raw, fromRadix, toRadix) {
    const rFrom = Math.trunc(fromRadix);
    const rTo = Math.trunc(toRadix);
    if (rFrom < 2 || rFrom > 36 || rTo < 2 || rTo > 36) {
        throw new Error('base関数の基数には 2〜36 の整数を指定してください');
    }

    let str = cleanText(toDisplayString(n1Raw)).toUpperCase();
    if (str === '') return "0";

    let isNeg = false;
    if (str[0] === '-') {
        isNeg = true;
        str = str.slice(1);
    } else if (str[0] === '+') {
        str = str.slice(1);
    }

    const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    let val = 0n;
    const bigFrom = BigInt(rFrom);

    for (let i = 0; i < str.length; i++) {
        const idx = digits.indexOf(str[i]);
        if (idx === -1 || idx >= rFrom) {
            throw new Error('base関数: "' + str + '" は ' + rFrom + ' 進数として無効な文字を含んでいます');
        }
        val = val * bigFrom + BigInt(idx);
    }

    if (val === 0n) return "0";

    const bigTo = BigInt(rTo);
    let out = '';
    while (val > 0n) {
        const rem = Number(val % bigTo);
        out = digits[rem] + out;
        val = val / bigTo;
    }
    return isNeg ? ('-' + out) : out;
}

function applyNumericBinaryOp(l, r, op) {
    // 高速パス: 両方とも JS の number 型（安全な整数）の場合、パースなしで直接計算
    if (typeof l === 'number' && typeof r === 'number') {
        if (op === '+') { const res = l + r; return Number.isSafeInteger(res) ? res : numToPlainString(res); }
        if (op === '-') { const res = l - r; return Number.isSafeInteger(res) ? res : numToPlainString(res); }
        if (op === '*') { const res = l * r; return Number.isSafeInteger(res) ? res : numToPlainString(res); }
        if (op === '/') {
            if (r === 0) throw new Error('0による除算です');
            return Math.trunc(l / r);
        }
        if (op === '%') {
            if (r === 0) throw new Error('0による剰余です');
            const absB = Math.abs(r);
            return ((l % absB) + absB) % absB;
        }
        if (op === '/.') {
            if (r === 0) throw new Error('0による除算です');
            return formatFloatStorage(l / r);
        }
        if (op === '^') {
            const p = Math.pow(l, r);
            if (r < 0) return formatFloatStorage(p);
            const tr = Math.trunc(p);
            return Number.isSafeInteger(tr) ? tr : numToPlainString(tr);
        }
        if (op === '<<') {
            const res = Number(BigInt(l) << BigInt(r));
            return Number.isSafeInteger(res) ? res : numToPlainString(res);
        }
        if (op === '>>') {
            const res = Number(BigInt(l) >> BigInt(r));
            return Number.isSafeInteger(res) ? res : numToPlainString(res);
        }
    }

    const lr = getCasicNumRank(l);
    const rr = getCasicNumRank(r);
    const maxRank = lr > rr ? lr : rr;

    // 高精度小数 (rank 4) を含む場合は /. を含めすべて高精度小数で計算
    if (maxRank === 4) {
        if (op === '<<' || op === '>>') {
            const lb = toCasicBig(l);
            const rb = toCasicBig(r);
            const resBig = (op === '<<') ? (lb << rb) : (lb >> rb);
            return formatQuadStorage(resBig * QUAD_SCALE);
        }
        const aQ = toCasicQuad(l);
        const bQ = toCasicQuad(r);
        if (op === '+') return formatQuadStorage(aQ + bQ);
        if (op === '-') return formatQuadStorage(aQ - bQ);
        if (op === '*') return formatQuadStorage(quadMulScaled(aQ, bQ));
        if (op === '/.') return formatQuadStorage(quadDivScaled(aQ, bQ));
        if (op === '/') {
            if (bQ === 0n) throw new Error('0による除算です');
            return formatQuadStorage((aQ / bQ) * QUAD_SCALE);
        }
        if (op === '%') {
            if (bQ === 0n) throw new Error('0による剰余です');
            const absB = bQ < 0n ? -bQ : bQ;
            return formatQuadStorage(((aQ % absB) + absB) % absB);
        }
        if (op === '^') {
            return formatQuadStorage(quadPowScaled(aQ, r));
        }
    }

    if (op === '/.') {
        const rn = toCasicNum(r);
        if (rn === 0) throw new Error('0による除算です');
        return formatFloatStorage(toCasicNum(l) / rn);
    }

    if (op === '<<' || op === '>>') {
        const lb = toCasicBig(l);
        const rb = toCasicBig(r);
        const resBig = (op === '<<') ? (lb << rb) : (lb >> rb);
        if (lr === 2 || rr === 2) {
            return resBig.toString() + 'n';
        }
        const numRes = Number(resBig);
        return Number.isSafeInteger(numRes) ? numRes : numToPlainString(numRes);
    }

    if (op === '/') {
        if (maxRank === 2) {
            const rb = toCasicBig(r);
            if (rb === 0n) throw new Error('0による除算です');
            return (toCasicBig(l) / rb).toString() + 'n';
        }
        const rn = toCasicNum(r);
        if (rn === 0) throw new Error('0による除算です');
        const q = toCasicNum(l) / rn;
        if (!Number.isFinite(q)) return formatFloatStorage(q);
        const tr = Math.trunc(q);
        return Number.isSafeInteger(tr) ? tr : numToPlainString(tr);
    }

    if (maxRank === 3) {
        const a = toCasicNum(l);
        const b = toCasicNum(r);
        if (op === '+') return formatFloatStorage(a + b);
        if (op === '-') return formatFloatStorage(a - b);
        if (op === '*') return formatFloatStorage(a * b);
        if (op === '^') return formatFloatStorage(Math.pow(a, b));
        if (op === '%') {
            if (b === 0) throw new Error('0による剰余です');
            const absB = Math.abs(b);
            return formatFloatStorage(((a % absB) + absB) % absB);
        }
    }

    if (maxRank === 2) {
        const a = toCasicBig(l);
        const b = toCasicBig(r);
        if (op === '+') return (a + b).toString() + 'n';
        if (op === '-') return (a - b).toString() + 'n';
        if (op === '*') return (a * b).toString() + 'n';
        if (op === '^') return bigIntPow(a, b).toString() + 'n';
        if (op === '%') {
            if (b === 0n) throw new Error('0による剰余です');
            const absB = b < 0n ? -b : b;
            return (((a % absB) + absB) % absB).toString() + 'n';
        }
    }

    const a = toCasicNum(l);
    const b = toCasicNum(r);
    if (op === '+') { const res = a + b; return Number.isSafeInteger(res) ? res : numToPlainString(res); }
    if (op === '-') { const res = a - b; return Number.isSafeInteger(res) ? res : numToPlainString(res); }
    if (op === '*') { const res = a * b; return Number.isSafeInteger(res) ? res : numToPlainString(res); }
    if (op === '^') {
        const p = Math.pow(a, b);
        if (b < 0) return formatFloatStorage(p);
        const tr = Math.trunc(p);
        return Number.isSafeInteger(tr) ? tr : numToPlainString(tr);
    }
    if (op === '%') {
        if (b === 0) throw new Error('0による剰余です');
        const absB = Math.abs(b);
        const res = ((a % absB) + absB) % absB;
        return Number.isSafeInteger(res) ? res : numToPlainString(res);
    }

    return 0;
}

function applyRelationalOp(leftVal, rightVal, op) {
    if (typeof leftVal === 'number' && typeof rightVal === 'number') {
        if (op === '<') return leftVal < rightVal ? 1 : 0;
        if (op === '<=') return leftVal <= rightVal ? 1 : 0;
        if (op === '>') return leftVal > rightVal ? 1 : 0;
        if (op === '>=') return leftVal >= rightVal ? 1 : 0;
    }

    const lr = getCasicNumRank(leftVal);
    const rr = getCasicNumRank(rightVal);
    let res = false;

    if ((lr === 4 || rr === 4) && !isInfinityString(leftVal) && !isInfinityString(rightVal)) {
        const lq = toCasicQuad(leftVal);
        const rq = toCasicQuad(rightVal);
        if (op === '<') res = lq < rq;
        else if (op === '<=') res = lq <= rq;
        else if (op === '>') res = lq > rq;
        else if (op === '>=') res = lq >= rq;
    } else if (lr === 2 && rr === 2) {
        const lb = toCasicBig(leftVal);
        const rb = toCasicBig(rightVal);
        if (op === '<') res = lb < rb;
        else if (op === '<=') res = lb <= rb;
        else if (op === '>') res = lb > rb;
        else if (op === '>=') res = lb >= rb;
    } else {
        const ln = toCasicNum(leftVal);
        const rn = toCasicNum(rightVal);
        if (op === '<') res = ln < rn;
        else if (op === '<=') res = ln <= rn;
        else if (op === '>') res = ln > rn;
        else if (op === '>=') res = ln >= rn;
    }
    return res ? 1 : 0;
}

function normalizeCasicDecimalString(rawStr) {
    let s = cleanText(rawStr);
    if (isBigIntString(s) || isQuadString(s)) s = s.slice(0, -1);
    if (/[eE]/.test(s)) s = expandScientificNumberStr(s);
    let sign = '';
    if (s.startsWith('-')) {
        sign = '-';
        s = s.slice(1);
    } else if (s.startsWith('+')) {
        s = s.slice(1);
    }
    const parts = s.split('.');
    let intPart = (parts[0] || '0').replace(/^0+(?=\d)/, '');
    if (intPart === '') intPart = '0';
    let decPart = parts.length > 1 ? parts[1].replace(/0+$/, '') : '';
    if (intPart === '0' && decPart === '') {
        return '0';
    }
    return sign + intPart + (decPart !== '' ? ('.' + decPart) : '');
}

function areCasicValuesEqual(v1, v2) {
    if (typeof v1 === 'number' && typeof v2 === 'number') {
        return v1 === v2;
    }
    if (typeof v1 === 'string' && typeof v2 === 'string' && v1 === v2) {
        return true;
    }
    if (Array.isArray(v1) || Array.isArray(v2) || isPlainDictObject(v1) || isPlainDictObject(v2)) {
        return JSON.stringify(v1) === JSON.stringify(v2);
    }
    const s1 = String(v1);
    const s2 = String(v2);
    if (s1 === s2) return true;

    if (isNumericLiteralString(s1) && isNumericLiteralString(s2)) {
        const c1 = cleanText(s1);
        const c2 = cleanText(s2);
        if (c1 === c2) return true;
        if (isInfinityString(c1) || isInfinityString(c2)) {
            return toCasicNum(c1) === toCasicNum(c2);
        }
        const isBig1 = isBigIntString(c1);
        const isBig2 = isBigIntString(c2);
        const isQuad1 = isQuadString(c1);
        const isQuad2 = isQuadString(c2);

        if (isQuad1 || isQuad2) {
            return toCasicQuad(c1) === toCasicQuad(c2);
        }
        if (c1.length < 15 && c2.length < 15 && !isBig1 && !isBig2) {
            return Number(c1) === Number(c2);
        }

        const isInt1 = isIntString(c1) || isBig1;
        const isInt2 = isIntString(c2) || isBig2;
        if (isInt1 && isInt2) {
            const b1 = BigInt(isBig1 ? c1.slice(0, -1) : c1);
            const b2 = BigInt(isBig2 ? c2.slice(0, -1) : c2);
            return b1 === b2;
        }
        return normalizeCasicDecimalString(c1) === normalizeCasicDecimalString(c2);
    }
    return toDisplayString(s1) === toDisplayString(s2);
}

function applyEqualityOp(leftNodeResult, rightNodeResult, op) {
    const lVal = leftNodeResult.value;
    const rVal = rightNodeResult.value;
    const lIsTrueSpecial = leftNodeResult.isTrueSpecial === true;
    const rIsTrueSpecial = rightNodeResult.isTrueSpecial === true;

    if (!lIsTrueSpecial && !rIsTrueSpecial) {
        if (typeof lVal === 'number' && typeof rVal === 'number') {
            const eq = (lVal === rVal);
            return (op === '!=' || op === '<>') ? (eq ? 0 : 1) : (eq ? 1 : 0);
        }
        if (typeof lVal === 'string' && typeof rVal === 'string' && lVal === rVal) {
            return (op === '!=' || op === '<>') ? 0 : 1;
        }
        const eq = areCasicValuesEqual(lVal, rVal);
        return (op === '!=' || op === '<>') ? (eq ? 0 : 1) : (eq ? 1 : 0);
    }

    let isEq = false;
    if (lIsTrueSpecial && !rIsTrueSpecial) {
        isEq = isCasicTruthy(rVal);
    } else if (rIsTrueSpecial && !lIsTrueSpecial) {
        isEq = isCasicTruthy(lVal);
    } else {
        isEq = true;
    }

    if (op === '!=' || op === '<>') {
        return isEq ? 0 : 1;
    }
    return isEq ? 1 : 0;
}

function compareCasicNumericSort(a, b) {
    if (typeof a === 'number' && typeof b === 'number') {
        return a - b;
    }
    const sa = Array.isArray(a) ? formatArrayAsCasicString(a) : String(a);
    const sb = Array.isArray(b) ? formatArrayAsCasicString(b) : String(b);

    const catA = (sa === '') ? 3 : (isNumericLiteralString(sa) ? 1 : 2);
    const catB = (sb === '') ? 3 : (isNumericLiteralString(sb) ? 1 : 2);
    if (catA !== catB) return catA - catB;

    if (catA === 1) {
        const ra = getCasicNumRank(sa);
        const rb = getCasicNumRank(sb);
        if ((ra === 4 || rb === 4) && !isInfinityString(sa) && !isInfinityString(sb)) {
            const qa = toCasicQuad(sa);
            const qb = toCasicQuad(sb);
            return qa < qb ? -1 : (qa > qb ? 1 : 0);
        }
        if (ra === 2 && rb === 2) {
            const ba = toCasicBig(sa);
            const bb = toCasicBig(sb);
            return ba < bb ? -1 : (ba > bb ? 1 : 0);
        }
        const na = toCasicNum(sa);
        const nb = toCasicNum(sb);
        return na < nb ? -1 : (na > nb ? 1 : 0);
    }
    if (catA === 2) {
        return sa < sb ? -1 : (sa > sb ? 1 : 0);
    }
    return 0;
}

function compareCasicDictSort(a, b) {
    const sa = Array.isArray(a) ? formatArrayAsCasicString(a) : toDisplayString(a);
    const sb = Array.isArray(b) ? formatArrayAsCasicString(b) : toDisplayString(b);

    if (sa === '' && sb === '') return 0;
    if (sa === '') return 1;
    if (sb === '') return -1;
    return sa < sb ? -1 : (sa > sb ? 1 : 0);
}