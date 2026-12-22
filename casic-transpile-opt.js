// ==========================================
// CASIC -> JS 静的型推論 & インライン展開オプティマイザ (casic-transpile-opt.js)
// ==========================================

const OPT_INT_RETURN_FUNCS = new Set([
    'not', 'len', 'find', 'bs', 'ord', 'has',
    'key', 'key_down', 'key_up', 'g_hit', 'changed'
]);

const OPT_INT_IF_INT_ARGS_FUNCS = new Set([
    'abs', 'min', 'max', 'sum', 'clamp', 'band', 'bor', 'bxor', 'bnot'
]);

const OPT_STRING_ONLY_FUNCS = new Set([
    'str', 'chr', 'uni', 'split', 'rep', 'trim', 'upper', 'lower', 'regex',
    'squeeze', 'between_get', 'between_replace', 'between_list', 'unescape',
    'base64', 'unbase64', 'file', 'hash', 'md5', 'sha256', 'hrand', 'hrand.', 'base'
]);

function createEmptyOptState() {
    return {
        enabled: true,
        globalVars: Object.create(null),
        globalArrs: Object.create(null),
        funcMeta: Object.create(null),
        inlineCounter: 1
    };
}

function getOrCreateVarEntry(map, key) {
    if (!map[key]) {
        map[key] = {
            type: 'INT',      // 楽観的初期値（証拠が出たら ANY に単調降下）
            nonNeg: true,     // 楽観的初期値（証拠が出たら false に単調降下）
            isPos: false,     // 1以上確定（ループ変数等）
            hasNumUse: false,
            hasStrUse: false,
            fromIn: false,
            hasNonIntWrite: false,
            hasIntWrite: false,
            hasNegWrite: false,
            hasNonPosWrite: false,
            isLoopVar: false
        };
    }
    return map[key];
}

function getOrCreateArrEntry(map, key) {
    if (!map[key]) {
        map[key] = {
            is1D: true,
            elemType: 'INT',    // 楽観的初期値
            elemNonNeg: true,   // 楽観的初期値
            hasNumUse: false,
            hasStrUse: false,
            fromIn: false,
            hasNonIntWrite: false,
            hasIntWrite: false,
            hasNegWrite: false
        };
    }
    return map[key];
}

function resolveOptVarEntry(rawKey, scopeCtx, optState) {
    const key = normalizeCasicIdent(rawKey);
    if (!key || key === 'true' || key === 'false') return null;
    if (scopeCtx && scopeCtx.inFunction) {
        if (key.startsWith('_') || (scopeCtx.paramSet && scopeCtx.paramSet.has(key))) {
            return getOrCreateVarEntry(scopeCtx.localVarMap, key);
        }
    }
    return getOrCreateVarEntry(optState.globalVars, key);
}

function resolveOptArrEntry(rawKey, scopeCtx, optState) {
    const key = stripArraySuffix(rawKey);
    if (!key) return null;
    if (scopeCtx && scopeCtx.inFunction && key.startsWith('_')) {
        return getOrCreateArrEntry(scopeCtx.localArrMap, key);
    }
    return getOrCreateArrEntry(optState.globalArrs, key);
}

function resolveOptFuncKey(rawCallKey, scopeCtx, optState) {
    const key = normalizeCasicIdent(rawCallKey);
    if (!key) return null;
    if (key.indexOf('.') !== -1) {
        return optState.funcMeta[key] ? key : null;
    }
    const ns = (scopeCtx && scopeCtx.currentNamespace) ? scopeCtx.currentNamespace : '';
    if (ns !== '') {
        const scoped = ns + '.' + key;
        if (optState.funcMeta[scoped]) return scoped;
    }
    if (optState.funcMeta[key]) return key;
    return null;
}

// ==========================================
// 1. 式の静的型推論 & 変数の利用文脈記録
// ==========================================

