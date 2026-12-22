// ==========================================
// 組み込み関数 (1章〜11章: quad/BigInt優位性・非指数表記・log/pow/find第3引数・bit修正・g_hit・time・var 対応)
// ==========================================

function formatCleanMathResult(val) {
    if (!Number.isFinite(val)) return formatFloatStorage(val);
    const cleaned = Number(val.toPrecision(15));
    if (Object.is(cleaned, -0) || cleaned === 0) return 0;
    return Number.isSafeInteger(cleaned) ? cleaned : numToPlainString(cleaned);
}

function formatCleanFloatResult(val) {
    if (!Number.isFinite(val)) return formatFloatStorage(val);
    const cleaned = Number(val.toPrecision(15));
    return formatFloatStorage(Object.is(cleaned, -0) ? 0 : cleaned);
}

function computeBigIntLn(b) {
    if (b <= 0n) return b === 0n ? -Infinity : NaN;
    const bitLen = b.toString(2).length;
    if (bitLen <= 53) return Math.log(Number(b));
    const shift = bitLen - 53;
    const top = Number(b >> BigInt(shift));
    return Math.log(top) + shift * Math.LN2;
}

function computeCasicLn(rawVal) {
    const r = getCasicNumRank(rawVal);
    if (r === 2) {
        return computeBigIntLn(toCasicBig(rawVal));
    }
    if (r === 4) {
        const q = toCasicQuad(rawVal);
        if (q <= 0n) return q === 0n ? -Infinity : NaN;
        return computeBigIntLn(q) - QUAD_DECIMALS * Math.LN10;
    }
    return Math.log(toCasicNum(rawVal));
}

function executeLogFunction(mode, args) {
    if (args.length === 0) throw new Error(mode + '関数には引数が必要です');
    const r0 = getCasicNumRank(args[0]);
    const hasBase = (mode === 'log' && args.length >= 2 && cleanText(args[1]) !== '');
    const r1 = hasBase ? getCasicNumRank(args[1]) : 1;

    // quad 優位性: 引数に高精度小数を含む場合は 40桁精度の quad を返す
    if (r0 === 4 || r1 === 4) {
        const q0 = toCasicQuad(args[0]);
        if (q0 === 0n) return '-inf';
        if (q0 < 0n) return 'NaN';
        if (mode === 'log2') return formatQuadStorage(quadLog2Scaled(q0));
        if (mode === 'log10') return formatQuadStorage(quadLog10Scaled(q0));
        if (!hasBase) return formatQuadStorage(quadLnScaled(q0));
        const q1 = toCasicQuad(args[1]);
        if (q1 <= 0n || q1 === QUAD_SCALE) {
            return formatFloatStorage(Math.log(toCasicNum(args[0])) / Math.log(toCasicNum(args[1])));
        }
        return formatQuadStorage(quadLogBaseScaled(q0, q1));
    }

    if (mode === 'log2') {
        if (r0 === 2) {
            const b = toCasicBig(args[0]);
            if (b <= 0n) return formatFloatStorage(b === 0n ? -Infinity : NaN);
            const bitLen = b.toString(2).length;
            if (bitLen <= 53) return formatCleanFloatResult(Math.log2(Number(b)));
            const shift = bitLen - 53;
            return formatCleanFloatResult(Math.log2(Number(b >> BigInt(shift))) + shift);
        }
        return formatCleanFloatResult(Math.log2(toCasicNum(args[0])));
    }
    if (mode === 'log10') {
        if (r0 === 2) {
            return formatCleanFloatResult(computeCasicLn(args[0]) / Math.LN10);
        }
        return formatCleanFloatResult(Math.log10(toCasicNum(args[0])));
    }
    const ln1 = computeCasicLn(args[0]);
    if (!hasBase) {
        return formatCleanFloatResult(ln1);
    }
    const lnBase = computeCasicLn(args[1]);
    return formatCleanFloatResult(ln1 / lnBase);
}

function executePowFunction(args) {
    if (args.length < 2) throw new Error('pow関数には2つまたは3つの引数が必要です');
    const aRaw = args[0];
    const bRaw = args[1];
    const ra = getCasicNumRank(aRaw);
    const rb = getCasicNumRank(bRaw);

    if (args.length === 2) {
        const maxR = ra > rb ? ra : rb;
        if (maxR === 4) {
            return formatQuadStorage(quadPowScaled(toCasicQuad(aRaw), bRaw));
        }
        if (maxR === 3) {
            return formatFloatStorage(Math.pow(toCasicNum(aRaw), toCasicNum(bRaw)));
        }
        const expBig = toCasicBig(bRaw);
        if (maxR === 2) {
            if (expBig < 0n) return formatFloatStorage(Math.pow(toCasicNum(aRaw), toCasicNum(bRaw)));
            return bigIntPow(toCasicBig(aRaw), expBig).toString() + 'n';
        }
        if (expBig < 0n) {
            return formatFloatStorage(Math.pow(toCasicNum(aRaw), toCasicNum(bRaw)));
        }
        let base = Math.trunc(toCasicNum(aRaw));
        let exp = Number(expBig);
        if (Number.isSafeInteger(base) && Number.isSafeInteger(exp)) {
            let res = 1;
            let b = base;
            let e = exp;
            let overflowed = false;
            while (e > 0) {
                if ((e & 1) === 1) {
                    const nextRes = res * b;
                    if (!Number.isSafeInteger(nextRes)) { overflowed = true; break; }
                    res = nextRes;
                }
                e = Math.floor(e / 2);
                if (e > 0) {
                    const nextB = b * b;
                    if (!Number.isSafeInteger(nextB)) { overflowed = true; break; }
                    b = nextB;
                }
            }
            if (!overflowed) return res;
        }
        const bigRes = bigIntPow(toCasicBig(aRaw), expBig);
        const numRes = Number(bigRes);
        return Number.isSafeInteger(numRes) ? numRes : bigRes.toString();
    }

    // 3引数: pow(n1, n2, n3) = (n1 ^ n2) % n3
    const cRaw = args[2];
    const rc = getCasicNumRank(cRaw);
    const maxR3 = Math.max(ra, rb, rc);
    const hasBig = (ra === 2 || rb === 2 || rc === 2);

    if (maxR3 === 1) {
        const modNum = Math.abs(Math.trunc(toCasicNum(cRaw)));
        if (modNum === 0) throw new Error('0による剰余です');
        if (modNum === 1) return 0;
        const expNum = Math.trunc(toCasicNum(bRaw));
        if (expNum < 0) return 0;
        if (modNum <= 94906265 && Number.isSafeInteger(expNum)) {
            let base = Math.trunc(toCasicNum(aRaw)) % modNum;
            if (base < 0) base += modNum;
            let res = 1;
            let e = expNum;
            while (e > 0) {
                if ((e & 1) === 1) res = (res * base) % modNum;
                base = (base * base) % modNum;
                e = Math.floor(e / 2);
            }
            return res;
        }
    }

    const resBig = bigIntModPow(toCasicBig(aRaw), toCasicBig(bRaw), toCasicBig(cRaw));
    if (maxR3 === 4) return formatQuadStorage(resBig * QUAD_SCALE);
    if (maxR3 === 3) return formatFloatStorage(Number(resBig));
    if (hasBig) return resBig.toString() + 'n';
    const numRes = Number(resBig);
    return Number.isSafeInteger(numRes) ? numRes : resBig.toString();
}

function executeFindFunction(argResults, args) {
    if (args.length < 2) return 0;
    const target = resolveArgAsCollectionOrValue(argResults[0]);
    const needle = args[1];
    const nth = (args.length >= 3 && cleanText(args[2]) !== '') ? Math.trunc(toCasicNum(args[2])) : 1;
    if (nth === 0) return 0;

    if (Array.isArray(target)) {
        if (nth > 0) {
            let hit = 0;
            for (let i = 0; i < target.length; i++) {
                if (areCasicValuesEqual(target[i], needle)) {
                    hit++;
                    if (hit === nth) return i + 1;
                }
            }
            return 0;
        }
        const fromBack = -nth;
        let hit = 0;
        for (let i = target.length - 1; i >= 0; i--) {
            if (areCasicValuesEqual(target[i], needle)) {
                hit++;
                if (hit === fromBack) return i + 1;
            }
        }
        return 0;
    }

    const str = toDisplayString(target);
    const sub = toDisplayString(needle);
    if (sub === '') return 0;

    const matches = [];
    let pos = 0;
    while (pos <= str.length - sub.length) {
        const idx = str.indexOf(sub, pos);
        if (idx === -1) break;
        matches.push(idx);
        pos = idx + sub.length;
    }
    if (matches.length === 0) return 0;

    const matchIdx = nth > 0 ? (nth - 1) : (matches.length + nth);
    if (matchIdx < 0 || matchIdx >= matches.length) return 0;
    const rawIdx = matches[matchIdx];
    return hasSurrogatePair(str) ? (Array.from(str.slice(0, rawIdx)).length + 1) : (rawIdx + 1);
}