function analyzeExprForOpt(exprStr, scopeCtx, optState, recordUsage, expectedContext) {
    const s = cleanText(exprStr);
    if (s === '') return { type: 'ANY', nonNeg: false, isPos: false, isTrueLit: false, isIntConst: false, intVal: null, identKey: null, arrElemKey: null };

    let tokens;
    try {
        tokens = tokenizeExpressionForTranspile(s);
    } catch (e) {
        return { type: 'ANY', nonNeg: false, isPos: false, isTrueLit: false, isIntConst: false, intVal: null, identKey: null, arrElemKey: null };
    }
    if (tokens.length === 0) {
        return { type: 'ANY', nonNeg: false, isPos: false, isTrueLit: false, isIntConst: false, intVal: null, identKey: null, arrElemKey: null };
    }

    let pos = 0;
    function peek() { return pos < tokens.length ? tokens[pos] : null; }
    function consume() { return tokens[pos++]; }
    function matchPunc(v) { const t = peek(); if (t && t.type === 'PUNC' && t.value === v) { pos++; return true; } return false; }
    function matchOp(v) { const t = peek(); if (t && t.type === 'OP' && t.value === v) { pos++; return true; } return false; }

    function markNumUse(res) {
        if (!recordUsage || !res) return;
        if (res.identKey) {
            const ve = resolveOptVarEntry(res.identKey, scopeCtx, optState);
            if (ve) ve.hasNumUse = true;
        }
        if (res.arrElemKey) {
            const ae = resolveOptArrEntry(res.arrElemKey, scopeCtx, optState);
            if (ae) ae.hasNumUse = true;
        }
    }

    function markStrUse(res) {
        if (!recordUsage || !res) return;
        if (res.identKey) {
            const ve = resolveOptVarEntry(res.identKey, scopeCtx, optState);
            if (ve) ve.hasStrUse = true;
        }
        if (res.arrElemKey) {
            const ae = resolveOptArrEntry(res.arrElemKey, scopeCtx, optState);
            if (ae) ae.hasStrUse = true;
        }
    }

    function parseOr() {
        let left = parseXor();
        while (matchOp('||')) {
            const right = parseXor();
            markNumUse(left);
            markNumUse(right);
            left = { type: 'INT', nonNeg: true, isPos: false, isBool: true };
        }
        return left;
    }

    function parseXor() {
        let left = parseAnd();
        while (matchOp('^^')) {
            const right = parseAnd();
            markNumUse(left);
            markNumUse(right);
            left = { type: 'INT', nonNeg: true, isPos: false, isBool: true };
        }
        return left;
    }

    function parseAnd() {
        let left = parseEq();
        while (matchOp('&&')) {
            const right = parseEq();
            markNumUse(left);
            markNumUse(right);
            left = { type: 'INT', nonNeg: true, isPos: false, isBool: true };
        }
        return left;
    }

    function parseEq() {
        let left = parseRel();
        while (true) {
            const t = peek();
            if (t && t.type === 'OP' && (t.value === '=' || t.value === '==' || t.value === '!=' || t.value === '<>')) {
                consume();
                const right = parseRel();
                if (left.isStrLit && !right.isStrLit) {
                    markStrUse(right);
                } else if (right.isStrLit && !left.isStrLit) {
                    markStrUse(left);
                } else if (left.type === 'INT' && !right.isStrLit) {
                    markNumUse(right);
                } else if (right.type === 'INT' && !left.isStrLit) {
                    markNumUse(left);
                }
                left = { type: 'INT', nonNeg: true, isPos: false, isBool: true };
            } else break;
        }
        return left;
    }

    function parseRel() {
        let first = parseShift();
        let hasRel = false;
        while (true) {
            const t = peek();
            if (t && t.type === 'OP' && (t.value === '<' || t.value === '<=' || t.value === '>' || t.value === '>=')) {
                consume();
                const next = parseShift();
                markNumUse(first);
                markNumUse(next);
                first = next;
                hasRel = true;
            } else break;
        }
        return hasRel ? { type: 'INT', nonNeg: true, isPos: false, isBool: true } : first;
    }

    function parseShift() {
        let left = parseConcat();
        while (true) {
            const t = peek();
            if (t && t.type === 'OP' && (t.value === '<<' || t.value === '>>')) {
                const op = consume().value;
                const right = parseConcat();
                markNumUse(left);
                markNumUse(right);
                const bothInt = (left.type === 'INT' && right.type === 'INT');
                const nonNeg = Boolean(bothInt && ((op === '>>' && left.nonNeg) || (op === '<<' && left.nonNeg && right.isIntConst && right.intVal >= 0 && right.intVal <= 30)));
                left = { type: bothInt ? 'INT' : 'ANY', nonNeg: nonNeg, isPos: false };
            } else break;
        }
        return left;
    }

    function parseConcat() {
        let left = parseAdd();
        while (matchOp('&')) {
            const right = parseAdd();
            markStrUse(left);
            markStrUse(right);
            left = { type: 'ANY', nonNeg: false, isPos: false, isStrLit: true };
        }
        return left;
    }

    function parseAdd() {
        let left = parseMul();
        while (true) {
            const t = peek();
            if (t && t.type === 'OP' && (t.value === '+' || t.value === '-')) {
                const op = consume().value;
                const right = parseMul();
                markNumUse(left);
                markNumUse(right);
                const bothInt = (left.type === 'INT' && right.type === 'INT');
                const nonNeg = Boolean(bothInt && op === '+' && left.nonNeg && right.nonNeg);
                const isPos = Boolean(nonNeg && (left.isPos || right.isPos));
                left = { type: bothInt ? 'INT' : 'ANY', nonNeg: nonNeg, isPos: isPos };
            } else break;
        }
        return left;
    }

    function parseMul() {
        let left = parsePow();
        while (true) {
            const t = peek();
            if (t && t.type === 'OP' && (t.value === '*' || t.value === '/' || t.value === '/.' || t.value === '%')) {
                const op = consume().value;
                const right = parsePow();
                markNumUse(left);
                markNumUse(right);
                if (op === '/.') {
                    left = { type: 'ANY', nonNeg: false, isPos: false };
                } else {
                    const bothInt = (left.type === 'INT' && right.type === 'INT');
                    let nonNeg = false;
                    let isPos = false;
                    if (bothInt) {
                        if (op === '%') nonNeg = true;
                        else if (left.nonNeg && right.nonNeg) {
                            nonNeg = true;
                            if (op === '*' && left.isPos && right.isPos) isPos = true;
                        }
                    }
                    left = { type: bothInt ? 'INT' : 'ANY', nonNeg: nonNeg, isPos: isPos };
                }
            } else break;
        }
        return left;
    }

    function parsePow() {
        const left = parseBrace();
        const t = peek();
        if (t && t.type === 'OP' && (t.value === '^' || t.value === '**')) {
            consume();
            const right = parsePow();
            markNumUse(left);
            markNumUse(right);
            return { type: 'ANY', nonNeg: false, isPos: false };
        }
        return left;
    }

    function parseBrace() {
        let node = parseUnary();
        while (matchPunc('{')) {
            if (matchPunc('}')) {
                node = { type: 'ANY', nonNeg: false, isPos: false };
                continue;
            }
            markStrUse(node);
            let hasColon = false;
            if (!matchPunc(':')) {
                const st = parseOr();
                markNumUse(st);
                if (matchPunc(':')) {
                    hasColon = true;
                    if (!(peek() && peek().type === 'PUNC' && peek().value === '}')) {
                        markNumUse(parseOr());
                    }
                }
            } else {
                hasColon = true;
                if (!(peek() && peek().type === 'PUNC' && peek().value === '}')) {
                    markNumUse(parseOr());
                }
            }
            matchPunc('}');
            node = { type: 'ANY', nonNeg: false, isPos: false, isStrLit: hasColon };
        }
        return node;
    }

    function parseUnary() {
        const t = peek();
        if (t && t.type === 'OP' && (t.value === '-' || t.value === '~' || t.value === '!')) {
            const op = consume().value;
            const operand = parseUnary();
            markNumUse(operand);
            if (op === '!') return { type: 'INT', nonNeg: true, isPos: false, isBool: true };
            if (operand.isIntConst) {
                const v = -operand.intVal;
                return { type: 'INT', nonNeg: v >= 0, isPos: v >= 1, isIntConst: true, intVal: v };
            }
            return { type: operand.type === 'INT' ? 'INT' : 'ANY', nonNeg: false, isPos: false };
        }
        return parsePostfix();
    }

    function parsePostfix() {
        let node = parsePrimary();
        while (true) {
            if (matchPunc('[')) {
                const arrKey = node.identKey || null;
                if (matchPunc(']')) {
                    node = { type: 'ANY', nonNeg: false, isPos: false, isArrVal: true, arrKey: arrKey };
                    continue;
                }
                if (!matchPunc(':')) {
                    const first = parseOr();
                    if (matchPunc(':')) {
                        markNumUse(first);
                        if (!(peek() && peek().type === 'PUNC' && peek().value === ']')) {
                            markNumUse(parseOr());
                        }
                        matchPunc(']');
                        node = { type: 'ANY', nonNeg: false, isPos: false, isArrVal: true };
                        continue;
                    }
                    const indices = [first];
                    if (matchPunc(';')) {
                        indices.push(parseOr());
                        while (matchPunc(';')) indices.push(parseOr());
                    } else {
                        while (matchPunc(',')) indices.push(parseOr());
                    }
                    matchPunc(']');

                    const isDictTarget = arrKey && scopeCtx.knownDicts && scopeCtx.knownDicts.has(arrKey);
                    if (isDictTarget) {
                        node = { type: 'ANY', nonNeg: false, isPos: false };
                    } else {
                        for (let k = 0; k < indices.length; k++) markNumUse(indices[k]);
                        if (arrKey) {
                            const ae = resolveOptArrEntry(arrKey, scopeCtx, optState);
                            if (indices.length > 1) {
                                if (ae) { ae.is1D = false; ae.elemType = 'ANY'; ae.elemNonNeg = false; }
                                node = { type: 'ANY', nonNeg: false, isPos: false };
                            } else {
                                const elemT = (ae && ae.is1D) ? ae.elemType : 'ANY';
                                const elemNN = Boolean(ae && ae.is1D && ae.elemType === 'INT' && ae.elemNonNeg);
                                node = { type: elemT, nonNeg: elemNN, isPos: false, arrElemKey: arrKey };
                            }
                        } else {
                            node = { type: 'ANY', nonNeg: false, isPos: false };
                        }
                    }
                    continue;
                } else {
                    if (!(peek() && peek().type === 'PUNC' && peek().value === ']')) {
                        markNumUse(parseOr());
                    }
                    matchPunc(']');
                    node = { type: 'ANY', nonNeg: false, isPos: false, isArrVal: true };
                    continue;
                }
            }
            if (matchPunc('{')) {
                if (matchPunc('}')) {
                    node = { type: 'ANY', nonNeg: false, isPos: false };
                    continue;
                }
                markStrUse(node);
                if (!matchPunc(':')) {
                    markNumUse(parseOr());
                    if (matchPunc(':')) {
                        if (!(peek() && peek().type === 'PUNC' && peek().value === '}')) markNumUse(parseOr());
                    }
                } else if (!(peek() && peek().type === 'PUNC' && peek().value === '}')) {
                    markNumUse(parseOr());
                }
                matchPunc('}');
                node = { type: 'ANY', nonNeg: false, isPos: false };
                continue;
            }
            break;
        }
        return node;
    }

    function parsePrimary() {
        const t = peek();
        if (!t) return { type: 'ANY', nonNeg: false, isPos: false };

        if (matchPunc('(')) {
            if (matchPunc(')')) return { type: 'ANY', nonNeg: false, isPos: false };
            const inner = parseOr();
            matchPunc(')');
            return inner;
        }
        if (t.type === 'ARRAY_LITERAL_RAW') {
            consume();
            const raw = t.raw;
            const inner = cleanText(raw.slice(1, -1));
            let is1D = true;
            let allInt = true;
            let allNonNeg = true;
            if (inner !== '') {
                const parts = splitTopLevelComma(inner);
                for (let i = 0; i < parts.length; i++) {
                    const p = cleanText(parts[i]);
                    if (p.startsWith('[')) { is1D = false; allInt = false; allNonNeg = false; }
                    else if (p.startsWith('{')) { allInt = false; allNonNeg = false; }
                    else if (p.startsWith('$')) {
                        const sub = analyzeExprForOpt(p.slice(1), scopeCtx, optState, recordUsage, null);
                        if (sub.type !== 'INT') allInt = false;
                        if (!sub.nonNeg) allNonNeg = false;
                    } else if (isCanonicalSafeIntLiteral(p)) {
                        if (Number(p) < 0) allNonNeg = false;
                    } else {
                        allInt = false;
                        allNonNeg = false;
                    }
                }
            }
            return { type: 'ANY', nonNeg: false, isPos: false, isArrLit: true, arrLitIs1D: is1D, arrLitAllInt: allInt, arrLitAllNonNeg: allNonNeg };
        }
        if (t.type === 'JSON_LITERAL') {
            consume();
            return { type: 'ANY', nonNeg: false, isPos: false };
        }
        if (t.type === 'STRING') {
            consume();
            return { type: 'ANY', nonNeg: false, isPos: false, isStrLit: true };
        }
        if (t.type === 'NUMBER') {
            consume();
            if (isCanonicalSafeIntLiteral(t.value)) {
                const numV = Number(t.value);
                return { type: 'INT', nonNeg: numV >= 0, isPos: numV >= 1, isIntConst: true, intVal: numV };
            }
            return { type: 'ANY', nonNeg: false, isPos: false };
        }
        if (t.type === 'IDENT') {
            consume();
            const key = normalizeCasicIdent(t.value);
            if (matchPunc('(')) {
                const args = [];
                if (!matchPunc(')')) {
                    args.push(parseOr());
                    while (matchPunc(',')) args.push(parseOr());
                    matchPunc(')');
                }
                const normFn = normalizeFunctionName(key);

                if (normFn === 'var') {
                    optState.enabled = false;
                    return { type: 'ANY', nonNeg: false, isPos: false };
                }

                // ビット演算系組み込み関数の型推論
                if (normFn === 'bit') {
                    for (let a = 0; a < args.length; a++) markNumUse(args[a]);
                    if (args.length <= 1) {
                        return { type: 'ANY', nonNeg: false, isPos: false, isStrLit: true };
                    }
                    return { type: 'INT', nonNeg: true, isPos: false };
                }
                if (normFn === 'comb') {
                    for (let a = 0; a < args.length; a++) markNumUse(args[a]);
                    const allInt = args.length >= 2 && args.every(function(a) { return a.type === 'INT'; });
                    return { type: allInt ? 'INT' : 'ANY', nonNeg: allInt, isPos: false };
                }
                if (normFn === 'next_comb') {
                    if (args.length >= 1) markNumUse(args[0]);
                    const ok = args.length >= 1 && args[0].type === 'INT';
                    return { type: ok ? 'INT' : 'ANY', nonNeg: ok, isPos: false };
                }
                if (normFn === 'quad' || normFn === 'log' || normFn === 'log2' || normFn === 'log10') {
                    for (let a = 0; a < args.length; a++) markNumUse(args[a]);
                    return { type: 'ANY', nonNeg: false, isPos: false };
                }
                if (normFn === 'pow') {
                    for (let a = 0; a < args.length; a++) markNumUse(args[a]);
                    if (args.length >= 3 && args[0].type === 'INT' && args[1].type === 'INT' && args[2].type === 'INT') {
                        return { type: 'INT', nonNeg: true, isPos: false };
                    }
                    return { type: 'ANY', nonNeg: false, isPos: false };
                }

                if (OPT_STRING_ONLY_FUNCS.has(normFn)) {
                    for (let a = 0; a < args.length; a++) markStrUse(args[a]);
                    return { type: 'ANY', nonNeg: false, isPos: false };
                }
                if (normFn === 'len') {
                    if (args.length === 1 && !args[0].isArrVal) markStrUse(args[0]);
                    return { type: 'INT', nonNeg: true, isPos: false };
                }
                if (normFn === 'ord') {
                    if (args.length >= 1) markStrUse(args[0]);
                    return { type: 'INT', nonNeg: true, isPos: false };
                }
                if (normFn === 'find') {
                    if (args.length >= 1 && !args[0].isArrVal) markStrUse(args[0]);
                    if (args.length >= 3) markNumUse(args[2]);
                    return { type: 'INT', nonNeg: true, isPos: false };
                }
                if (normFn === 'bs') {
                    if (args.length >= 2) markNumUse(args[1]);
                    return { type: 'INT', nonNeg: true, isPos: false };
                }
                if (OPT_INT_RETURN_FUNCS.has(normFn)) {
                    if (normFn === 'not' && args.length >= 1) markNumUse(args[0]);
                    return { type: 'INT', nonNeg: true, isPos: false };
                }
                if (normFn === 'num') {
                    if (args.length >= 1) markNumUse(args[0]);
                    return { type: 'ANY', nonNeg: false, isPos: false };
                }
                if (normFn === 'round' || normFn === 'floor' || normFn === 'ceil' || normFn === 'trunc') {
                    if (args.length >= 1) markNumUse(args[0]);
                    if (args.length >= 1 && args[0].type === 'INT' && (args.length === 1 || (args.length >= 2 && args[1].isIntConst && args[1].intVal >= 0))) {
                        return { type: 'INT', nonNeg: Boolean(args[0] && args[0].nonNeg), isPos: false };
                    }
                    return { type: 'ANY', nonNeg: false, isPos: false };
                }
                if (OPT_INT_IF_INT_ARGS_FUNCS.has(normFn)) {
                    for (let a = 0; a < args.length; a++) markNumUse(args[a]);
                    if (args.length === 1 && args[0].isArrVal && args[0].arrKey) {
                        const ae = resolveOptArrEntry(args[0].arrKey, scopeCtx, optState);
                        if (ae) ae.hasNumUse = true;
                        const ok = Boolean(ae && ae.is1D && ae.elemType === 'INT');
                        const nn = normFn === 'abs' || Boolean(ok && ae.elemNonNeg);
                        return { type: ok ? 'INT' : 'ANY', nonNeg: nn, isPos: false };
                    }
                    const allInt = args.length > 0 && args.every(function(a) { return a.type === 'INT'; });
                    let nn = false;
                    if (allInt) {
                        if (normFn === 'abs') nn = true;
                        else if (normFn === 'band') nn = args.some(function(a) { return a.nonNeg; });
                        else if (normFn === 'bnot') nn = false;
                        else nn = args.every(function(a) { return a.nonNeg; });
                    }
                    return { type: allInt ? 'INT' : 'ANY', nonNeg: nn, isPos: false };
                }
                if (normFn === 'if') {
                    if (args.length >= 1) markNumUse(args[0]);
                    const ok = args.length >= 3 && args[1].type === 'INT' && args[2].type === 'INT';
                    return { type: ok ? 'INT' : 'ANY', nonNeg: Boolean(ok && args[1].nonNeg && args[2].nonNeg), isPos: Boolean(ok && args[1].isPos && args[2].isPos) };
                }
                if (normFn === 'rand') {
                    if (args.length === 0) return { type: 'INT', nonNeg: true, isPos: false };
                    if (args.length === 1 && !args[0].isArrVal && !args[0].isArrLit) {
                        markNumUse(args[0]);
                        return { type: 'INT', nonNeg: true, isPos: false };
                    }
                    if (args.length >= 2) {
                        markNumUse(args[0]);
                        markNumUse(args[1]);
                        return { type: 'INT', nonNeg: Boolean(args[0].nonNeg && args[1].nonNeg), isPos: Boolean(args[0].isPos && args[1].isPos) };
                    }
                    return { type: 'ANY', nonNeg: false, isPos: false };
                }
                if (normFn === 'grid') {
                    for (let a = 1; a < args.length; a++) markNumUse(args[a]);
                    return {
                        type: 'ANY',
                        nonNeg: false,
                        isPos: false,
                        isGridCall: true,
                        gridDims: Math.max(0, args.length - 1),
                        gridFillInt: Boolean(args.length >= 1 && args[0].type === 'INT'),
                        gridFillNonNeg: Boolean(args.length >= 1 && args[0].nonNeg)
                    };
                }
                if (normFn === 'flat') {
                    return { type: 'ANY', nonNeg: false, isPos: false, isArrLit: true, arrLitIs1D: true, arrLitAllInt: false, arrLitAllNonNeg: false };
                }

                // ユーザー定義関数呼び出し
                if (!BUILTIN_FUNCTION_NAMES.has(normFn)) {
                    const resolvedKey = resolveOptFuncKey(key, scopeCtx, optState);
                    if (resolvedKey && optState.funcMeta[resolvedKey]) {
                        const fm = optState.funcMeta[resolvedKey];
                        if (recordUsage && scopeCtx.currentFuncKey && optState.funcMeta[scopeCtx.currentFuncKey]) {
                            optState.funcMeta[scopeCtx.currentFuncKey].calls.add(resolvedKey);
                        }
                        if (recordUsage) {
                            fm.callCount++;
                            for (let p = 0; p < fm.params.length; p++) {
                                const argRes = p < args.length ? args[p] : { type: 'ANY', nonNeg: false, isPos: false };
                                if (argRes.type !== 'INT') fm.paramHasNonIntCall[p] = true;
                                if (!argRes.nonNeg) fm.paramHasNegCall[p] = true;
                                if (!argRes.isPos) fm.paramHasNonPosCall[p] = true;
                            }
                        }
                        return { type: fm.retType || 'ANY', nonNeg: Boolean(fm.retNonNeg), isPos: false };
                    }
                }

                return { type: 'ANY', nonNeg: false, isPos: false };
            }

            if (key === 'true') return { type: 'INT', nonNeg: true, isPos: true, isIntConst: true, intVal: 1, isTrueLit: true };
            if (key === 'false') return { type: 'INT', nonNeg: true, isPos: false, isIntConst: true, intVal: 0 };

            const nextT = peek();
            if (nextT && nextT.type === 'PUNC' && nextT.value === '[') {
                return { type: 'ANY', nonNeg: false, isPos: false, identKey: key };
            }

            const ve = resolveOptVarEntry(key, scopeCtx, optState);
            if (ve) {
                return { type: ve.type, nonNeg: ve.nonNeg, isPos: ve.isPos, identKey: key };
            }
            return { type: 'ANY', nonNeg: false, isPos: false, identKey: key };
        }

        consume();
        return { type: 'ANY', nonNeg: false, isPos: false };
    }

    const res = parseOr();
    if (expectedContext === 'num') markNumUse(res);
    else if (expectedContext === 'str') markStrUse(res);
    return res;
}

// ==========================================
// 2. プログラム全体の楽観的固定点型推論 & 関数メタ収集
// ==========================================

function checkFuncEndsWithUnconditionalReturn(fm) {
    if (fm.isSingleLine) {
        const stmts = splitStatementsByColon(fm.inlineCode);
        if (stmts.length === 0) return { ok: false, retExpr: null };
        const last = cleanText(stmts[stmts.length - 1]);
        const cLen = readCommandWordLength(last);
        if (cLen > 0 && normalizeCommandName(last.slice(0, cLen).toLowerCase()) === 'return') {
            return { ok: true, retExpr: cleanText(last.slice(cLen)) };
        }
        return { ok: false, retExpr: null };
    }

    let lastLineIdx = -1;
    for (let i = fm.bodyLines.length - 1; i >= 0; i--) {
        if (cleanText(stripLineComment(fm.bodyLines[i])) !== '') {
            lastLineIdx = i;
            break;
        }
    }
    if (lastLineIdx === -1) return { ok: false, retExpr: null };
    const lineInfo = (fm.bodyCf && fm.bodyCf.lineInfos[lastLineIdx]) ? fm.bodyCf.lineInfos[lastLineIdx] : { kind: 'normal' };
    if (lineInfo.kind !== 'normal') return { ok: false, retExpr: null };

    const stmts = splitStatementsByColon(fm.bodyLines[lastLineIdx]);
    if (stmts.length === 0) return { ok: false, retExpr: null };
    const last = cleanText(stmts[stmts.length - 1]);
    const cLen = readCommandWordLength(last);
    if (cLen > 0 && normalizeCommandName(last.slice(0, cLen).toLowerCase()) === 'return') {
        return { ok: true, retExpr: cleanText(last.slice(cLen)), lastLineIdx: lastLineIdx, lastStmtIdx: stmts.length - 1 };
    }
    return { ok: false, retExpr: null };
}

function collectFunctionDefsForOpt(parsedFiles, optState) {
    for (let f = 0; f < parsedFiles.length; f++) {
        const pf = parsedFiles[f];
        const ns = pf.file.namespacePrefix || '';
        const lines = pf.lines;
        const cf = pf.cf;
        let idx = 0;
        while (idx < lines.length) {
            const info = cf.lineInfos[idx] || { kind: 'normal' };
            if (info.kind === 'fun_single' || info.kind === 'fun_multi') {
                const fnKey = normalizeCasicIdent(info.funcName || info.funcNameLower);
                const fullKey = ns ? (ns + '.' + fnKey) : fnKey;
                const normParams = (info.params || []).map(normalizeCasicIdent);
                const bodyLines = info.kind === 'fun_multi' ? lines.slice(idx + 1, info.block.endLine) : [];
                const fm = {
                    fullKey: fullKey,
                    ns: ns,
                    params: normParams,
                    paramSet: new Set(normParams),
                    paramMutated: new Set(),
                    isSingleLine: info.kind === 'fun_single',
                    inlineCode: info.kind === 'fun_single' ? (info.inlineCode || '') : '',
                    bodyLines: bodyLines,
                    bodyCf: info.kind === 'fun_multi' ? buildControlFlowStructure(bodyLines, 1, false, ns, '') : null,
                    calls: new Set(),
                    callCount: 0,
                    isRecursive: false,
                    hasAsync: false,
                    hasLocalCollection: false,
                    hasLoop: false,
                    hasReturn: false,
                    returnCount: 0,
                    tailReturnInfo: null,
                    localVars: Object.create(null),
                    localArrs: Object.create(null),
                    paramHasNonIntCall: normParams.map(function() { return false; }),
                    paramHasNegCall: normParams.map(function() { return false; }),
                    paramHasNonPosCall: normParams.map(function() { return false; }),
                    paramTypes: normParams.map(function() { return 'INT'; }),
                    paramNonNeg: normParams.map(function() { return true; }),
                    retHasNonInt: false,
                    retHasInt: false,
                    retHasNeg: false,
                    retType: 'INT',
                    retNonNeg: true,
                    isPureExprInline: false,
                    exprInlineStr: null,
                    paramUseCounts: Object.create(null),
                    isStmtInline: false,
                    isTailReturnInline: false
                };
                fm.tailReturnInfo = checkFuncEndsWithUnconditionalReturn(fm);
                for (let p = 0; p < normParams.length; p++) {
                    getOrCreateVarEntry(fm.localVars, normParams[p]);
                }
                optState.funcMeta[fullKey] = fm;
                idx = info.kind === 'fun_multi' ? (info.block.endLine + 1) : (idx + 1);
                continue;
            }
            idx++;
        }
    }
}