function executeTrigFunction(mode, degRaw) {
    const r = getCasicNumRank(degRaw);
    if (r === 4) {
        const degQ = toCasicQuad(degRaw);
        if (mode === 'tan') return quadTanDegScaled(degQ);
        const sc = quadSinCosDegScaled(degQ);
        return formatQuadStorage(mode === 'sin' ? sc.sinQ : sc.cosQ);
    }

    let deg;
    if (r === 2) {
        const b = toCasicBig(degRaw);
        deg = Number(((b % 360n) + 360n) % 360n);
    } else {
        deg = toCasicNum(degRaw);
    }
    if (!Number.isFinite(deg)) return 0;

    const norm360 = ((deg % 360) + 360) % 360;
    const norm180 = ((deg % 180) + 180) % 180;
    const rad = deg * (Math.PI / 180);

    if (mode === 'sin') {
        if (norm180 === 0) return 0;
        if (norm360 === 90) return 1;
        if (norm360 === 270) return -1;
        return formatCleanMathResult(Math.sin(rad));
    }
    if (mode === 'cos') {
        if (norm360 === 0) return 1;
        if (norm360 === 180) return -1;
        if (norm360 === 90 || norm360 === 270) return 0;
        return formatCleanMathResult(Math.cos(rad));
    }
    if (mode === 'tan') {
        if (norm180 === 0) return 0;
        if (norm180 === 45) return 1;
        if (norm180 === 135) return -1;
        if (norm180 === 90) return "inf";
        return formatCleanMathResult(Math.tan(rad));
    }
    return 0;
}

function executeBigIntAtan2Deg(yBig, xBig) {
    const ay = yBig < 0n ? -yBig : yBig;
    const ax = xBig < 0n ? -xBig : xBig;
    const maxB = ay > ax ? ay : ax;
    if (maxB === 0n) return 0;
    const bitLen = maxB.toString(2).length;
    if (bitLen > 53) {
        const sh = BigInt(bitLen - 53);
        return Math.atan2(Number(yBig >> sh), Number(xBig >> sh)) * (180 / Math.PI);
    }
    return Math.atan2(Number(yBig), Number(xBig)) * (180 / Math.PI);
}

function executeSqueezeFunction(args) {
    if (args.length < 2) return args[0] ? toDisplayString(args[0]) : "";
    const s1 = toDisplayString(args[0]);

    if (args.length === 2) {
        const s3 = toDisplayString(args[1]);
        let out = '';
        let inWs = false;
        for (let i = 0; i < s1.length; i++) {
            const ch = s1[i];
            if (isSpaceChar(ch) || ch === '\n' || ch === '\r') {
                if (!inWs) {
                    out += s3;
                    inWs = true;
                }
            } else {
                out += ch;
                inWs = false;
            }
        }
        return out;
    }

    const s2 = toDisplayString(args[1]);
    const s3 = toDisplayString(args[2]);
    if (s2 === '') return s1;

    let out = '';
    let i = 0;
    while (i < s1.length) {
        if (s1.startsWith(s2, i)) {
            out += s3;
            while (i < s1.length && s1.startsWith(s2, i)) {
                i += s2.length;
            }
        } else {
            out += s1[i];
            i++;
        }
    }
    return out;
}

function extractBetweenPairs(s1, s2, s3) {
    if (s2 === '' || s3 === '') return [];

    if (s2 === s3) {
        const positions = [];
        let pos = 0;
        while (pos <= s1.length - s2.length) {
            const idx = s1.indexOf(s2, pos);
            if (idx === -1) break;
            positions.push(idx);
            pos = idx + s2.length;
        }
        const samePairs = [];
        for (let i = 0; i + 1 < positions.length; i += 2) {
            samePairs.push({
                openStart: positions[i],
                openEnd: positions[i] + s2.length,
                closeStart: positions[i + 1],
                closeEnd: positions[i + 1] + s3.length,
                children: [],
                parent: null
            });
        }
        return samePairs;
    }

    const openStack = [];
    const pairs = [];
    let i = 0;

    while (i < s1.length) {
        const matchOpen = s1.startsWith(s2, i);
        const matchClose = s1.startsWith(s3, i);

        if (matchOpen && matchClose) {
            if (s2.length >= s3.length) {
                openStack.push({ start: i, end: i + s2.length });
                i += s2.length;
            } else {
                if (openStack.length > 0) {
                    const op = openStack.pop();
                    pairs.push({ openStart: op.start, openEnd: op.end, closeStart: i, closeEnd: i + s3.length, children: [], parent: null });
                }
                i += s3.length;
            }
        } else if (matchOpen) {
            openStack.push({ start: i, end: i + s2.length });
            i += s2.length;
        } else if (matchClose) {
            if (openStack.length > 0) {
                const op = openStack.pop();
                pairs.push({ openStart: op.start, openEnd: op.end, closeStart: i, closeEnd: i + s3.length, children: [], parent: null });
            }
            i += s3.length;
        } else {
            i++;
        }
    }

    return pairs;
}

function executeBetweenGetFunction(args) {
    if (args.length < 3) return "";
    const s1 = toDisplayString(args[0]);
    const s2 = toDisplayString(args[1]);
    const s3 = toDisplayString(args[2]);
    const n = (args.length >= 4 && cleanText(args[3]) !== '')
        ? Math.trunc(toCasicNum(args[3]))
        : 1;

    if (s2 === '' || s3 === '' || n === 0) return "";

    const pairs = extractBetweenPairs(s1, s2, s3);
    if (pairs.length === 0) return "";

    if (n > 0) {
        pairs.sort(function(a, b) {
            return a.openStart - b.openStart;
        });
        if (n > pairs.length) return "";
        const target = pairs[n - 1];
        return s1.slice(target.openEnd, target.closeStart);
    } else {
        pairs.sort(function(a, b) {
            return b.closeStart - a.closeStart;
        });
        const idx = Math.abs(n) - 1;
        if (idx >= pairs.length) return "";
        const target = pairs[idx];
        return s1.slice(target.openEnd, target.closeStart);
    }
}

function executeBetweenReplaceFunction(args) {
    if (args.length < 3) return args[0] ? toDisplayString(args[0]) : "";
    const s1 = toDisplayString(args[0]);
    const s2 = toDisplayString(args[1]);
    const s3 = toDisplayString(args[2]);
    const s4 = args.length >= 4 ? toDisplayString(args[3]) : "";

    if (s2 === '' || s3 === '') return s1;

    let out = '';
    let pos = 0;
    while (pos < s1.length) {
        const openIdx = s1.indexOf(s2, pos);
        if (openIdx === -1) {
            out += s1.slice(pos);
            break;
        }
        const closeIdx = s1.indexOf(s3, openIdx + s2.length);
        if (closeIdx === -1) {
            out += s1.slice(pos);
            break;
        }
        out += s1.slice(pos, openIdx + s2.length) + s4 + s3;
        pos = closeIdx + s3.length;
    }
    return out;
}

function executeBetweenListFunction(args) {
    if (args.length < 3) return [];
    const s1 = toDisplayString(args[0]);
    const s2 = toDisplayString(args[1]);
    const s3 = toDisplayString(args[2]);
    const n = (args.length >= 4 && cleanText(args[3]) !== '')
        ? Math.trunc(toCasicNum(args[3]))
        : 1;

    if (s2 === '' || s3 === '' || n === 0) return [];

    if (s2 === s3) {
        if (n !== 1 && n !== -1) return [];
        const samePairs = extractBetweenPairs(s1, s2, s3);
        return samePairs.map(function(p) {
            return s1.slice(p.openEnd, p.closeStart);
        });
    }

    const pairs = extractBetweenPairs(s1, s2, s3);
    if (pairs.length === 0) return [];

    pairs.sort(function(a, b) {
        return a.openStart - b.openStart;
    });

    for (let j = 0; j < pairs.length; j++) {
        const child = pairs[j];
        let bestParent = null;
        for (let k = j - 1; k >= 0; k--) {
            const cand = pairs[k];
            if (cand.openStart < child.openStart && cand.closeEnd >= child.closeEnd) {
                bestParent = cand;
                break;
            }
        }
        if (bestParent) {
            child.parent = bestParent;
            bestParent.children.push(child);
        }
    }

    for (let j = 0; j < pairs.length; j++) {
        const p = pairs[j];
        p.outerDepth = p.parent ? (p.parent.outerDepth + 1) : 1;
    }

    function computeInnerDepth(node) {
        if (node.children.length === 0) {
            node.innerDepth = 1;
            return 1;
        }
        let maxChild = 0;
        for (let c = 0; c < node.children.length; c++) {
            const d = computeInnerDepth(node.children[c]);
            if (d > maxChild) maxChild = d;
        }
        node.innerDepth = maxChild + 1;
        return node.innerDepth;
    }

    for (let j = 0; j < pairs.length; j++) {
        if (!pairs[j].parent) {
            computeInnerDepth(pairs[j]);
        }
    }

    const targetDepth = Math.abs(n);
    const outList = [];
    for (let j = 0; j < pairs.length; j++) {
        const p = pairs[j];
        const depthToCheck = (n > 0) ? p.innerDepth : p.outerDepth;
        if (depthToCheck === targetDepth) {
            outList.push(s1.slice(p.openEnd, p.closeStart));
        }
    }

    return outList;
}

function executeUnescapeFunction(args) {
    if (args.length === 0) return "";
    let result = toDisplayString(args[0]);
    const type = args.length >= 2 ? cleanText(toDisplayString(args[1])).toLowerCase() : 'all';

    if (type !== 'all' && type !== 'unicode' && type !== 'html' && type !== 'url') {
        throw new Error('unescape関数の第2引数には "all", "unicode", "html", "url" のいずれかを指定してください');
    }

    if (type === 'all' || type === 'unicode') {
        result = result.replace(/\\u\{([0-9a-fA-F]+)\}/g, function(_, hex) {
            const code = parseInt(hex, 16);
            return Number.isFinite(code) ? String.fromCodePoint(code) : _;
        });
        result = result.replace(/\\u([0-9a-fA-F]{4})/g, function(_, hex) {
            const code = parseInt(hex, 16);
            return Number.isFinite(code) ? String.fromCharCode(code) : _;
        });
    }

    if (type === 'all' || type === 'html') {
        const decoder = document.createElement('textarea');
        result = result.replace(/&(#?[a-zA-Z0-9]+);/g, function(fullMatch, entityBody) {
            if (entityBody.toLowerCase() === 'apos') return "'";
            decoder.innerHTML = fullMatch;
            return decoder.value;
        });
    }

    if (type === 'all' || type === 'url') {
        result = result.replace(/(?:%[0-9a-fA-F]{2})+/g, function(encodedSeq) {
            try {
                return decodeURIComponent(encodedSeq);
            } catch (e) {
                return encodedSeq;
            }
        });
    }

    return result;
}

function executeAtFunction(argResults) {
    if (argResults.length < 2) return "";
    let current = resolveArgAsCollectionOrValue(argResults[0]);

    for (let i = 1; i < argResults.length; i++) {
        current = parseNestedCasicStructure(current);
        const keyOrIdx = argResults[i].value;

        if (Array.isArray(current)) {
            const idx = Math.trunc(toCasicNum(keyOrIdx));
            if (idx < 1 || idx > current.length) return "";
            current = current[idx - 1];
        } else if (isPlainDictObject(current)) {
            const k = toDisplayString(keyOrIdx);
            if (!Object.prototype.hasOwnProperty.call(current, k)) return "";
            current = current[k];
        } else {
            return "";
        }
    }

    if (Array.isArray(current)) {
        return formatArrayAsCasicString(current);
    }
    if (isPlainDictObject(current)) {
        return formatDictAsJsonString(current);
    }
    return toVarStorage(current);
}

function executeBinarySearchFunction(targetArr, x, opStr) {
    const mode = cleanText(opStr || '>=');
    const n = targetArr.length;

    if (mode === '>=' || mode === '') {
        let lo = 0;
        let hi = n;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (compareCasicNumericSort(targetArr[mid], x) < 0) lo = mid + 1;
            else hi = mid;
        }
        return lo + 1;
    }

    if (mode === '>') {
        let lo = 0;
        let hi = n;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (compareCasicNumericSort(targetArr[mid], x) <= 0) lo = mid + 1;
            else hi = mid;
        }
        return lo + 1;
    }

    if (mode === '<=') {
        let lo = 0;
        let hi = n;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (compareCasicNumericSort(targetArr[mid], x) <= 0) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    if (mode === '<') {
        let lo = 0;
        let hi = n;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (compareCasicNumericSort(targetArr[mid], x) < 0) lo = mid + 1;
            else hi = mid;
        }
        return lo;
    }

    throw new Error('bs関数の第3引数（不等号）には ">=", ">", "<=", "<" のいずれかを指定してください');
}

// ==========================================
// 3. ビット演算・組み合わせ列挙関数 (bit, comb, next_comb)
// ==========================================

function computeCombBigInt(n, k) {
    if (n < 0 || k < 0 || k > n) return 0n;
    const r = (k < n - k) ? k : (n - k);
    if (r === 0) return 1n;
    let res = 1n;
    for (let i = 1; i <= r; i++) {
        res = (res * BigInt(n - r + i)) / BigInt(i);
    }
    return res;
}

function executeBitFunction(args) {
    if (args.length === 0) return "0";
    if (args.length === 1) {
        const v = args[0];
        if (typeof v === 'number' && Number.isSafeInteger(v)) {
            return v.toString(2);
        }
        return toCasicBig(v).toString(2);
    }
    const pos = Math.trunc(toCasicNum(args[1]));
    if (pos < 1) return 0;
    const v = args[0];
    if (typeof v === 'number' && Number.isSafeInteger(v)) {
        if (pos <= 32) return (v >>> (pos - 1)) & 1;
        if (v >= 0) {
            if (pos <= 53) return (Math.floor(v / 4294967296) >>> (pos - 33)) & 1;
            return 0;
        }
        return Number((BigInt(v) >> BigInt(pos - 1)) & 1n);
    }
    const b = toCasicBig(v);
    return Number((b >> BigInt(pos - 1)) & 1n);
}

function executeCombFunction(args) {
    if (args.length < 2) throw new Error('comb関数には2つまたは3つの引数が必要です');
    const n1 = Math.trunc(toCasicNum(args[0]));
    const n2 = Math.trunc(toCasicNum(args[1]));
    const isBig = (getCasicNumRank(args[0]) === 2 || getCasicNumRank(args[1]) === 2 || (args.length >= 3 && getCasicNumRank(args[2]) === 2));

    if (args.length === 2) {
        const total = computeCombBigInt(n1, n2);
        if (isBig) return total.toString() + 'n';
        const numRes = Number(total);
        return Number.isSafeInteger(numRes) ? numRes : total.toString();
    }

    if (n1 < 0 || n2 < 0 || n2 > n1) return isBig ? '0n' : 0;
    let rank = toCasicBig(args[2]);
    const total = computeCombBigInt(n1, n2);
    if (rank < 1n || rank > total) return isBig ? '0n' : 0;
    if (n2 === 0) return isBig ? '0n' : 0;

    let ans = 0n;
    let rem = n2;
    for (let bit = n1 - 1; bit >= 0 && rem > 0; bit--) {
        const cntZero = computeCombBigInt(bit, rem);
        if (rank > cntZero) {
            rank -= cntZero;
            ans |= (1n << BigInt(bit));
            rem--;
        }
    }

    if (isBig) return ans.toString() + 'n';
    const numRes = Number(ans);
    return Number.isSafeInteger(numRes) ? numRes : ans.toString();
}

function executeNextCombFunction(args) {
    if (args.length === 0) return 0;
    const v = args[0];
    const isBig = (getCasicNumRank(v) === 2);
    if (!isBig && typeof v === 'number' && Number.isSafeInteger(v) && v > 0 && v < 0x40000000) {
        const c = v & -v;
        const r = v + c;
        return r + ((((r ^ v) >>> 2) / c) | 0);
    }
    const b = toCasicBig(v);
    if (b <= 0n) return isBig ? '0n' : 0;
    const c = b & -b;
    const r = b + c;
    const res = (((r ^ b) >> 2n) / c) | r;
    if (isBig) return res.toString() + 'n';
    const numRes = Number(res);
    return Number.isSafeInteger(numRes) ? numRes : res.toString();
}