function scanStmtForOpt(stmtRaw, scopeCtx, optState, recordUsage) {
    const trimmed = cleanText(stmtRaw);
    if (!trimmed) return;

    if (trimmed.slice(0, 3).toLowerCase() === 'var' && extractParenHead(trimmed.slice(3))) {
        optState.enabled = false;
        return;
    }

    if (isVarStartChar(trimmed[0])) {
        let i = 1;
        while (i < trimmed.length && isIdentPartChar(trimmed[i])) i++;
        const ident = trimmed.slice(0, i);
        const keyIdent = normalizeCasicIdent(ident);
        const afterIdent = cleanText(trimmed.slice(i));

        if (afterIdent.startsWith('{}')) {
            const op = matchAssignmentOp(cleanText(afterIdent.slice(2)));
            if (op) {
                scopeCtx.knownDicts.add(keyIdent);
                if (scopeCtx.inFunction && keyIdent.startsWith('_') && scopeCtx.fnMeta) {
                    scopeCtx.fnMeta.hasLocalCollection = true;
                }
                const rhsRaw = cleanText(afterIdent.slice(2)).slice(op.length);
                analyzeExprForOpt(rhsRaw, scopeCtx, optState, recordUsage, null);
                return;
            }
        }

        if (afterIdent.startsWith('[')) {
            let depth = 0, q = null, closeIdx = -1;
            for (let j = 0; j < afterIdent.length; j++) {
                const c = afterIdent[j];
                if ((c === '"' || c === "'") && afterIdent[j - 1] !== CHAR_BSLASH) {
                    if (!q) q = c; else if (q === c) q = null;
                } else if (!q) {
                    if (c === '[') depth++;
                    else if (c === ']') { depth--; if (depth === 0) { closeIdx = j; break; } }
                }
            }
            if (closeIdx !== -1) {
                const inside = cleanText(afterIdent.slice(1, closeIdx));
                const op = matchAssignmentOp(cleanText(afterIdent.slice(closeIdx + 1)));
                if (op) {
                    const rhsRaw = cleanText(cleanText(afterIdent.slice(closeIdx + 1)).slice(op.length));
                    if (scopeCtx.knownDicts.has(keyIdent)) {
                        analyzeExprForOpt(inside, scopeCtx, optState, recordUsage, null);
                        analyzeExprForOpt(rhsRaw, scopeCtx, optState, recordUsage, null);
                        return;
                    }
                    if (scopeCtx.inFunction && keyIdent.startsWith('_') && scopeCtx.fnMeta) {
                        scopeCtx.fnMeta.hasLocalCollection = true;
                    }
                    const ae = resolveOptArrEntry(keyIdent, scopeCtx, optState);
                    const rhsRes = analyzeExprForOpt(rhsRaw, scopeCtx, optState, recordUsage, (op === '+=' || op === '-=' || op === '*=' || op === '/=' || op === '%=') ? 'num' : null);

                    if (inside === '') {
                        if (op === '=') {
                            if (rhsRaw === '') {
                                // 空配列初期化
                            } else if (rhsRes.isGridCall) {
                                if (rhsRes.gridDims !== 1) { ae.is1D = false; ae.hasNonIntWrite = true; ae.hasNegWrite = true; }
                                else if (rhsRes.gridFillInt) { ae.hasIntWrite = true; if (!rhsRes.gridFillNonNeg) ae.hasNegWrite = true; }
                                else { ae.hasNonIntWrite = true; ae.hasNegWrite = true; }
                            } else if (rhsRes.isArrLit) {
                                if (!rhsRes.arrLitIs1D) { ae.is1D = false; ae.hasNonIntWrite = true; ae.hasNegWrite = true; }
                                else if (rhsRes.arrLitAllInt) { ae.hasIntWrite = true; if (!rhsRes.arrLitAllNonNeg) ae.hasNegWrite = true; }
                                else { ae.hasNonIntWrite = true; ae.hasNegWrite = true; }
                            } else if (rhsRes.isArrVal && rhsRes.arrKey) {
                                const srcAe = resolveOptArrEntry(rhsRes.arrKey, scopeCtx, optState);
                                if (!srcAe || !srcAe.is1D) { ae.is1D = false; ae.hasNonIntWrite = true; ae.hasNegWrite = true; }
                                else if (srcAe.elemType === 'INT') { ae.hasIntWrite = true; if (!srcAe.elemNonNeg) ae.hasNegWrite = true; }
                                else { ae.hasNonIntWrite = true; ae.hasNegWrite = true; }
                            } else {
                                ae.is1D = false;
                                ae.hasNonIntWrite = true;
                                ae.hasNegWrite = true;
                            }
                        } else if (op === '+=') {
                            if (rhsRes.isArrLit || rhsRes.isArrVal || rhsRes.isGridCall) {
                                ae.is1D = false;
                                ae.hasNonIntWrite = true;
                                ae.hasNegWrite = true;
                            } else if (rhsRes.type === 'INT') {
                                ae.hasIntWrite = true;
                                if (!rhsRes.nonNeg) ae.hasNegWrite = true;
                            } else {
                                ae.hasNonIntWrite = true;
                                ae.hasNegWrite = true;
                            }
                        }
                    } else {
                        const idxInfo = parseBracketIndexExprList(inside);
                        for (let k = 0; k < idxInfo.exprs.length; k++) {
                            analyzeExprForOpt(idxInfo.exprs[k], scopeCtx, optState, recordUsage, 'num');
                        }
                        if (idxInfo.exprs.length > 1) {
                            ae.is1D = false;
                            ae.hasNonIntWrite = true;
                            ae.hasNegWrite = true;
                        } else {
                            if (op === '&=' || op === '/.=') {
                                ae.hasNonIntWrite = true;
                                ae.hasNegWrite = true;
                                if (op === '&=') ae.hasStrUse = true;
                            } else if (op === '=') {
                                if (rhsRaw === '' || rhsRes.type !== 'INT') {
                                    ae.hasNonIntWrite = true;
                                    ae.hasNegWrite = true;
                                } else {
                                    ae.hasIntWrite = true;
                                    if (!rhsRes.nonNeg) ae.hasNegWrite = true;
                                }
                            } else {
                                if (rhsRaw === '' || rhsRes.type === 'INT') ae.hasIntWrite = true;
                                else ae.hasNonIntWrite = true;
                                ae.hasNumUse = true;
                                if (op === '-=') ae.hasNegWrite = true;
                                else if (op === '%=') { /* 剰余は非負 */ }
                                else if (rhsRaw !== '' && !rhsRes.nonNeg) ae.hasNegWrite = true;
                            }
                        }
                    }
                    return;
                }
            }
        }

        if (!COMMAND_KEYWORDS.has(keyIdent)) {
            const op = matchAssignmentOp(afterIdent);
            if (op) {
                if (scopeCtx.inFunction && scopeCtx.fnMeta && scopeCtx.paramSet && scopeCtx.paramSet.has(keyIdent)) {
                    scopeCtx.fnMeta.paramMutated.add(keyIdent);
                }
                const rhsRaw = cleanText(afterIdent.slice(op.length));
                const ve = resolveOptVarEntry(keyIdent, scopeCtx, optState);
                const rhsRes = analyzeExprForOpt(rhsRaw, scopeCtx, optState, recordUsage, (op === '+=' || op === '-=' || op === '*=' || op === '/=' || op === '%=') ? 'num' : (op === '&=' ? 'str' : null));
                if (ve) {
                    if (op === '&=' || op === '/.=') {
                        ve.hasNonIntWrite = true;
                        ve.hasNegWrite = true;
                        ve.hasNonPosWrite = true;
                        if (op === '&=') ve.hasStrUse = true;
                    } else if (op === '=') {
                        if (rhsRaw === '' || rhsRes.type !== 'INT') {
                            ve.hasNonIntWrite = true;
                            ve.hasNegWrite = true;
                            ve.hasNonPosWrite = true;
                        } else {
                            ve.hasIntWrite = true;
                            if (!rhsRes.nonNeg) ve.hasNegWrite = true;
                            if (!rhsRes.isPos) ve.hasNonPosWrite = true;
                        }
                    } else {
                        if (rhsRaw === '' || rhsRes.type === 'INT') ve.hasIntWrite = true;
                        else ve.hasNonIntWrite = true;
                        ve.hasNumUse = true;
                        ve.hasNonPosWrite = true;
                        if (op === '-=') ve.hasNegWrite = true;
                        else if (op === '%=') { /* 剰余は非負 */ }
                        else if (rhsRaw !== '' && !rhsRes.nonNeg) ve.hasNegWrite = true;
                    }
                }
                return;
            }
        }
    }

    const identEnd = (typeof readFunctionPathLength === 'function') ? readFunctionPathLength(trimmed) : 0;
    const firstWordKey = identEnd > 0 ? normalizeCasicIdent(trimmed.slice(0, identEnd)) : '';
    const restAfterIdent = identEnd > 0 ? cleanText(trimmed.slice(identEnd)) : '';
    if (firstWordKey !== '' && restAfterIdent.startsWith('(') && !COMMAND_KEYWORDS.has(firstWordKey)) {
        analyzeExprForOpt(trimmed, scopeCtx, optState, recordUsage, null);
        return;
    }

    const cmdLen = readCommandWordLength(trimmed);
    if (cmdLen === 0) return;
    const rawCmd = normalizeCasicIdent(trimmed.slice(0, cmdLen));
    const cmdLower = normalizeCommandName(rawCmd);
    const rest = cleanText(trimmed.slice(cmdLen));

    if (scopeCtx.fnMeta && (cmdLower === 'game' || cmdLower === 'frame' || cmdLower === 'wait' || cmdLower === 'stop' || cmdLower === 'fetch')) {
        scopeCtx.fnMeta.hasAsync = true;
    }

    if (cmdLower === 'return') {
        if (scopeCtx.fnMeta) {
            scopeCtx.fnMeta.hasReturn = true;
            scopeCtx.fnMeta.returnCount++;
        }
        const retRes = analyzeExprForOpt(rest, scopeCtx, optState, recordUsage, null);
        if (scopeCtx.fnMeta) {
            if (rest === '' || retRes.type !== 'INT') {
                scopeCtx.fnMeta.retHasNonInt = true;
                scopeCtx.fnMeta.retHasNeg = true;
            } else {
                scopeCtx.fnMeta.retHasInt = true;
                if (!retRes.nonNeg) scopeCtx.fnMeta.retHasNeg = true;
            }
        }
        return;
    }

    if (cmdLower === 'for') {
        if (scopeCtx.fnMeta) scopeCtx.fnMeta.hasLoop = true;
        const paren = extractParenHead(rest);
        if (paren) {
            const parts = splitTopLevelComma(paren.inside);
            if (parts.length === 1) {
                analyzeExprForOpt(parts[0], scopeCtx, optState, recordUsage, 'num');
            } else if (parts.length >= 2) {
                const pKey = normalizeCasicIdent(parts[0]);
                if (scopeCtx.inFunction && scopeCtx.fnMeta && scopeCtx.paramSet && scopeCtx.paramSet.has(pKey)) {
                    scopeCtx.fnMeta.paramMutated.add(pKey);
                }
                const ve = resolveOptVarEntry(parts[0], scopeCtx, optState);
                if (ve) { ve.isLoopVar = true; ve.hasIntWrite = true; }
                analyzeExprForOpt(parts[1], scopeCtx, optState, recordUsage, 'num');
            }
            if (paren.after) {
                const subs = splitStatementsByColon(paren.after);
                for (let s = 0; s < subs.length; s++) scanStmtForOpt(subs[s], scopeCtx, optState, recordUsage);
            }
        }
        return;
    }

    if (cmdLower === 'while') {
        if (scopeCtx.fnMeta) scopeCtx.fnMeta.hasLoop = true;
        const paren = extractParenHead(rest);
        if (paren) {
            analyzeExprForOpt(paren.inside, scopeCtx, optState, recordUsage, 'num');
            if (paren.after) {
                const subs = splitStatementsByColon(paren.after);
                for (let s = 0; s < subs.length; s++) scanStmtForOpt(subs[s], scopeCtx, optState, recordUsage);
            }
        }
        return;
    }

    if (cmdLower === 'if' || (cmdLower === 'else' && rest.startsWith('('))) {
        const paren = extractParenHead(rest);
        if (paren) {
            analyzeExprForOpt(paren.inside, scopeCtx, optState, recordUsage, 'num');
            if (paren.after) {
                const subs = splitStatementsByColon(paren.after);
                for (let s = 0; s < subs.length; s++) scanStmtForOpt(subs[s], scopeCtx, optState, recordUsage);
            }
        }
        return;
    }

    if (cmdLower === 'after') {
        if (scopeCtx.fnMeta) scopeCtx.fnMeta.hasLoop = true;
        const paren = extractParenHead(rest);
        if (paren && paren.after) {
            const subs = splitStatementsByColon(paren.after);
            for (let s = 0; s < subs.length; s++) scanStmtForOpt(subs[s], scopeCtx, optState, recordUsage);
        }
        return;
    }

    if (cmdLower === 'in') {
        const parsed = parseCommandOptionAndTarget(rest);
        const hasCustomSep = (parsed.optStr !== null && cleanText(parsed.optStr) !== '');
        const targets = splitInTargetList(parsed.targetStr);
        for (let t = 0; t < targets.length; t++) {
            const spec = parseArrayTargetSpec(targets[t]);
            if (spec.hasExplicitBrackets) {
                const ae = resolveOptArrEntry(spec.name, scopeCtx, optState);
                ae.hasNegWrite = true;
                if (spec.bracketInside) {
                    const dimInfo = parseBracketIndexExprList(spec.bracketInside);
                    for (let d = 0; d < dimInfo.exprs.length; d++) {
                        if (dimInfo.exprs[d] !== '') analyzeExprForOpt(dimInfo.exprs[d], scopeCtx, optState, recordUsage, 'num');
                    }
                    if (dimInfo.exprs.length > 1) {
                        ae.is1D = false;
                        ae.hasNonIntWrite = true;
                    } else if (hasCustomSep) {
                        ae.hasNonIntWrite = true;
                    } else {
                        ae.fromIn = true;
                    }
                } else {
                    if (hasCustomSep) ae.hasNonIntWrite = true;
                    else ae.fromIn = true;
                }
            } else {
                const ve = resolveOptVarEntry(targets[t], scopeCtx, optState);
                if (ve) {
                    ve.hasNegWrite = true;
                    ve.hasNonPosWrite = true;
                    if (hasCustomSep) ve.hasNonIntWrite = true;
                    else ve.fromIn = true;
                }
            }
        }
        return;
    }

    if (cmdLower === 'charin' || cmdLower === 'allin' || cmdLower === 'fetch') {
        const parsed = parseCommandOptionAndTarget(rest);
        const args = splitCommandTargetArgs(parsed.targetStr);
        if (args.length >= 1) {
            const ve = resolveOptVarEntry(args[0], scopeCtx, optState);
            if (ve) { ve.hasNonIntWrite = true; ve.hasNegWrite = true; ve.hasNonPosWrite = true; ve.hasStrUse = true; }
        }
        return;
    }

    if (cmdLower === 'sort' || cmdLower === 'dsort' || cmdLower === 'rev') {
        const parsed = parseCommandOptionAndTarget(rest);
        const args = splitCommandTargetArgs(parsed.targetStr);
        for (let a = 0; a < args.length; a++) {
            const rawA = cleanText(args[a]);
            if (rawA.endsWith('[]') || args.length >= 2) {
                const ae = resolveOptArrEntry(rawA, scopeCtx, optState);
                if (ae && cmdLower === 'dsort') ae.hasStrUse = true;
            } else {
                const ve = resolveOptVarEntry(rawA, scopeCtx, optState);
                if (ve) { ve.hasNonIntWrite = true; ve.hasNegWrite = true; ve.hasNonPosWrite = true; ve.hasStrUse = true; }
            }
        }
        return;
    }

    if (cmdLower === 'push') {
        const parsed = parseCommandOptionAndTarget(rest);
        const args = splitCommandTargetArgs(parsed.targetStr);
        if (args.length > 0) {
            const first = cleanText(args[0]);
            if (first.endsWith('{}')) {
                scopeCtx.knownDicts.add(stripDictSuffix(first));
                return;
            }
            const spec = parseArrayTargetSpec(first);
            const ae = resolveOptArrEntry(spec.name, scopeCtx, optState);
            if (args.length >= 2) {
                const valRes = analyzeExprForOpt(args[1], scopeCtx, optState, recordUsage, null);
                if (valRes.isArrLit || valRes.isArrVal) {
                    if (spec.hasExplicitBrackets && spec.bracketInside === '') {
                        if (valRes.isArrLit && (!valRes.arrLitIs1D || !valRes.arrLitAllInt)) {
                            if (!valRes.arrLitIs1D) ae.is1D = false;
                            ae.hasNonIntWrite = true;
                            ae.hasNegWrite = true;
                        } else if (valRes.isArrVal && valRes.arrKey) {
                            const src = resolveOptArrEntry(valRes.arrKey, scopeCtx, optState);
                            if (!src || !src.is1D) { ae.is1D = false; ae.hasNonIntWrite = true; ae.hasNegWrite = true; }
                            else if (src.elemType !== 'INT') { ae.hasNonIntWrite = true; ae.hasNegWrite = true; }
                            else { ae.hasIntWrite = true; if (!src.elemNonNeg) ae.hasNegWrite = true; }
                        } else {
                            ae.hasIntWrite = true;
                            if (!valRes.arrLitAllNonNeg) ae.hasNegWrite = true;
                        }
                    } else {
                        ae.is1D = false;
                        ae.hasNonIntWrite = true;
                        ae.hasNegWrite = true;
                    }
                } else if (valRes.type === 'INT') {
                    ae.hasIntWrite = true;
                    if (!valRes.nonNeg) ae.hasNegWrite = true;
                } else {
                    ae.hasNonIntWrite = true;
                    ae.hasNegWrite = true;
                }
            } else {
                ae.hasNonIntWrite = true;
                ae.hasNegWrite = true;
            }
        }
        return;
    }

    if (cmdLower === 'replace') {
        const parsed = parseCommandOptionAndTarget(rest);
        const args = splitCommandTargetArgs(parsed.targetStr);
        if (args.length >= 2) {
            const spec = parseArrayTargetSpec(args[0]);
            if (args.length === 2 || spec.hasExplicitBrackets) {
                const ae = resolveOptArrEntry(spec.name, scopeCtx, optState);
                const valRes = analyzeExprForOpt(args[args.length - 1], scopeCtx, optState, recordUsage, null);
                if (valRes.type !== 'INT') { ae.hasNonIntWrite = true; ae.hasNegWrite = true; }
                else { ae.hasIntWrite = true; if (!valRes.nonNeg) ae.hasNegWrite = true; }
            } else {
                const ve = resolveOptVarEntry(spec.name, scopeCtx, optState);
                if (ve) { ve.hasNonIntWrite = true; ve.hasNegWrite = true; ve.hasNonPosWrite = true; ve.hasStrUse = true; }
            }
        }
        return;
    }

    if (cmdLower === 'out' || cmdLower === 'put') {
        if (rest !== '') {
            const parsed = parseCommandOptionAndTarget(rest);
            analyzeExprForOpt(parsed.targetStr, scopeCtx, optState, recordUsage, null);
        }
        return;
    }

    if (cmdLower === 'js') {
        optState.enabled = false;
        return;
    }

    if (rest !== '') {
        analyzeExprForOpt(rest, scopeCtx, optState, recordUsage, null);
    }
}

function scanLinesForOpt(lines, cf, scopeCtx, optState, recordUsage, functionsOnly) {
    let idx = 0;
    while (idx < lines.length) {
        const info = (cf && cf.lineInfos[idx]) ? cf.lineInfos[idx] : classifyControlLine(lines[idx]);
        if (info.kind === 'fun_single') { idx++; continue; }
        if (info.kind === 'fun_multi') { idx = info.block.endLine + 1; continue; }
        if (functionsOnly) { idx++; continue; }

        if (info.kind === 'for_multi') {
            if (scopeCtx.fnMeta) scopeCtx.fnMeta.hasLoop = true;
            const parts = splitTopLevelComma(info.condExpr);
            if (parts.length === 1) {
                analyzeExprForOpt(parts[0], scopeCtx, optState, recordUsage, 'num');
            } else if (parts.length >= 2) {
                const pKey = normalizeCasicIdent(parts[0]);
                if (scopeCtx.inFunction && scopeCtx.fnMeta && scopeCtx.paramSet && scopeCtx.paramSet.has(pKey)) {
                    scopeCtx.fnMeta.paramMutated.add(pKey);
                }
                const ve = resolveOptVarEntry(parts[0], scopeCtx, optState);
                if (ve) { ve.isLoopVar = true; ve.hasIntWrite = true; }
                analyzeExprForOpt(parts[1], scopeCtx, optState, recordUsage, 'num');
            }
            idx++;
            continue;
        }
        if (info.kind === 'while_multi') {
            if (scopeCtx.fnMeta) scopeCtx.fnMeta.hasLoop = true;
            analyzeExprForOpt(info.condExpr, scopeCtx, optState, recordUsage, 'num');
            idx++;
            continue;
        }
        if (info.kind === 'if_multi' || info.kind === 'else_cond_multi' || info.kind === 'elseif') {
            analyzeExprForOpt(info.condExpr, scopeCtx, optState, recordUsage, 'num');
            if (info.inlineCode) {
                const subs = splitStatementsByColon(info.inlineCode);
                for (let s = 0; s < subs.length; s++) scanStmtForOpt(subs[s], scopeCtx, optState, recordUsage);
            }
            idx++;
            continue;
        }
        if (info.kind === 'else') {
            if (info.inlineCode) {
                const subs = splitStatementsByColon(info.inlineCode);
                for (let s = 0; s < subs.length; s++) scanStmtForOpt(subs[s], scopeCtx, optState, recordUsage);
            }
            idx++;
            continue;
        }
        if (info.kind === 'after_multi') {
            if (scopeCtx.fnMeta) scopeCtx.fnMeta.hasLoop = true;
            idx++;
            continue;
        }
        if (info.kind === 'end') { idx++; continue; }

        const subs = splitStatementsByColon(lines[idx]);
        for (let s = 0; s < subs.length; s++) {
            scanStmtForOpt(subs[s], scopeCtx, optState, recordUsage);
        }
        idx++;
    }
}

function detectRecursiveFunctionsForOpt(optState) {
    const keys = Object.keys(optState.funcMeta);
    for (let i = 0; i < keys.length; i++) {
        const startKey = keys[i];
        const visited = new Set();
        const stack = Array.from(optState.funcMeta[startKey].calls);
        while (stack.length > 0) {
            const cur = stack.pop();
            if (cur === startKey) {
                optState.funcMeta[startKey].isRecursive = true;
                break;
            }
            if (!visited.has(cur) && optState.funcMeta[cur]) {
                visited.add(cur);
                optState.funcMeta[cur].calls.forEach(function(nxt) { stack.push(nxt); });
            }
        }
    }
}

function classifyInlineableFunctions(optState, ctx) {
    if (!optState.enabled || ctx.usesDynamicVar) return;
    const keys = Object.keys(optState.funcMeta);

    for (let i = 0; i < keys.length; i++) {
        const fm = optState.funcMeta[keys[i]];
        if (fm.isRecursive || fm.hasAsync || fm.hasLocalCollection || fm.hasLoop) continue;

        let singleStmt = null;
        if (fm.isSingleLine) {
            const stmts = splitStatementsByColon(fm.inlineCode);
            if (stmts.length === 1) singleStmt = cleanText(stmts[0]);
        } else {
            const nonEmpty = [];
            for (let l = 0; l < fm.bodyLines.length; l++) {
                const c = cleanText(stripLineComment(fm.bodyLines[l]));
                if (c !== '') nonEmpty.push(c);
            }
            if (nonEmpty.length === 1) {
                const stmts = splitStatementsByColon(nonEmpty[0]);
                if (stmts.length === 1) singleStmt = cleanText(stmts[0]);
            }
        }

        if (singleStmt) {
            const cLen = readCommandWordLength(singleStmt);
            if (cLen > 0 && normalizeCommandName(singleStmt.slice(0, cLen).toLowerCase()) === 'return') {
                const retExpr = cleanText(singleStmt.slice(cLen));
                if (retExpr !== '' && retExpr.length <= 200) {
                    try {
                        const toks = tokenizeExpressionForTranspile(retExpr);
                        const counts = Object.create(null);
                        let safe = true;
                        for (let t = 0; t < toks.length; t++) {
                            if (toks[t].type === 'IDENT') {
                                const k = normalizeCasicIdent(toks[t].value);
                                if (fm.paramSet.has(k)) counts[k] = (counts[k] || 0) + 1;
                                else if (k.startsWith('_')) safe = false;
                            }
                        }
                        if (safe) {
                            fm.isPureExprInline = true;
                            fm.exprInlineStr = retExpr;
                            fm.paramUseCounts = counts;
                        }
                    } catch (e) {
                    }
                }
            }
        }

        const effLines = fm.isSingleLine
            ? splitStatementsByColon(fm.inlineCode).length
            : fm.bodyLines.filter(function(l) { return cleanText(stripLineComment(l)) !== ''; }).length;

        if (!fm.isPureExprInline && !fm.hasReturn && effLines >= 1 && effLines <= 8) {
            fm.isStmtInline = true;
        }

        if (!fm.isPureExprInline && fm.returnCount === 1 && fm.tailReturnInfo && fm.tailReturnInfo.ok && effLines >= 1 && effLines <= 10) {
            fm.isTailReturnInline = true;
        }
    }
}

function finalizeOptTypesStep(optState, ctx) {
    let changed = false;

    function updateVarMap(vMap, isParamMap, fnMeta) {
        const keys = Object.keys(vMap);
        for (let i = 0; i < keys.length; i++) {
            const k = keys[i];
            const ve = vMap[k];
            let nextType = 'ANY';
            let nextNonNeg = false;
            let nextIsPos = false;

            if (optState.enabled && !ctx.usesDynamicVar && ve.type === 'INT') {
                const isGameSys = ctx.needsGameRuntime && GAME_SYS_VARS.has(k);
                if (!isGameSys && !ve.hasNonIntWrite && !ve.hasStrUse) {
                    if (isParamMap && fnMeta && fnMeta.paramSet.has(k)) {
                        const pIdx = fnMeta.params.indexOf(k);
                        if (fnMeta.callCount > 0 && !fnMeta.paramHasNonIntCall[pIdx]) {
                            nextType = 'INT';
                            nextNonNeg = Boolean(ve.nonNeg && !fnMeta.paramHasNegCall[pIdx] && !ve.hasNegWrite);
                            nextIsPos = Boolean(nextNonNeg && !fnMeta.paramHasNonPosCall[pIdx] && !ve.hasNonPosWrite);
                        }
                    } else if (ve.fromIn) {
                        if (ve.hasNumUse) {
                            nextType = 'INT';
                            nextNonNeg = false;
                            nextIsPos = false;
                        }
                    } else if (ve.hasIntWrite || ve.isLoopVar) {
                        nextType = 'INT';
                        nextNonNeg = Boolean(ve.nonNeg && !ve.hasNegWrite);
                        nextIsPos = Boolean(nextNonNeg && ve.isLoopVar && !ve.hasNonPosWrite);
                    }
                }
            }

            if (ve.type !== nextType || ve.nonNeg !== nextNonNeg || ve.isPos !== nextIsPos) {
                ve.type = nextType;
                ve.nonNeg = nextNonNeg;
                ve.isPos = nextIsPos;
                changed = true;
            }
        }
    }

    updateVarMap(optState.globalVars, false, null);

    const arrKeys = Object.keys(optState.globalArrs);
    for (let i = 0; i < arrKeys.length; i++) {
        const ae = optState.globalArrs[arrKeys[i]];
        let nextElemType = 'ANY';
        if (optState.enabled && !ctx.usesDynamicVar && ae.elemType === 'INT' && ae.is1D && !ae.hasNonIntWrite && !ae.hasStrUse) {
            if (ae.fromIn) {
                if (ae.hasNumUse) nextElemType = 'INT';
            } else if (ae.hasIntWrite) {
                nextElemType = 'INT';
            }
        }
        const nextElemNonNeg = Boolean(nextElemType === 'INT' && ae.elemNonNeg && !ae.hasNegWrite && !ae.fromIn);
        if (ae.elemType !== nextElemType || ae.elemNonNeg !== nextElemNonNeg) {
            ae.elemType = nextElemType;
            ae.elemNonNeg = nextElemNonNeg;
            changed = true;
        }
    }

    const fnKeys = Object.keys(optState.funcMeta);
    for (let i = 0; i < fnKeys.length; i++) {
        const fm = optState.funcMeta[fnKeys[i]];
        updateVarMap(fm.localVars, true, fm);
        for (let p = 0; p < fm.params.length; p++) {
            const pKey = fm.params[p];
            const ve = fm.localVars[pKey];
            const pt = ve ? ve.type : 'ANY';
            const pn = Boolean(ve && ve.nonNeg);
            if (fm.paramTypes[p] !== pt || fm.paramNonNeg[p] !== pn) {
                fm.paramTypes[p] = pt;
                fm.paramNonNeg[p] = pn;
                changed = true;
            }
        }
        const alwaysReturnsVal = Boolean(fm.tailReturnInfo && fm.tailReturnInfo.ok);
        const nextRet = (optState.enabled && !ctx.usesDynamicVar && fm.retType === 'INT' && alwaysReturnsVal && fm.retHasInt && !fm.retHasNonInt) ? 'INT' : 'ANY';
        const nextRetNonNeg = (nextRet === 'INT' && fm.retNonNeg && !fm.retHasNeg);
        if (fm.retType !== nextRet || fm.retNonNeg !== nextRetNonNeg) {
            fm.retType = nextRet;
            fm.retNonNeg = nextRetNonNeg;
            changed = true;
        }
    }

    return changed;
}