// ==========================================
// g_hit() 用 ピクセル単位不透明当たり判定エンジン
// ==========================================

const imageAlphaCache = new WeakMap();

function getCachedImageAlphaData(img) {
    if (!img || !img.width || !img.height) return null;
    const cached = imageAlphaCache.get(img);
    if (cached) return cached;

    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    let data = null;
    try {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const cCtx = c.getContext('2d', { willReadFrequently: true });
        cCtx.drawImage(img, 0, 0);
        data = cCtx.getImageData(0, 0, w, h).data;
    } catch (e) {
        data = null;
    }
    const entry = { w: w, h: h, data: data };
    imageAlphaCache.set(img, entry);
    return entry;
}

function buildImageHitSpec(dictObj, imgName) {
    const imgAsset = typeof getImportedImage === 'function' ? getImportedImage(imgName) : null;
    if (!imgAsset || !imgAsset.img) {
        if (typeof pushMissingAssetWarning === 'function' && imgName) {
            pushMissingAssetWarning('画像', imgName, null);
        }
        return null;
    }

    const img = imgAsset.img;
    const alphaInfo = getCachedImageAlphaData(img);
    if (!alphaInfo) return null;

    const d = dictObj || {};
    let clipX = 0, clipY = 0, clipW = alphaInfo.w, clipH = alphaInfo.h;
    if (d['clip'] && d['clip'] !== '' && d['clip'] !== '[]') {
        const clipArr = Array.isArray(d['clip']) ? d['clip'] : coerceToArray(evaluateExpression(String(d['clip'])));
        if (clipArr.length >= 4) {
            clipX = Number(clipArr[0]) || 0;
            clipY = Number(clipArr[1]) || 0;
            clipW = Number(clipArr[2]) || alphaInfo.w;
            clipH = Number(clipArr[3]) || alphaInfo.h;
            clipY = alphaInfo.h - clipY - clipH;
        }
    }

    const w = d['w'] !== undefined && d['w'] !== '' ? Number(d['w']) : clipW;
    const h = d['h'] !== undefined && d['h'] !== '' ? Number(d['h']) : clipH;
    if (w <= 0 || h <= 0 || clipW <= 0 || clipH <= 0) return null;

    const x = Number(d['x']) || 0;
    const y = Number(d['y']) || 0;
    const cx = d['cx'] !== undefined && d['cx'] !== '' ? Number(d['cx']) : w / 2;
    const cy = d['cy'] !== undefined && d['cy'] !== '' ? Number(d['cy']) : h / 2;
    const rot = Number(d['rot']) || 0;
    const flipx = isCasicTruthy(d['flipx']);
    const flipy = isCasicTruthy(d['flipy']);

    const rad = rot * Math.PI / 180;
    const cosR = Math.cos(rad);
    const sinR = Math.sin(rad);

    const corners = [
        [-cx, -(h - cy)],
        [-cx + w, -(h - cy)],
        [-cx + w, cy],
        [-cx, cy]
    ];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let i = 0; i < 4; i++) {
        const fx = flipx ? -corners[i][0] : corners[i][0];
        const fy = flipy ? -corners[i][1] : corners[i][1];
        const dx = fx * cosR - fy * sinR;
        const dy = fx * sinR + fy * cosR;
        const px = x + dx;
        const py = y - dy;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
    }

    return {
        alphaInfo: alphaInfo,
        clipX: clipX, clipY: clipY, clipW: clipW, clipH: clipH,
        x: x, y: y, w: w, h: h, cx: cx, cy: cy,
        cosR: cosR, sinR: sinR, flipx: flipx, flipy: flipy,
        minX: minX, maxX: maxX, minY: minY, maxY: maxY
    };
}

function isOpaqueAtCasicPoint(spec, px, py) {
    const dx = px - spec.x;
    const dy = spec.y - py;
    const fx = dx * spec.cosR + dy * spec.sinR;
    const fy = -dx * spec.sinR + dy * spec.cosR;
    const lx = spec.flipx ? -fx : fx;
    const ly = spec.flipy ? -fy : fy;

    const nx = (lx + spec.cx) / spec.w;
    const ny = (ly + spec.h - spec.cy) / spec.h;
    if (nx < 0 || nx >= 1 || ny < 0 || ny >= 1) return false;

    const info = spec.alphaInfo;
    if (!info.data) return true;

    const ix = Math.floor(spec.clipX + nx * spec.clipW);
    const iy = Math.floor(spec.clipY + ny * spec.clipH);
    if (ix < 0 || ix >= info.w || iy < 0 || iy >= info.h) return false;

    return info.data[(iy * info.w + ix) * 4 + 3] > 0;
}

function isArgDictLike(argRes) {
    if (!argRes) return false;
    if (isPlainDictObject(argRes.value)) return true;
    if (argRes.identName) {
        const k = argRes.normKey || toCasicKey(argRes.identName);
        if (hasDictByKey(k)) return true;
    }
    if (typeof argRes.value === 'string') {
        const s = cleanText(argRes.value);
        if (s.startsWith('{') && s.endsWith('}')) return true;
    }
    return false;
}

function executeGHitFunction(argResults) {
    if (argResults.length < 4) return 0;

    const dict1 = resolveArgAsDict(argResults[0]);
    const imgName1 = toDisplayString(argResults[1].value);
    const spec1 = buildImageHitSpec(dict1, imgName1);
    if (!spec1) return 0;

    if (isArgDictLike(argResults[2])) {
        const dict2 = resolveArgAsDict(argResults[2]);
        const imgName2 = toDisplayString(argResults[3].value);
        const spec2 = buildImageHitSpec(dict2, imgName2);
        if (!spec2) return 0;

        const ix0 = Math.floor(Math.max(spec1.minX, spec2.minX));
        const ix1 = Math.ceil(Math.min(spec1.maxX, spec2.maxX));
        const iy0 = Math.floor(Math.max(spec1.minY, spec2.minY));
        const iy1 = Math.ceil(Math.min(spec1.maxY, spec2.maxY));
        if (ix0 > ix1 || iy0 > iy1) return 0;

        for (let py = iy0; py <= iy1; py++) {
            for (let px = ix0; px <= ix1; px++) {
                if (isOpaqueAtCasicPoint(spec1, px, py) && isOpaqueAtCasicPoint(spec2, px, py)) {
                    return 1;
                }
            }
        }
        return 0;
    }

    const px = toCasicNum(argResults[2].value);
    const py = toCasicNum(argResults[3].value);
    if (px < spec1.minX - 1 || px > spec1.maxX + 1 || py < spec1.minY - 1 || py > spec1.maxY + 1) {
        return 0;
    }
    return isOpaqueAtCasicPoint(spec1, px, py) ? 1 : 0;
}

function resolveWatchedVarEntry(argRes, funcName) {
    if (!argRes) {
        throw new Error(funcName + '関数には変数を指定してください');
    }
    const rawName = argRes.identName ? cleanText(argRes.identName) : cleanText(toDisplayString(argRes.value));
    if (!rawName || !isValidVarIdentifier(rawName)) {
        throw new Error(funcName + '関数には有効な変数名を指定してください');
    }
    const key = toCasicKey(rawName);
    const curVal = getVarByKey(key);
    if (!Object.prototype.hasOwnProperty.call(state.watchedVars, key)) {
        state.warnings.push('[警告] 変数 "' + rawName + '" はwatch命令で追跡されていないため、' + funcName + '() の呼び出し時点から追跡を開始しました');
        state.watchedVars[key] = { prevVal: curVal };
    }
    return { key: key, prevVal: state.watchedVars[key].prevVal, curVal: curVal };
}