function analyzeProgramForOptimization(parsedFiles, ctx) {
    const optState = createEmptyOptState();
    if (ctx.usesDynamicVar) {
        optState.enabled = false;
        return optState;
    }

    collectFunctionDefsForOpt(parsedFiles, optState);
    const knownDicts = new Set(ctx.globalDicts);

    // 楽観的固定点反復（最大8パス・単調降下で確実に収束）
    for (let pass = 0; pass < 8; pass++) {
        const gvKeys = Object.keys(optState.globalVars);
        for (let i = 0; i < gvKeys.length; i++) {
            const v = optState.globalVars[gvKeys[i]];
            v.hasNumUse = false;
            v.hasStrUse = false;
            v.fromIn = false;
            v.hasNonIntWrite = false;
            v.hasIntWrite = false;
            v.hasNegWrite = false;
            v.hasNonPosWrite = false;
            v.isLoopVar = false;
        }
        const gaKeys = Object.keys(optState.globalArrs);
        for (let i = 0; i < gaKeys.length; i++) {
            const a = optState.globalArrs[gaKeys[i]];
            a.hasNumUse = false;
            a.hasStrUse = false;
            a.fromIn = false;
            a.hasNonIntWrite = false;
            a.hasIntWrite = false;
            a.hasNegWrite = false;
        }
        const fmKeys = Object.keys(optState.funcMeta);
        for (let i = 0; i < fmKeys.length; i++) {
            const fm = optState.funcMeta[fmKeys[i]];
            fm.callCount = 0;
            fm.returnCount = 0;
            fm.paramHasNonIntCall = fm.params.map(function() { return false; });
            fm.paramHasNegCall = fm.params.map(function() { return false; });
            fm.paramHasNonPosCall = fm.params.map(function() { return false; });
            fm.retHasNonInt = false;
            fm.retHasInt = false;
            fm.retHasNeg = false;
            const lvKeys = Object.keys(fm.localVars);
            for (let j = 0; j < lvKeys.length; j++) {
                const lv = fm.localVars[lvKeys[j]];
                lv.hasNumUse = false;
                lv.hasStrUse = false;
                lv.fromIn = false;
                lv.hasNonIntWrite = false;
                lv.hasIntWrite = false;
                lv.hasNegWrite = false;
                lv.hasNonPosWrite = false;
                lv.isLoopVar = false;
            }
        }

        for (let i = 0; i < parsedFiles.length; i++) {
            const pf = parsedFiles[i];
            if (!pf.isEntry) continue;
            const scopeCtx = {
                inFunction: false,
                currentNamespace: pf.file.namespacePrefix || '',
                currentFuncKey: null,
                fnMeta: null,
                paramSet: null,
                localVarMap: null,
                localArrMap: null,
                knownDicts: knownDicts
            };
            scanLinesForOpt(pf.lines, pf.cf, scopeCtx, optState, true, false);
        }

        for (let i = 0; i < fmKeys.length; i++) {
            const fm = optState.funcMeta[fmKeys[i]];
            const fnScopeCtx = {
                inFunction: true,
                currentNamespace: fm.ns,
                currentFuncKey: fm.fullKey,
                fnMeta: fm,
                paramSet: fm.paramSet,
                localVarMap: fm.localVars,
                localArrMap: fm.localArrs,
                knownDicts: knownDicts
            };
            if (fm.isSingleLine) {
                const stmts = splitStatementsByColon(fm.inlineCode);
                for (let s = 0; s < stmts.length; s++) {
                    scanStmtForOpt(stmts[s], fnScopeCtx, optState, true);
                }
            } else {
                scanLinesForOpt(fm.bodyLines, fm.bodyCf, fnScopeCtx, optState, true, false);
            }
        }

        const changed = finalizeOptTypesStep(optState, ctx);
        if (!optState.enabled) break;
        if (!changed && pass >= 1) break;
    }

    detectRecursiveFunctionsForOpt(optState);
    classifyInlineableFunctions(optState, ctx);
    return optState;
}

// ==========================================
// 3. 関数内ローカル化安全判定 & 型参照・ビット演算インライン展開ヘルパー
// ==========================================

function exprContainsIdentKey(exprStr, targetKey) {
    const s = cleanText(exprStr);
    if (!s) return false;
    try {
        const toks = tokenizeExpressionForTranspile(s);
        for (let i = 0; i < toks.length; i++) {
            if (toks[i].type === 'IDENT' && normalizeCasicIdent(toks[i].value) === targetKey) {
                return true;
            }
        }
    } catch (e) {
        return true;
    }
    return false;
}

function isVarAlwaysDefBeforeUseInFunc(fm, targetKey) {
    if (!fm) return false;
    const key = normalizeCasicIdent(targetKey);
    const lines = fm.isSingleLine ? [fm.inlineCode] : fm.bodyLines;
    const cf = fm.isSingleLine ? null : fm.bodyCf;

    for (let idx = 0; idx < lines.length; idx++) {
        const info = (cf && cf.lineInfos[idx]) ? cf.lineInfos[idx] : classifyControlLine(lines[idx]);
        if (info.kind === 'for_multi') {
            const parts = splitTopLevelComma(info.condExpr);
            if (parts.length >= 2 && normalizeCasicIdent(parts[0]) === key && !exprContainsIdentKey(parts[1], key)) {
                return true;
            }
            return false;
        }
        if (info.kind !== 'normal') return false;

        const stmts = splitStatementsByColon(lines[idx]);
        for (let s = 0; s < stmts.length; s++) {
            const st = cleanText(stmts[s]);
            if (!st) continue;

            if (isVarStartChar(st[0])) {
                let i = 1;
                while (i < st.length && isIdentPartChar(st[i])) i++;
                const identKey = normalizeCasicIdent(st.slice(0, i));
                const rest = cleanText(st.slice(i));
                const op = matchAssignmentOp(rest);
                if (identKey === key && op) {
                    if (op !== '=') return false;
                    const rhs = cleanText(rest.slice(op.length));
                    return !exprContainsIdentKey(rhs, key);
                }
            }
            if (exprContainsIdentKey(st, key)) return false;
        }
    }
    return false;
}

function getOptVarType(rawKey, ctx) {
    if (!ctx || !ctx.opt || !ctx.opt.enabled || ctx.usesDynamicVar) return 'ANY';
    const key = normalizeCasicIdent(rawKey);
    if (ctx.inlineParamMap && Object.prototype.hasOwnProperty.call(ctx.inlineParamMap, key)) {
        return ctx.inlineParamMap[key].isInt ? 'INT' : 'ANY';
    }
    if (ctx.inlineLocalMeta && Object.prototype.hasOwnProperty.call(ctx.inlineLocalMeta, key)) {
        return ctx.inlineLocalMeta[key].isInt ? 'INT' : 'ANY';
    }
    if (ctx.inFunction && ctx.fnMeta) {
        if (key.startsWith('_') || (ctx.paramSet && ctx.paramSet.has(key))) {
            const ve = ctx.fnMeta.localVars[key];
            return ve ? ve.type : 'ANY';
        }
    }
    const ve = ctx.opt.globalVars[key];
    return ve ? ve.type : 'ANY';
}

function isOptVarNonNeg(rawKey, ctx) {
    if (!ctx || !ctx.opt || !ctx.opt.enabled || ctx.usesDynamicVar) return false;
    const key = normalizeCasicIdent(rawKey);
    if (ctx.inlineParamMap && Object.prototype.hasOwnProperty.call(ctx.inlineParamMap, key)) {
        return Boolean(ctx.inlineParamMap[key].nonNeg);
    }
    if (ctx.inlineLocalMeta && Object.prototype.hasOwnProperty.call(ctx.inlineLocalMeta, key)) {
        return Boolean(ctx.inlineLocalMeta[key].nonNeg);
    }
    if (ctx.inFunction && ctx.fnMeta) {
        if (key.startsWith('_') || (ctx.paramSet && ctx.paramSet.has(key))) {
            const ve = ctx.fnMeta.localVars[key];
            return Boolean(ve && ve.nonNeg);
        }
    }
    const ve = ctx.opt.globalVars[key];
    return Boolean(ve && ve.nonNeg);
}

function isOptVarPos(rawKey, ctx) {
    if (!ctx || !ctx.opt || !ctx.opt.enabled || ctx.usesDynamicVar) return false;
    const key = normalizeCasicIdent(rawKey);
    if (ctx.inlineParamMap && Object.prototype.hasOwnProperty.call(ctx.inlineParamMap, key)) {
        return Boolean(ctx.inlineParamMap[key].isPos);
    }
    if (ctx.inlineLocalMeta && Object.prototype.hasOwnProperty.call(ctx.inlineLocalMeta, key)) {
        return Boolean(ctx.inlineLocalMeta[key].isPos);
    }
    if (ctx.inFunction && ctx.fnMeta) {
        if (key.startsWith('_') || (ctx.paramSet && ctx.paramSet.has(key))) {
            const ve = ctx.fnMeta.localVars[key];
            return Boolean(ve && ve.isPos);
        }
    }
    const ve = ctx.opt.globalVars[key];
    return Boolean(ve && ve.isPos);
}

function getOptArrInfo(rawKey, ctx) {
    if (!ctx || !ctx.opt || !ctx.opt.enabled || ctx.usesDynamicVar) {
        return { is1D: false, elemType: 'ANY', elemNonNeg: false };
    }
    const key = stripArraySuffix(rawKey);
    if (ctx.inFunction && key.startsWith('_')) {
        return { is1D: false, elemType: 'ANY', elemNonNeg: false };
    }
    const ae = ctx.opt.globalArrs[key];
    return ae ? { is1D: ae.is1D, elemType: ae.elemType, elemNonNeg: ae.elemNonNeg } : { is1D: false, elemType: 'ANY', elemNonNeg: false };
}

function emitInlineModExpr(lhsCode, lhsNonNeg, rhsNode) {
    if (lhsNonNeg) {
        return '(' + lhsCode + ' % ' + rhsNode.code + ')';
    }
    if (rhsNode.isIntConst && rhsNode.intVal !== 0) {
        const k = Math.abs(rhsNode.intVal);
        return '(((' + lhsCode + ' % ' + k + ') + ' + k + ') % ' + k + ')';
    }
    if (rhsNode.isSimplePure || rhsNode.isPureExpr) {
        return '(((' + lhsCode + ' % ' + rhsNode.code + ') + ' + rhsNode.code + ') % ' + rhsNode.code + ')';
    }
    return '((_m) => (((' + lhsCode + ' % _m) + _m) % _m))(' + rhsNode.code + ')';
}

function emitOptShiftOp(left, right, op) {
    const pure = Boolean((left.isSimplePure || left.isPureExpr) && (right.isSimplePure || right.isPureExpr));
    if (left.isInt && right.isInt) {
        const nonNeg = Boolean((op === '>>' && left.nonNeg) || (op === '<<' && left.nonNeg && right.isIntConst && right.intVal >= 0 && right.intVal <= 30));
        return {
            code: '(' + left.code + ' ' + op + ' ' + right.code + ')',
            isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
            isInt: true, nonNeg: nonNeg, isPureExpr: pure
        };
    }
    return {
        code: '_rt.numOp(' + left.code + ', ' + right.code + ', ' + JSON.stringify(op) + ')',
        isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
        isInt: false, nonNeg: false, isPureExpr: false
    };
}

function emitOptBitwiseFunc(normFn, argNodes) {
    if (normFn === 'band' && argNodes.length === 2 && argNodes[0].isInt && argNodes[1].isInt) {
        return {
            code: '(' + argNodes[0].code + ' & ' + argNodes[1].code + ')',
            isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
            isInt: true, nonNeg: Boolean(argNodes[0].nonNeg || argNodes[1].nonNeg),
            isPureExpr: Boolean((argNodes[0].isSimplePure || argNodes[0].isPureExpr) && (argNodes[1].isSimplePure || argNodes[1].isPureExpr))
        };
    }
    if (normFn === 'bor' && argNodes.length === 2 && argNodes[0].isInt && argNodes[1].isInt) {
        return {
            code: '(' + argNodes[0].code + ' | ' + argNodes[1].code + ')',
            isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
            isInt: true, nonNeg: Boolean(argNodes[0].nonNeg && argNodes[1].nonNeg),
            isPureExpr: Boolean((argNodes[0].isSimplePure || argNodes[0].isPureExpr) && (argNodes[1].isSimplePure || argNodes[1].isPureExpr))
        };
    }
    if (normFn === 'bxor' && argNodes.length === 2 && argNodes[0].isInt && argNodes[1].isInt) {
        return {
            code: '(' + argNodes[0].code + ' ^ ' + argNodes[1].code + ')',
            isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
            isInt: true, nonNeg: Boolean(argNodes[0].nonNeg && argNodes[1].nonNeg),
            isPureExpr: Boolean((argNodes[0].isSimplePure || argNodes[0].isPureExpr) && (argNodes[1].isSimplePure || argNodes[1].isPureExpr))
        };
    }
    if (normFn === 'bnot' && argNodes.length === 1 && argNodes[0].isInt) {
        return {
            code: '(~(' + argNodes[0].code + '))',
            isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
            isInt: true, nonNeg: false,
            isPureExpr: Boolean(argNodes[0].isSimplePure || argNodes[0].isPureExpr)
        };
    }
    if (normFn === 'bit') {
        if (argNodes.length === 1 && argNodes[0].isInt) {
            return {
                code: '(' + argNodes[0].code + ').toString(2)',
                isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
                isInt: false, nonNeg: false,
                isPureExpr: Boolean(argNodes[0].isSimplePure || argNodes[0].isPureExpr)
            };
        }
        if (argNodes.length === 2 && argNodes[0].isInt && argNodes[1].isInt) {
            const n1 = argNodes[0];
            const n2 = argNodes[1];
            const pure = Boolean((n1.isSimplePure || n1.isPureExpr) && (n2.isSimplePure || n2.isPureExpr));

            // 桁指定が定数の場合: 1..32 は ToUint32 論理右シフト、33..53 (非負) は上位ワード除算シフト
            if (n2.isIntConst) {
                if (n2.intVal < 1) {
                    return { code: '0', isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true, isInt: true, nonNeg: true, isIntConst: true, intVal: 0, isSimplePure: true, isPureExpr: true };
                }
                if (n2.intVal === 1) {
                    return { code: '(' + n1.code + ' & 1)', isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true, isInt: true, nonNeg: true, isPureExpr: pure };
                }
                if (n2.intVal <= 32) {
                    return { code: '((' + n1.code + ' >>> ' + (n2.intVal - 1) + ') & 1)', isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true, isInt: true, nonNeg: true, isPureExpr: pure };
                }
                if (n2.intVal <= 53 && n1.nonNeg) {
                    return { code: '((Math.floor(' + n1.code + ' / 4294967296) >>> ' + (n2.intVal - 33) + ') & 1)', isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true, isInt: true, nonNeg: true, isPureExpr: pure };
                }
                return null;
            }

            // 桁指定が動的な場合: 1..32 は高速インラインシフト、33以上・0以下は _rt.f_bit へ自動フォールバック
            if (n1.isSimplePure && n2.isSimplePure) {
                if (n2.isPos) {
                    return {
                        code: '(' + n2.code + ' <= 32 ? ((' + n1.code + ' >>> (' + n2.code + ' - 1)) & 1) : _rt.f_bit(' + n1.code + ', ' + n2.code + '))',
                        isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true,
                        isInt: true, nonNeg: true, isPureExpr: pure
                    };
                }
                return {
                    code: '(' + n2.code + ' >= 1 && ' + n2.code + ' <= 32 ? ((' + n1.code + ' >>> (' + n2.code + ' - 1)) & 1) : _rt.f_bit(' + n1.code + ', ' + n2.code + '))',
                    isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true,
                    isInt: true, nonNeg: true, isPureExpr: pure
                };
            }
            return null;
        }
    }
    if (normFn === 'comb' && argNodes.length === 3 && argNodes[0].isInt && argNodes[1].isInt && argNodes[2].isIntConst && argNodes[2].intVal === 1) {
        const n1 = argNodes[0];
        const n2 = argNodes[1];
        if (n2.isIntConst && n2.intVal >= 1 && n2.intVal <= 30) {
            const mask = (1 << n2.intVal) - 1;
            return {
                code: '(' + n1.code + ' >= ' + n2.intVal + ' ? ' + mask + ' : 0)',
                isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
                isInt: true, nonNeg: true, isPureExpr: Boolean(n1.isSimplePure || n1.isPureExpr)
            };
        }
    }
    return null;
}

// v = next_comb(expr) を関数呼び出しなしの Gosper's hack ブロックへ展開
function tryInlineNextCombAssign(jsVar, rawArgExpr, indent, ctx) {
    if (!ctx || !ctx.opt || !ctx.opt.enabled || ctx.usesDynamicVar) return null;
    const argNode = transpileExpressionToJsNode(rawArgExpr, ctx);
    if (!argNode.isInt) return null;

    const uid = ctx.opt.inlineCounter++;
    const cName = '_nc_c' + uid;
    const rName = '_nc_r' + uid;
    const inner = indent + '    ';

    if (argNode.isSimplePure) {
        const vCode = argNode.code;
        return indent + '{\n' +
               inner + 'const ' + cName + ' = ' + vCode + ' & -' + vCode + ', ' + rName + ' = ' + vCode + ' + ' + cName + ';\n' +
               inner + jsVar + ' = ' + rName + ' + ((((' + rName + ' ^ ' + vCode + ') >>> 2) / ' + cName + ') | 0);\n' +
               indent + '}';
    }

    const vName = '_nc_v' + uid;
    return indent + '{\n' +
           inner + 'const ' + vName + ' = ' + argNode.code + ', ' + cName + ' = ' + vName + ' & -' + vName + ', ' + rName + ' = ' + vName + ' + ' + cName + ';\n' +
           inner + jsVar + ' = ' + rName + ' + ((((' + rName + ' ^ ' + vName + ') >>> 2) / ' + cName + ') | 0);\n' +
           indent + '}';
}

function emitOptBinaryNumOp(left, right, op) {
    const bothInt = Boolean(left.isInt && right.isInt);
    const pure = Boolean((left.isSimplePure || left.isPureExpr) && (right.isSimplePure || right.isPureExpr));
    if (bothInt) {
        if (op === '+' || op === '-' || op === '*') {
            const nonNeg = Boolean(op !== '-' && left.nonNeg && right.nonNeg);
            const isPos = Boolean(nonNeg && (op === '+' ? (left.isPos || right.isPos) : (left.isPos && right.isPos)));
            return {
                code: '(' + left.code + ' ' + op + ' ' + right.code + ')',
                isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
                isInt: true, isPureExpr: pure,
                nonNeg: nonNeg, isPos: isPos
            };
        }
        if (op === '/') {
            return {
                code: 'Math.trunc(' + left.code + ' / ' + right.code + ')',
                isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
                isInt: true, isPureExpr: pure,
                nonNeg: Boolean(left.nonNeg && right.nonNeg), isPos: false
            };
        }
        if (op === '%') {
            return {
                code: emitInlineModExpr(left.code, left.nonNeg, right),
                isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
                isInt: true, nonNeg: true, isPos: false, isPureExpr: pure
            };
        }
    }
    return {
        code: '_rt.numOp(' + left.code + ', ' + right.code + ', ' + JSON.stringify(op) + ')',
        isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
        isInt: false, nonNeg: false, isPos: false, isPureExpr: false
    };
}

function emitOptRelOp(left, right, op) {
    if (left.isInt && right.isInt) {
        const rawBool = '(' + left.code + ' ' + op + ' ' + right.code + ')';
        return {
            code: '(' + rawBool + ' ? 1 : 0)',
            boolCode: rawBool,
            isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true,
            isInt: true, nonNeg: true, isPureExpr: Boolean((left.isSimplePure || left.isPureExpr) && (right.isSimplePure || right.isPureExpr))
        };
    }
    return {
        code: '_rt.relOp(' + left.code + ', ' + right.code + ', ' + JSON.stringify(op) + ')',
        isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true,
        isInt: true, nonNeg: true
    };
}

function emitOptEqOp(left, right, op) {
    const isNeq = (op === '!=' || op === '<>');
    const pure = Boolean((left.isSimplePure || left.isPureExpr) && (right.isSimplePure || right.isPureExpr));
    if (!left.isTrueSpecial && !right.isTrueSpecial && left.isInt && right.isInt) {
        const jsOp = isNeq ? '!==' : '===';
        const rawBool = '(' + left.code + ' ' + jsOp + ' ' + right.code + ')';
        return {
            code: '(' + rawBool + ' ? 1 : 0)',
            boolCode: rawBool,
            isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true,
            isInt: true, nonNeg: true, isPureExpr: pure
        };
    }
    if (left.isTrueSpecial && !right.isTrueSpecial && right.isInt) {
        const rawBool = isNeq ? ('(' + right.code + ' === 0)') : ('(' + right.code + ' !== 0)');
        return {
            code: '(' + rawBool + ' ? 1 : 0)',
            boolCode: rawBool,
            isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true,
            isInt: true, nonNeg: true, isPureExpr: pure
        };
    }
    if (!left.isTrueSpecial && right.isTrueSpecial && left.isInt) {
        const rawBool = isNeq ? ('(' + left.code + ' === 0)') : ('(' + left.code + ' !== 0)');
        return {
            code: '(' + rawBool + ' ? 1 : 0)',
            boolCode: rawBool,
            isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true,
            isInt: true, nonNeg: true, isPureExpr: pure
        };
    }
    const lTrue = left.isTrueSpecial ? 'true' : 'false';
    const rTrue = right.isTrueSpecial ? 'true' : 'false';
    return {
        code: '_rt.eqOp(' + left.code + ', ' + right.code + ', ' + JSON.stringify(op) + ', ' + lTrue + ', ' + rTrue + ')',
        isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true,
        isInt: true, nonNeg: true
    };
}