function callBuiltinFunction(rawFuncNameLower, argResults) {
    const funcNameLower = normalizeFunctionName(rawFuncNameLower);
    const args = argResults.map(function(r) { return r.value; });

    // 1. 入力の関数
    if (funcNameLower === 'check') {
        if (args.length === 0) return readNextInputToken(null, false).token;
        const customSep = toDisplayString(args[0]);
        return readNextInputToken(customSep, false).token;
    }
    if (funcNameLower === 'charcheck') {
        const n = args.length === 0 ? 1 : Math.max(0, Math.trunc(toCasicNum(args[0])));
        return readInputChars(n, false);
    }
    if (funcNameLower === 'allcheck') {
        return readRemainingInput();
    }

    // 2. 計算の関数
    if (funcNameLower === 'abs') {
        if (args.length === 0) return 0;
        const v = args[0];
        if (typeof v === 'number') {
            const res = Math.abs(v);
            return Number.isSafeInteger(res) ? res : numToPlainString(res);
        }
        const r = getCasicNumRank(v);
        if (r === 4) {
            const q = toCasicQuad(v);
            return formatQuadStorage(q < 0n ? -q : q);
        }
        if (r === 2) {
            const b = toCasicBig(v);
            return (b < 0n ? -b : b).toString() + 'n';
        }
        if (r === 3) return formatFloatStorage(Math.abs(toCasicNum(v)));
        const res = Math.abs(toCasicNum(v));
        return Number.isSafeInteger(res) ? res : numToPlainString(res);
    }
    if (funcNameLower === 'not') {
        if (args.length === 0) return 1;
        return isCasicTruthy(args[0]) ? 0 : 1;
    }
    if (funcNameLower === 'sqrt') {
        if (args.length === 0) return "0.0";
        const r = getCasicNumRank(args[0]);
        if (r === 4) {
            return formatQuadStorage(quadSqrtScaled(toCasicQuad(args[0])));
        }
        if (r === 2) {
            const b = toCasicBig(args[0]);
            if (b < 0n) throw new Error('sqrt関数に負の数は指定できません');
            const bitLen = b.toString(2).length;
            if (bitLen > 1020) {
                const shift = (bitLen - 53) & ~1;
                const top = Number(b >> BigInt(shift));
                return formatFloatStorage(Math.sqrt(top) * Math.pow(2, shift / 2));
            }
            return formatFloatStorage(Math.sqrt(Number(b)));
        }
        const n = toCasicNum(args[0]);
        if (n < 0) throw new Error('sqrt関数に負の数は指定できません');
        return formatFloatStorage(Math.sqrt(n));
    }
    if (funcNameLower === 'round' || funcNameLower === 'floor' || funcNameLower === 'ceil' || funcNameLower === 'trunc') {
        if (args.length === 0) return 0;
        return applyRoundingFunction(funcNameLower, args[0], args.length >= 2 ? args[1] : null);
    }
    if (funcNameLower === 'fix') {
        if (args.length === 0) return "0";
        const n1Val = args[0];
        const n2Val = args.length >= 2 ? args[1] : 0;
        const n2 = Math.max(0, Math.trunc(toCasicNum(n2Val)));
        let rawStr = toDisplayString(applyRoundingFunction('round', n1Val, String(-n2)));
        if (n2 > 0) {
            if (rawStr.indexOf('.') === -1) rawStr += '.';
            const decimalParts = rawStr.split('.');
            let dec = decimalParts[1] || '';
            while (dec.length < n2) {
                dec += '0';
            }
            rawStr = decimalParts[0] + '.' + dec;
        }
        return rawStr;
    }
    if (funcNameLower === 'min' || funcNameLower === 'max' || funcNameLower === 'sum') {
        let items = [];
        if (args.length === 1) {
            const single = resolveArgAsCollectionOrValue(argResults[0]);
            items = Array.isArray(single) ? single : [single];
        } else {
            items = args;
        }
        if (funcNameLower === 'sum') {
            let acc = 0;
            for (let i = 0; i < items.length; i++) {
                const cur = items[i];
                if (typeof cur === 'number' && typeof acc === 'number' && Number.isInteger(acc) && Number.isInteger(cur) && Number.isSafeInteger(acc + cur)) {
                    acc += cur;
                    continue;
                }
                if (isNumericLiteralString(cur)) {
                    acc = applyNumericBinaryOp(acc, cur, '+');
                }
            }
            return acc;
        }
        let best = null;
        let maxRank = 1;
        for (let i = 0; i < items.length; i++) {
            const cur = items[i];
            if (!isNumericLiteralString(cur)) continue;
            const cr = getCasicNumRank(cur);
            if (cr > maxRank) maxRank = cr;
            if (best === null) {
                best = cur;
            } else {
                const cmp = compareCasicNumericSort(cur, best);
                if ((funcNameLower === 'min' && cmp < 0) || (funcNameLower === 'max' && cmp > 0)) {
                    best = cur;
                }
            }
        }
        return best !== null ? promoteValueToRank(best, maxRank) : 0;
    }
    if (funcNameLower === 'gcd' || funcNameLower === 'lcm') {
        let items = [];
        if (args.length === 1) {
            const single = resolveArgAsCollectionOrValue(argResults[0]);
            items = Array.isArray(single) ? single : [single];
        } else {
            items = args;
        }
        if (items.length === 0) return 0;
        let maxRank = 1;
        const bigList = items.map(function(x) {
            const r = getCasicNumRank(x);
            if (r > maxRank) maxRank = r;
            return toCasicBig(x);
        });
        let acc = bigList[0] < 0n ? -bigList[0] : bigList[0];
        for (let i = 1; i < bigList.length; i++) {
            acc = (funcNameLower === 'gcd') ? bigIntGcd(acc, bigList[i]) : bigIntLcm(acc, bigList[i]);
        }
        if (maxRank === 4) return formatQuadStorage(acc * QUAD_SCALE);
        if (maxRank === 3) return formatFloatStorage(Number(acc));
        if (maxRank === 2) return acc.toString() + 'n';
        const numRes = Number(acc);
        return Number.isSafeInteger(numRes) ? numRes : acc.toString();
    }
    if (funcNameLower === 'base') {
        if (args.length === 2) {
            const rTo = toCasicNum(args[1]);
            return convertBaseCasic(args[0], 10, rTo);
        }
        if (args.length >= 3) {
            const rFrom = toCasicNum(args[1]);
            const rTo = toCasicNum(args[2]);
            return convertBaseCasic(args[0], rFrom, rTo);
        }
        throw new Error('base関数には2つまたは3つの引数が必要です');
    }
    if (funcNameLower === 'clamp') {
        if (args.length < 3) throw new Error('clamp関数には3つの引数 clamp(n1, n2, n3) が必要です');
        const v1 = args[0];
        const v2 = args[1];
        const v3 = args[2];
        const maxRank = Math.max(getCasicNumRank(v1), getCasicNumRank(v2), getCasicNumRank(v3));
        const lo = compareCasicNumericSort(v2, v3) <= 0 ? v2 : v3;
        const hi = compareCasicNumericSort(v2, v3) <= 0 ? v3 : v2;
        let chosen = v1;
        if (compareCasicNumericSort(v1, lo) < 0) chosen = lo;
        else if (compareCasicNumericSort(v1, hi) > 0) chosen = hi;
        return promoteValueToRank(chosen, maxRank);
    }
    if (funcNameLower === 'dist') {
        if (args.length < 2) throw new Error('dist関数には少なくとも2つの引数 dist(n1, n2, [n3, n4]) が必要です');
        const has3 = args.length >= 3 && cleanText(args[2]) !== '';
        const has4 = args.length >= 4 && cleanText(args[3]) !== '';
        const maxRank = Math.max(
            getCasicNumRank(args[0]),
            getCasicNumRank(args[1]),
            has3 ? getCasicNumRank(args[2]) : 1,
            has4 ? getCasicNumRank(args[3]) : 1
        );
        if (maxRank === 4) {
            const dxQ = (has3 ? toCasicQuad(args[2]) : 0n) - toCasicQuad(args[0]);
            const dyQ = (has4 ? toCasicQuad(args[3]) : 0n) - toCasicQuad(args[1]);
            return formatQuadStorage(quadHypotScaled(dxQ, dyQ));
        }
        if (maxRank === 2) {
            const dxB = (has3 ? toCasicBig(args[2]) : 0n) - toCasicBig(args[0]);
            const dyB = (has4 ? toCasicBig(args[3]) : 0n) - toCasicBig(args[1]);
            const sumSq = dxB * dxB + dyB * dyB;
            if (sumSq === 0n) return 0;
            const rInt = bigIntISqrt(sumSq);
            if (rInt * rInt === sumSq) {
                return rInt.toString() + 'n';
            }
            const bitLen = sumSq.toString(2).length;
            if (bitLen > 1020) {
                const shift = (bitLen - 53) & ~1;
                return formatCleanMathResult(Math.sqrt(Number(sumSq >> BigInt(shift))) * Math.pow(2, shift / 2));
            }
            return formatCleanMathResult(Math.sqrt(Number(sumSq)));
        }
        const x1 = toCasicNum(args[0]);
        const y1 = toCasicNum(args[1]);
        const x2 = has3 ? toCasicNum(args[2]) : 0;
        const y2 = has4 ? toCasicNum(args[3]) : 0;
        return formatCleanMathResult(Math.hypot(x2 - x1, y2 - y1));
    }
    if (funcNameLower === 'sin' || funcNameLower === 'cos' || funcNameLower === 'tan') {
        if (args.length < 1) throw new Error(funcNameLower + '関数には1つの引数（角度）が必要です');
        return executeTrigFunction(funcNameLower, args[0]);
    }
    if (funcNameLower === 'atan2') {
        if (args.length < 2) throw new Error('atan2関数には2つの引数 atan2(x, y) が必要です');
        const maxRank = Math.max(getCasicNumRank(args[0]), getCasicNumRank(args[1]));
        if (maxRank === 4) {
            return formatQuadStorage(quadAtan2DegScaled(toCasicQuad(args[0]), toCasicQuad(args[1])));
        }
        if (maxRank === 2) {
            return formatCleanMathResult(executeBigIntAtan2Deg(toCasicBig(args[1]), toCasicBig(args[0])));
        }
        const x = toCasicNum(args[0]);
        const y = toCasicNum(args[1]);
        const deg = Math.atan2(y, x) * (180 / Math.PI);
        return formatCleanMathResult(deg);
    }
    if (funcNameLower === 'dx') {
        if (args.length < 1) throw new Error('dx関数には1つの引数（角度）が必要です');
        return executeTrigFunction('sin', args[0]);
    }
    if (funcNameLower === 'dy') {
        if (args.length < 1) throw new Error('dy関数には1つの引数（角度）が必要です');
        return executeTrigFunction('cos', args[0]);
    }
    if (funcNameLower === 'angle') {
        if (args.length < 2) throw new Error('angle関数には2つまたは4つの引数が必要です');
        const is4 = args.length >= 4;
        const maxRank = is4
            ? Math.max(getCasicNumRank(args[0]), getCasicNumRank(args[1]), getCasicNumRank(args[2]), getCasicNumRank(args[3]))
            : Math.max(getCasicNumRank(args[0]), getCasicNumRank(args[1]));
        if (maxRank === 4) {
            const dxQ = is4 ? (toCasicQuad(args[2]) - toCasicQuad(args[0])) : toCasicQuad(args[0]);
            const dyQ = is4 ? (toCasicQuad(args[3]) - toCasicQuad(args[1])) : toCasicQuad(args[1]);
            return formatQuadStorage(quadAtan2DegScaled(dyQ, dxQ));
        }
        if (maxRank === 2) {
            const dxB = is4 ? (toCasicBig(args[2]) - toCasicBig(args[0])) : toCasicBig(args[0]);
            const dyB = is4 ? (toCasicBig(args[3]) - toCasicBig(args[1])) : toCasicBig(args[1]);
            return formatCleanMathResult(executeBigIntAtan2Deg(dxB, dyB));
        }
        const dx = is4 ? (toCasicNum(args[2]) - toCasicNum(args[0])) : toCasicNum(args[0]);
        const dy = is4 ? (toCasicNum(args[3]) - toCasicNum(args[1])) : toCasicNum(args[1]);
        const deg = Math.atan2(dx, dy) * (180 / Math.PI);
        return formatCleanMathResult(deg);
    }
    if (funcNameLower === 'log' || funcNameLower === 'log2' || funcNameLower === 'log10') {
        return executeLogFunction(funcNameLower, args);
    }
    if (funcNameLower === 'pow') {
        return executePowFunction(args);
    }

    // 3. ビット演算の関数
    if (funcNameLower === 'bit') {
        return executeBitFunction(args);
    }
    if (funcNameLower === 'comb') {
        return executeCombFunction(args);
    }
    if (funcNameLower === 'next_comb') {
        return executeNextCombFunction(args);
    }
    if (funcNameLower === 'band' || funcNameLower === 'bor' || funcNameLower === 'bxor') {
        if (args.length < 2) throw new Error(funcNameLower + '関数には2つの引数が必要です');
        const isBig = (getCasicNumRank(args[0]) === 2 || getCasicNumRank(args[1]) === 2);
        const b1 = toCasicBig(args[0]);
        const b2 = toCasicBig(args[1]);
        let res = 0n;
        if (funcNameLower === 'band') res = b1 & b2;
        else if (funcNameLower === 'bor') res = b1 | b2;
        else if (funcNameLower === 'bxor') res = xorBig(b1, b2);
        if (isBig) return res.toString() + 'n';
        const numRes = Number(res);
        return Number.isSafeInteger(numRes) ? numRes : res.toString();
    }
    if (funcNameLower === 'bnot') {
        if (args.length < 1) throw new Error('bnot関数には1つの引数が必要です');
        const isBig = (getCasicNumRank(args[0]) === 2);
        const res = ~toCasicBig(args[0]);
        if (isBig) return res.toString() + 'n';
        const numRes = Number(res);
        return Number.isSafeInteger(numRes) ? numRes : res.toString();
    }

    // 4. ハッシュ・乱数の関数
    if (funcNameLower === 'rand') {
        const r = nextRandomFloat01();
        if (args.length === 0) return r < 0.5 ? 0 : 1;
        if (args.length === 1) {
            const firstResolved = resolveArgAsCollectionOrValue(argResults[0]);
            if (Array.isArray(firstResolved)) {
                if (firstResolved.length === 0) return "";
                const idx = Math.floor(r * firstResolved.length);
                return firstResolved[idx];
            }
            const n = Math.trunc(toCasicNum(firstResolved));
            if (n < 1) return 0;
            return Math.floor(r * n) + 1;
        }
        const n1 = Math.trunc(toCasicNum(args[0]));
        const n2 = Math.trunc(toCasicNum(args[1]));
        const lo = Math.min(n1, n2);
        const hi = Math.max(n1, n2);
        return Math.floor(r * (hi - lo + 1)) + lo;
    }
    if (funcNameLower === 'rand.') {
        const r = nextRandomFloat01();
        if (args.length === 0) return formatFloatStorage(r);
        if (args.length === 1) {
            const n = toCasicNum(args[0]);
            return formatFloatStorage(r * n);
        }
        const n1 = toCasicNum(args[0]);
        const n2 = toCasicNum(args[1]);
        return formatFloatStorage(n1 + r * (n2 - n1));
    }
    if (funcNameLower === 'hrand') {
        const sKey = args.length >= 1 ? toDisplayString(args[0]) : "";
        const r = hashRandomFloat01(sKey);
        if (args.length <= 1) return r < 0.5 ? 0 : 1;
        if (args.length === 2) {
            const n = Math.trunc(toCasicNum(args[1]));
            if (n < 1) return 0;
            return Math.floor(r * n) + 1;
        }
        const n1 = Math.trunc(toCasicNum(args[1]));
        const n2 = Math.trunc(toCasicNum(args[2]));
        const lo = Math.min(n1, n2);
        const hi = Math.max(n1, n2);
        return Math.floor(r * (hi - lo + 1)) + lo;
    }
    if (funcNameLower === 'hrand.') {
        const sKey = args.length >= 1 ? toDisplayString(args[0]) : "";
        const r = hashRandomFloat01(sKey);
        if (args.length <= 1) return formatFloatStorage(r);
        if (args.length === 2) {
            const n = toCasicNum(args[1]);
            return formatFloatStorage(r * n);
        }
        const n1 = toCasicNum(args[1]);
        const n2 = toCasicNum(args[2]);
        return formatFloatStorage(n1 + r * (n2 - n1));
    }
    if (funcNameLower === 'hash') {
        const sKey = args.length >= 1 ? toDisplayString(args[0]) : "";
        return computeHash64BigInt(sKey).toString();
    }
    if (funcNameLower === 'md5') {
        const sKey = args.length >= 1 ? toDisplayString(args[0]) : "";
        return computeMd5Hex(sKey);
    }
    if (funcNameLower === 'sha256') {
        const sKey = args.length >= 1 ? toDisplayString(args[0]) : "";
        return computeSha256Hex(sKey);
    }

    // 5. 型変換の関数
    if (funcNameLower === 'str') {
        return args.length > 0 ? toDisplayString(args[0]) : "";
    }
    if (funcNameLower === 'big') {
        if (args.length === 0) return "0n";
        return toCasicBig(args[0]).toString() + 'n';
    }
    if (funcNameLower === 'quad') {
        if (args.length === 0) return "0q";
        return formatQuadStorage(toCasicQuad(args[0]));
    }
    if (funcNameLower === 'num') {
        if (args.length === 0) return 0;
        const v = args[0];
        if (typeof v === 'number') return Number.isSafeInteger(v) ? v : formatFloatStorage(v);
        const r = getCasicNumRank(v);
        if (r === 3 || r === 4) {
            const f = toCasicNum(v);
            return Number.isSafeInteger(f) ? f : formatFloatStorage(f);
        }
        const tr = Math.trunc(toCasicNum(v));
        return Number.isSafeInteger(tr) ? tr : numToPlainString(tr);
    }

    // 6 & 7. 文字列・配列共通 & 文字列の関数
    if (funcNameLower === 'chr') {
        if (args.length === 0) return "";
        const code = Math.trunc(toCasicNum(args[0]));
        return String.fromCodePoint(code);
    }
    if (funcNameLower === 'ord') {
        if (args.length === 0) return 0;
        const s = toDisplayString(args[0]);
        return s.length > 0 ? s.codePointAt(0) : 0;
    }
    if (funcNameLower === 'uni') {
        if (args.length === 0) return "";
        const raw = toDisplayString(args[0]);
        const isSurr = hasSurrogatePair(raw);
        const chars = isSurr ? Array.from(raw) : raw;
        if (chars.length === 1) return raw.codePointAt(0);
        if (isIntString(raw)) return String.fromCodePoint(Math.trunc(Number(raw)));
        return (isSurr ? chars : raw.split('')).map(function(c) { return c.codePointAt(0); });
    }
    if (funcNameLower === 'len') {
        if (args.length === 0) return 0;
        const target = resolveArgAsCollectionOrValue(argResults[0]);
        if (Array.isArray(target)) return target.length;
        if (isPlainDictObject(target)) return Object.keys(target).length;
        const s = toDisplayString(target);
        return hasSurrogatePair(s) ? Array.from(s).length : s.length;
    }
    if (funcNameLower === 'rev') {
        if (args.length === 0) return "";
        const target = resolveArgAsCollectionOrValue(argResults[0]);
        if (Array.isArray(target)) return target.slice().reverse();
        const s = toDisplayString(target);
        return (hasSurrogatePair(s) ? Array.from(s) : s.split('')).reverse().join('');
    }
    if (funcNameLower === 'sort') {
        if (args.length === 0) return "";
        const target = resolveArgAsCollectionOrValue(argResults[0]);
        if (Array.isArray(target)) return target.slice().sort(compareCasicNumericSort);
        const s = toDisplayString(target);
        return (hasSurrogatePair(s) ? Array.from(s) : s.split('')).sort().join('');
    }
    if (funcNameLower === 'dsort') {
        if (args.length === 0) return "";
        const target = resolveArgAsCollectionOrValue(argResults[0]);
        if (Array.isArray(target)) return target.slice().sort(compareCasicDictSort);
        const s = toDisplayString(target);
        return (hasSurrogatePair(s) ? Array.from(s) : s.split('')).sort().join('');
    }
    if (funcNameLower === 'find') {
        return executeFindFunction(argResults, args);
    }
    if (funcNameLower === 'count') {
        if (args.length === 0) return {};
        const target = resolveArgAsCollectionOrValue(argResults[0]);

        if (args.length === 1) {
            const freqDict = {};
            if (Array.isArray(target)) {
                for (let i = 0; i < target.length; i++) {
                    const k = toDisplayString(target[i]);
                    freqDict[k] = (Number(freqDict[k] || 0)) + 1;
                }
                return freqDict;
            }
            if (isPlainDictObject(target)) {
                const keys = Object.keys(target);
                for (let i = 0; i < keys.length; i++) {
                    const k = toDisplayString(target[keys[i]]);
                    freqDict[k] = (Number(freqDict[k] || 0)) + 1;
                }
                return freqDict;
            }
            const str = toDisplayString(target);
            if (!hasSurrogatePair(str)) {
                for (let i = 0; i < str.length; i++) {
                    const ch = str[i];
                    freqDict[ch] = (Number(freqDict[ch] || 0)) + 1;
                }
                return freqDict;
            }
            const chars = Array.from(str);
            for (let i = 0; i < chars.length; i++) {
                const ch = chars[i];
                freqDict[ch] = (Number(freqDict[ch] || 0)) + 1;
            }
            return freqDict;
        }

        const needle = args[1];
        if (Array.isArray(target)) {
            let c = 0;
            for (let i = 0; i < target.length; i++) {
                if (areCasicValuesEqual(target[i], needle)) c++;
            }
            return c;
        }
        if (isPlainDictObject(target)) {
            let c = 0;
            const keys = Object.keys(target);
            for (let i = 0; i < keys.length; i++) {
                if (areCasicValuesEqual(target[keys[i]], needle)) c++;
            }
            return c;
        }
        const str = toDisplayString(target);
        const sub = toDisplayString(needle);
        if (sub === '') return 0;
        return str.split(sub).length - 1;
    }
    if (funcNameLower === 'replace') {
        if (args.length < 2) return args[0] || "";
        const target = resolveArgAsCollectionOrValue(argResults[0]);
        const s1 = args[1];
        const s2 = args.length >= 3 ? args[2] : "";
        if (Array.isArray(target)) {
            return target.map(function(el) {
                return areCasicValuesEqual(el, s1) ? s2 : el;
            });
        }
        return toDisplayString(target).split(toDisplayString(s1)).join(toDisplayString(s2));
    }
    if (funcNameLower === 'split') {
        if (args.length === 0) return [];
        const s1 = toDisplayString(args[0]);
        const s2 = args.length >= 2 ? toDisplayString(args[1]) : ' ';
        const rawParts = s1.split(s2);
        const filteredParts = rawParts.filter(function(item) { return item !== ''; });
        if (args.length <= 2) return filteredParts;
        const nIdx = Math.trunc(toCasicNum(args[2]));
        if (nIdx >= 1 && nIdx <= filteredParts.length) return filteredParts[nIdx - 1];
        if (nIdx >= 1 && nIdx <= rawParts.length) return rawParts[nIdx - 1];
        return "";
    }
    if (funcNameLower === 'rep') {
        if (args.length === 0) return "";
        const s1 = toDisplayString(args[0]);
        const n = args.length >= 2 ? Math.max(0, Math.trunc(toCasicNum(args[1]))) : 0;
        return s1.repeat(n);
    }
    if (funcNameLower === 'trim') {
        if (args.length === 0) return "";
        const s = toDisplayString(args[0]);
        let start = 0;
        let end = s.length;
        while (start < end && (isSpaceChar(s[start]) || s[start] === '\n' || s[start] === '\r')) start++;
        while (end > start && (isSpaceChar(s[end - 1]) || s[end - 1] === '\n' || s[end - 1] === '\r')) end--;
        return s.slice(start, end);
    }
    if (funcNameLower === 'upper') {
        if (args.length === 0) return "";
        return toDisplayString(args[0]).toUpperCase();
    }
    if (funcNameLower === 'lower') {
        if (args.length === 0) return "";
        return toDisplayString(args[0]).toLowerCase();
    }
    if (funcNameLower === 'regex') {
        if (args.length < 2) return "";
        const s1 = toDisplayString(args[0]);
        const pattern = toDisplayString(args[1]);
        const re = new RegExp(pattern);
        const m = s1.match(re);
        return m ? m[0] : "";
    }
    if (funcNameLower === 'if') {
        const cond = args.length > 0 ? isCasicTruthy(args[0]) : false;
        const s1 = args.length > 1 ? args[1] : "";
        const s2 = args.length > 2 ? args[2] : "";
        return cond ? s1 : s2;
    }
    if (funcNameLower === 'squeeze') {
        return executeSqueezeFunction(args);
    }
    if (funcNameLower === 'between_get') {
        return executeBetweenGetFunction(args);
    }
    if (funcNameLower === 'between_replace') {
        return executeBetweenReplaceFunction(args);
    }
    if (funcNameLower === 'between_list') {
        return executeBetweenListFunction(args);
    }
    if (funcNameLower === 'unescape') {
        return executeUnescapeFunction(args);
    }
    if (funcNameLower === 'base64') {
        if (args.length === 0) return "";
        const s = toDisplayString(args[0]);
        try {
            return btoa(unescape(encodeURIComponent(s)));
        } catch (e) {
            return "";
        }
    }
    if (funcNameLower === 'unbase64') {
        if (args.length === 0) return "";
        const s = toDisplayString(args[0]);
        try {
            return decodeURIComponent(escape(atob(s)));
        } catch (e) {
            return "";
        }
    }
    if (funcNameLower === 'file') {
        if (args.length === 0) return "";
        const filename = toDisplayString(args[0]);
        if (typeof casicFs !== 'undefined' && typeof casicFs.findNodeByPath === 'function') {
            const node = casicFs.findNodeByPath(filename, true);
            if (node && node.type === 'file' && (node.assetKind === 'casic' || node.assetKind === 'text')) {
                casicFs.saveActiveEditorContent();
                return String(node.content || '');
            }
            if (typeof pushMissingAssetWarning === 'function') {
                pushMissingAssetWarning('ファイル', filename, null);
            }
            return "";
        }
        if (typeof getImportedText === 'function') {
            return getImportedText(filename);
        }
        return "";
    }
    if (funcNameLower === 'at') {
        return executeAtFunction(argResults);
    }

    // 8. 配列の関数
    if (funcNameLower === 'join') {
        if (args.length === 0) return "";
        const target = resolveArgAsCollectionOrValue(argResults[0]);
        if (!Array.isArray(target)) return toDisplayString(target);
        if (args.length === 1) return formatArrayAsCasicString(target);
        const sep = toDisplayString(args[1]);
        return target.map(toDisplayString).join(sep);
    }
    if (funcNameLower === 'grid') {
        if (args.length < 2) return [];
        const fillVal = toVarStorage(args[0]);
        const dims = args.slice(1).map(function(d) {
            return Math.max(0, Math.trunc(toCasicNum(d)));
        });
        function makeGrid(depth) {
            const len = dims[depth];
            const arr = [];
            for (let i = 0; i < len; i++) {
                arr.push(depth === dims.length - 1 ? fillVal : makeGrid(depth + 1));
            }
            return arr;
        }
        return makeGrid(0);
    }
    if (funcNameLower === 'flat') {
        if (args.length === 0) return [];
        const target = resolveArgAsCollectionOrValue(argResults[0]);
        if (!Array.isArray(target)) return [target];
        const out = [];
        function flattenRec(a) {
            for (let i = 0; i < a.length; i++) {
                if (Array.isArray(a[i])) flattenRec(a[i]);
                else out.push(a[i]);
            }
        }
        flattenRec(target);
        return out;
    }
    if (funcNameLower === 'uniq') {
        if (args.length === 0) return [];
        const target = resolveArgAsCollectionOrValue(argResults[0]);
        if (!Array.isArray(target)) return [target];
        return deduplicateCasicArrayFast(target);
    }
    if (funcNameLower === 'bs') {
        if (args.length < 2) return 0;
        const target = resolveArgAsCollectionOrValue(argResults[0]);
        if (!Array.isArray(target)) return 0;
        const x = args[1];
        const opStr = args.length >= 3 ? toDisplayString(args[2]) : '>=';
        return executeBinarySearchFunction(target, x, opStr);
    }

    // 9. 辞書・JSON・描画/音声初期辞書の関数
    if (funcNameLower === 'has') {
        if (args.length < 2) return 0;
        const dictObj = resolveArgAsDict(argResults[0]);
        const keyStr = toDisplayString(args[1]);
        return Object.prototype.hasOwnProperty.call(dictObj, keyStr) ? 1 : 0;
    }
    if (funcNameLower === 'keys') {
        if (args.length === 0) {
            return getActiveAhkKeysList();
        }
        const dictObj = resolveArgAsDict(argResults[0]);
        return Object.keys(dictObj);
    }
    if (funcNameLower === 'json') {
        if (args.length === 0) return "{}";
        const dictObj = resolveArgAsDict(argResults[0]);
        return formatDictAsJsonString(dictObj);
    }
    if (funcNameLower === 'g_shape') {
        return {
            "x": 0, "y": 0, "w": 60, "h": 60,
            "color": "#000000", "r": 0, "rot": 0,
            "fill": 1, "frame": 5, "alpha": 1
        };
    }
    if (funcNameLower === 'g_image') {
        return {
            "x": 0, "y": 0, "w": "", "h": "",
            "rot": 0, "cx": "", "cy": "",
            "flipx": 0, "flipy": 0, "alpha": 1,
            "clip": "", "hue": 0, "hd": 0
        };
    }
    if (funcNameLower === 'g_text') {
        return {
            "x": 0, "y": 0, "w": 300, "h": "",
            "rot": 0, "color": "#000000", "font": "",
            "size": 30, "align": "left", "valign": "up", "alpha": 1
        };
    }
    if (funcNameLower === 'a_sound') {
        return {
            "vol": 1, "loop": 0, "pitch": 1,
            "pan": 0, "start": 0, "end": ""
        };
    }

    // 10. 物理的入力の関数 (AutoHotkey v2 準拠)
    if (funcNameLower === 'key') {
        if (args.length < 1) return 0;
        return isAhkKeyMatchedInSet(keyInputState.current, toDisplayString(args[0])) ? 1 : 0;
    }
    if (funcNameLower === 'key_down') {
        if (args.length < 1) return 0;
        return isAhkKeyMatchedInSet(keyInputState.pressedSinceLastTick, toDisplayString(args[0])) ? 1 : 0;
    }
    if (funcNameLower === 'key_up') {
        if (args.length < 1) return 0;
        return isAhkKeyMatchedInSet(keyInputState.releasedSinceLastTick, toDisplayString(args[0])) ? 1 : 0;
    }

    // 11. その他の関数 (g_color, g_hit, fps, tps, time, var, load, prev, changed)
    if (funcNameLower === 'g_color') {
        const x = (args.length >= 1 && cleanText(args[0]) !== '') ? toCasicNum(args[0]) : 0;
        const y = (args.length >= 2 && cleanText(args[1]) !== '') ? toCasicNum(args[1]) : 0;
        if (typeof casicCanvas !== 'undefined') {
            return casicCanvas.getPixelColorHex(x, y);
        }
        return "#ffffff";
    }
    if (funcNameLower === 'g_hit') {
        return executeGHitFunction(argResults);
    }
    if (funcNameLower === 'fps') {
        const now = performance.now();
        if (state.lastFrameTime === null) {
            state.lastFrameTime = now;
            return 0;
        }
        const diff = now - state.lastFrameTime;
        if (diff <= 0) return 0;
        return formatCleanMathResult(1000 / diff);
    }
    if (funcNameLower === 'tps') {
        const now = performance.now();
        if (state.lastTickTime === null) {
            return 0;
        }
        const diff = now - state.lastTickTime;
        if (diff <= 0) return 0;
        return formatCleanMathResult(1000 / diff);
    }
    if (funcNameLower === 'time') {
        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const start = (typeof state.execStartTime === 'number') ? state.execStartTime : now;
        const elapsedSec = Math.max(0, (now - start) / 1000);
        return formatFloatStorage(Number(elapsedSec.toPrecision(15)));
    }
    if (funcNameLower === 'var') {
        if (args.length === 0) return "";
        const rawName = cleanText(toDisplayString(args[0]));
        if (!rawName || !isValidVarIdentifier(rawName)) return "";
        return getVarByKey(toCasicKey(rawName));
    }
    if (funcNameLower === 'load') {
        if (args.length === 0) return "";
        const keyStr = toDisplayString(args[0]);
        return Object.prototype.hasOwnProperty.call(state.saveStore, keyStr) ? String(state.saveStore[keyStr]) : "";
    }
    if (funcNameLower === 'prev') {
        const info = resolveWatchedVarEntry(argResults[0], 'prev');
        return info.prevVal;
    }
    if (funcNameLower === 'changed') {
        const info = resolveWatchedVarEntry(argResults[0], 'changed');
        return areCasicValuesEqual(info.prevVal, info.curVal) ? 0 : 1;
    }

    // ユーザー定義関数の呼び出し（フォルダ名前空間・ドット連結パス解決）
    const resolvedFn = resolveUserFunction(rawFuncNameLower);
    if (resolvedFn) {
        if (typeof invokeUserDefinedFunction === 'function') {
            return invokeUserDefinedFunction(resolvedFn, argResults);
        }
    }

    throw new Error('未定義または未実装の関数です: ' + rawFuncNameLower + '()');
}