function emitOpt1DArrayRead(arrCode, arrRawName, idxNode, ctx) {
    const arrInfo = arrRawName ? getOptArrInfo(arrRawName, ctx) : { is1D: false, elemType: 'ANY', elemNonNeg: false };
    if (!arrInfo.is1D) {
        return {
            code: '_rt.a1(' + arrCode + ', ' + idxNode.code + ')',
            isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
            isInt: false, nonNeg: false, isSimplePure: false, isPureExpr: false
        };
    }
    const idxExpr = idxNode.isInt ? ('(' + idxNode.code + ' - 1)') : ('(_rt.toInt(' + idxNode.code + ') - 1)');
    const pureIdx = Boolean(idxNode.isSimplePure || idxNode.isPureExpr);
    if (arrInfo.elemType === 'INT') {
        return {
            code: '(' + arrCode + '[' + idxExpr + '] || 0)',
            isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
            isInt: true, nonNeg: Boolean(arrInfo.elemNonNeg),
            isSimplePure: Boolean(idxNode.isSimplePure), isPureExpr: pureIdx
        };
    }
    return {
        code: '(' + arrCode + '[' + idxExpr + '] ?? "")',
        isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
        isInt: false, nonNeg: false,
        isSimplePure: Boolean(idxNode.isSimplePure), isPureExpr: pureIdx
    };
}

function tryInlineUserFuncExprCall(resolvedKey, argNodes, ctx) {
    if (!ctx || !ctx.opt || !ctx.opt.enabled || ctx.usesDynamicVar) return null;
    const fm = ctx.opt.funcMeta[resolvedKey];
    if (!fm || !fm.isPureExprInline || !fm.exprInlineStr) return null;
    if ((ctx.inlineDepth || 0) >= 6) return null;

    const paramMap = Object.create(null);
    for (let i = 0; i < fm.params.length; i++) {
        const pKey = fm.params[i];
        const useCnt = fm.paramUseCounts[pKey] || 0;
        const aNode = i < argNodes.length ? argNodes[i] : { code: '""', isInt: false, nonNeg: false, isPos: false, isSimplePure: true, isPureExpr: true };
        if (useCnt > 1 && !aNode.isSimplePure) return null;
        paramMap[pKey] = {
            code: '(' + aNode.code + ')',
            isInt: Boolean(aNode.isInt),
            nonNeg: Boolean(aNode.nonNeg),
            isPos: Boolean(aNode.isPos),
            isIntConst: Boolean(aNode.isIntConst),
            intVal: aNode.intVal,
            isSimplePure: Boolean(aNode.isSimplePure),
            isPureExpr: Boolean(aNode.isPureExpr || aNode.isSimplePure),
            isDirectVarVal: Boolean(aNode.isDirectVarVal),
            isTrueSpecial: Boolean(aNode.isTrueSpecial),
            isBoolInt: Boolean(aNode.isBoolInt),
            boolCode: aNode.boolCode
        };
    }

    const subCtx = Object.assign({}, ctx, {
        currentNamespace: fm.ns,
        inlineParamMap: paramMap,
        inlineDepth: (ctx.inlineDepth || 0) + 1
    });

    const inlinedNode = transpileExpressionToJsNode(fm.exprInlineStr, subCtx);
    return Object.assign({}, inlinedNode, { code: '(' + inlinedNode.code + ')' });
}

function tryInlineTailReturnAssign(jsVar, lhsIsInt, resolvedKey, rawArgExprs, indent, ctx) {
    if (!ctx || !ctx.opt || !ctx.opt.enabled || ctx.usesDynamicVar) return null;
    const fm = ctx.opt.funcMeta[resolvedKey];
    if (!fm || !fm.isTailReturnInline || !fm.tailReturnInfo || !fm.tailReturnInfo.ok) return null;
    if ((ctx.inlineDepth || 0) >= 4) return null;

    const uid = ctx.opt.inlineCounter++;
    const prefix = '_in' + uid + '_';

    const initChunks = [];
    const inlineLocalMeta = Object.create(null);
    const subLocalVars = new Set(fm.params);

    for (let i = 0; i < fm.params.length; i++) {
        const pKey = fm.params[i];
        const pType = fm.paramTypes[i];
        const argNode = i < rawArgExprs.length
            ? transpileExpressionToJsNode(rawArgExprs[i], ctx)
            : { code: (pType === 'INT' ? '0' : '""'), isInt: (pType === 'INT'), nonNeg: (pType === 'INT'), isPos: false };
        initChunks.push(prefix + pKey + ' = ' + argNode.code);
        if (!fm.paramMutated.has(pKey)) {
            inlineLocalMeta[pKey] = { isInt: Boolean(argNode.isInt), nonNeg: Boolean(argNode.nonNeg), isPos: Boolean(argNode.isPos) };
        }
    }

    const fnCtx = {
        inFunction: true,
        currentNamespace: fm.ns,
        currentScopeId: ctx.currentScopeId,
        trackScopes: ctx.trackScopes,
        varScopes: ctx.varScopes,
        arrScopes: ctx.arrScopes,
        dictScopes: ctx.dictScopes,
        emittedFuncCalls: ctx.emittedFuncCalls,
        isAsyncMode: ctx.isAsyncMode,
        needsGameRuntime: ctx.needsGameRuntime,
        usesDynamicVar: false,
        usedBuiltins: ctx.usedBuiltins,
        opt: ctx.opt,
        fnMeta: fm,
        inlineLocalPrefix: prefix,
        inlineLocalMeta: inlineLocalMeta,
        inlineDepth: (ctx.inlineDepth || 0) + 1,
        paramSet: fm.paramSet,
        localVars: subLocalVars,
        localArrays: new Set(),
        localDicts: new Set(),
        globalVars: ctx.globalVars,
        globalArrays: ctx.globalArrays,
        globalDicts: ctx.globalDicts,
        userFunctions: ctx.userFunctions,
        transpiledFunctions: ctx.transpiledFunctions,
        loopCounter: ctx.loopCounter,
        labelCounter: ctx.labelCounter,
        inlineLoopStack: [],
        cfStructure: fm.bodyCf
    };

    const bodyParts = [];
    const innerIndent = indent + '    ';

    if (fm.isSingleLine) {
        const stmts = splitStatementsByColon(fm.inlineCode);
        for (let s = 0; s < stmts.length - 1; s++) {
            const code = transpileStatementToJs(stmts[s], 0, innerIndent, fnCtx);
            if (code !== '') bodyParts.push(code);
        }
    } else {
        const lastIdx = fm.tailReturnInfo.lastLineIdx;
        if (lastIdx > 0) {
            const preBody = transpileBlockRangeToJs(fm.bodyLines, 0, lastIdx - 1, fm.bodyCf, innerIndent, fnCtx, false);
            if (preBody !== '') bodyParts.push(preBody);
        }
        const lastStmts = splitStatementsByColon(fm.bodyLines[lastIdx]);
        for (let s = 0; s < lastStmts.length - 1; s++) {
            const code = transpileStatementToJs(lastStmts[s], lastIdx, innerIndent, fnCtx);
            if (code !== '') bodyParts.push(code);
        }
    }

    const retExpr = fm.tailReturnInfo.retExpr;
    if (retExpr === '') {
        bodyParts.push(innerIndent + jsVar + ' = "";');
    } else {
        const retNode = transpileExpressionToJsNode(retExpr, fnCtx);
        if (lhsIsInt || retNode.isDirectVarVal) {
            bodyParts.push(innerIndent + jsVar + ' = ' + retNode.code + ';');
        } else {
            bodyParts.push(innerIndent + jsVar + ' = _rt.toVarStr(' + retNode.code + ');');
        }
    }

    ctx.loopCounter = fnCtx.loopCounter;
    ctx.labelCounter = fnCtx.labelCounter;

    subLocalVars.forEach(function(v) {
        if (!fm.paramSet.has(v)) {
            const vType = (fm.localVars[v] && fm.localVars[v].type === 'INT') ? '0' : '""';
            initChunks.push(prefix + v + ' = ' + vType);
        }
    });

    const declLine = initChunks.length > 0 ? (innerIndent + 'let ' + initChunks.join(', ') + ';\n') : '';
    return indent + '{\n' + declLine + bodyParts.join('\n') + '\n' + indent + '}';
}

function tryInlineUserFuncStmtCall(resolvedKey, rawArgExprs, indent, ctx) {
    if (!ctx || !ctx.opt || !ctx.opt.enabled || ctx.usesDynamicVar) return null;
    const fm = ctx.opt.funcMeta[resolvedKey];
    if (!fm || !fm.isStmtInline) return null;
    if ((ctx.inlineDepth || 0) >= 4) return null;

    const uid = ctx.opt.inlineCounter++;
    const prefix = '_in' + uid + '_';

    const initChunks = [];
    const inlineLocalMeta = Object.create(null);
    const subLocalVars = new Set(fm.params);
    for (let i = 0; i < fm.params.length; i++) {
        const pKey = fm.params[i];
        const pType = fm.paramTypes[i];
        const argNode = i < rawArgExprs.length
            ? transpileExpressionToJsNode(rawArgExprs[i], ctx)
            : { code: (pType === 'INT' ? '0' : '""'), isInt: (pType === 'INT'), nonNeg: (pType === 'INT'), isPos: false };
        initChunks.push(prefix + pKey + ' = ' + argNode.code);
        if (!fm.paramMutated.has(pKey)) {
            inlineLocalMeta[pKey] = { isInt: Boolean(argNode.isInt), nonNeg: Boolean(argNode.nonNeg), isPos: Boolean(argNode.isPos) };
        }
    }

    const fnCtx = {
        inFunction: true,
        currentNamespace: fm.ns,
        currentScopeId: ctx.currentScopeId,
        trackScopes: ctx.trackScopes,
        varScopes: ctx.varScopes,
        arrScopes: ctx.arrScopes,
        dictScopes: ctx.dictScopes,
        emittedFuncCalls: ctx.emittedFuncCalls,
        isAsyncMode: ctx.isAsyncMode,
        needsGameRuntime: ctx.needsGameRuntime,
        usesDynamicVar: false,
        usedBuiltins: ctx.usedBuiltins,
        opt: ctx.opt,
        fnMeta: fm,
        inlineLocalPrefix: prefix,
        inlineLocalMeta: inlineLocalMeta,
        inlineDepth: (ctx.inlineDepth || 0) + 1,
        paramSet: fm.paramSet,
        localVars: subLocalVars,
        localArrays: new Set(),
        localDicts: new Set(),
        globalVars: ctx.globalVars,
        globalArrays: ctx.globalArrays,
        globalDicts: ctx.globalDicts,
        userFunctions: ctx.userFunctions,
        transpiledFunctions: ctx.transpiledFunctions,
        loopCounter: ctx.loopCounter,
        labelCounter: ctx.labelCounter,
        inlineLoopStack: [],
        cfStructure: fm.bodyCf
    };

    const innerIndent = indent + '    ';
    let bodyCode = '';
    if (fm.isSingleLine) {
        bodyCode = transpileInlineStatementsToJs(fm.inlineCode, 0, innerIndent, fnCtx);
    } else {
        bodyCode = transpileBlockRangeToJs(fm.bodyLines, 0, fm.bodyLines.length - 1, fm.bodyCf, innerIndent, fnCtx, false);
    }

    ctx.loopCounter = fnCtx.loopCounter;
    ctx.labelCounter = fnCtx.labelCounter;

    subLocalVars.forEach(function(v) {
        if (!fm.paramSet.has(v)) {
            const vType = (fm.localVars[v] && fm.localVars[v].type === 'INT') ? '0' : '""';
            initChunks.push(prefix + v + ' = ' + vType);
        }
    });

    const declLine = initChunks.length > 0 ? (innerIndent + 'let ' + initChunks.join(', ') + ';\n') : '';
    return indent + '{\n' + declLine + bodyCode + '\n' + indent + '}';
}