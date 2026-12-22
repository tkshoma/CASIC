// ==========================================
// 1. 配列リテラル・ネスト構造パースヘルパー
// ==========================================

function parseCasicArrayLiteralString(rawStr) {
    const s = cleanText(rawStr);
    if (!s.startsWith('[') || !s.endsWith(']')) {
        return [toVarStorage(s)];
    }
    const inner = cleanText(s.slice(1, -1));
    if (inner === '') return [];
    const parts = splitTopLevelComma(inner);
    return parts.map(function(part) {
        const p = cleanText(part);
        if (p === '') return "";
        if (p.startsWith('[') && p.endsWith(']')) {
            return parseCasicArrayLiteralString(p);
        }
        if (p.startsWith('{') && p.endsWith('}')) {
            const dParsed = parseCasicJsonToDict(p);
            if (dParsed.valid) return dParsed.dict;
        }
        if (p.startsWith('$')) {
            const exprPart = cleanText(p.slice(1));
            if (exprPart === '') return "";
            const evaluated = evaluateExpression(exprPart);
            return Array.isArray(evaluated) ? cloneArrayDeep(evaluated) : toVarStorage(evaluated);
        }
        if ((p.startsWith('"') && p.endsWith('"')) || (p.startsWith("'") && p.endsWith("'"))) {
            if (p.length >= 2) {
                return unescapeCasicString(p.slice(1, -1));
            }
        }
        if (p.startsWith('/')) {
            return unescapeCasicString(p.slice(1));
        }
        return toVarStorage(unescapeCasicString(p));
    });
}

function coerceToArray(val) {
    if (Array.isArray(val)) return cloneArrayDeep(val);
    if (typeof val === 'number') return [val];
    const s = cleanText(val);
    if (s === '') return [];
    if (s.startsWith('[') && s.endsWith(']')) {
        return parseCasicArrayLiteralString(s);
    }
    return [toVarStorage(val)];
}

function parseNestedCasicStructure(val) {
    if (Array.isArray(val) || isPlainDictObject(val) || typeof val === 'number') {
        return val;
    }
    const s = cleanText(val);
    if (s.startsWith('{') && s.endsWith('}')) {
        const dRes = parseCasicJsonToDict(s);
        if (dRes.valid) return dRes.dict;
    }
    if (s.startsWith('[') && s.endsWith(']')) {
        try {
            const parsed = JSON.parse(s);
            if (Array.isArray(parsed)) return normalizeJsonValueRec(parsed);
        } catch (e) {
        }
        return parseCasicArrayLiteralString(s);
    }
    return val;
}

// ==========================================
// 2. コメント除去・行分割・カンマ/セミコロン分割ヘルパー
// ==========================================

function isSlashStringStartInLine(str, index) {
    let j = index - 1;
    while (j >= 0 && isSpaceChar(str[j])) {
        j--;
    }
    if (j < 0) return true;
    const prev = str[j];
    return prev === '(' || prev === '[' || prev === '{' || prev === ',' || prev === ';' ||
           prev === '=' || prev === '<' || prev === '>' || prev === '!' ||
           prev === '&' || prev === '|' || prev === '+' || prev === '-' ||
           prev === '*' || prev === CHAR_CARET || prev === CHAR_MUL_U || prev === ':';
}

function findSlashStringEnd(str, slashIndex) {
    let i = slashIndex + 1;
    while (i < str.length) {
        const ch = str[i];
        if (isSpaceChar(ch) || ch === ',' || ch === ';' || ch === ':' ||
            ch === '(' || ch === ')' || ch === '[' || ch === ']' || ch === '{' || ch === '}') {
            break;
        }
        i++;
    }
    return i;
}

function stripLineComment(line) {
    let quoteChar = null;
    let i = 0;
    while (i < line.length) {
        const ch = line[i];
        if (ch === '"' || ch === "'") {
            if (quoteChar === null) quoteChar = ch;
            else if (quoteChar === ch) quoteChar = null;
            i++;
            continue;
        }
        if (quoteChar === null) {
            if (ch === '/' && isSlashStringStartInLine(line, i)) {
                if (line[i + 1] !== '=' && line[i + 1] !== '.') {
                    i = findSlashStringEnd(line, i);
                    continue;
                }
            }
            if (ch === '#') {
                return line.slice(0, i);
            }
        }
        i++;
    }
    return line;
}

function isRunCommandAwaitingRangeColon(currentStr) {
    const trimmed = cleanText(currentStr);
    if (!trimmed) return false;
    if (trimmed.length >= 3 && trimmed.slice(0, 3).toLowerCase() === 'run') {
        if (trimmed.length === 3 || isSpaceChar(trimmed[3])) {
            return trimmed.indexOf(':') === -1;
        }
    }
    return false;
}

function splitStatementsByColon(line) {
    const uncommented = stripLineComment(line);
    const statements = [];
    let current = '';
    let quoteChar = null;
    let parenDepth = 0;
    let bracketDepth = 0;
    let braceDepth = 0;

    for (let i = 0; i < uncommented.length; i++) {
        const ch = uncommented[i];
        if (ch === '"' || ch === "'") {
            if (quoteChar === null) quoteChar = ch;
            else if (quoteChar === ch) quoteChar = null;
            current += ch;
            continue;
        }
        if (quoteChar === null) {
            if (ch === '(') parenDepth++;
            else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
            else if (ch === '[') bracketDepth++;
            else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
            else if (ch === '{') braceDepth++;
            else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);

            if (ch === ':' && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
                if (isRunCommandAwaitingRangeColon(current)) {
                    current += ch;
                    continue;
                }
                if (cleanText(current) !== '') {
                    statements.push(cleanText(current));
                }
                current = '';
                continue;
            }
        }
        current += ch;
    }
    if (cleanText(current) !== '') {
        statements.push(cleanText(current));
    }
    return statements;
}

function splitTopLevelByChar(str, sepChar) {
    const items = [];
    let current = '';
    let quoteChar = null;
    let parenDepth = 0;
    let bracketDepth = 0;
    let braceDepth = 0;
    let hasSep = false;

    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (ch === '"' || ch === "'") {
            if (quoteChar === null) quoteChar = ch;
            else if (quoteChar === ch) quoteChar = null;
            current += ch;
            continue;
        }
        if (quoteChar === null) {
            if (ch === '(') parenDepth++;
            else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
            else if (ch === '[') bracketDepth++;
            else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
            else if (ch === '{') braceDepth++;
            else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);

            if (ch === sepChar && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
                hasSep = true;
                items.push(cleanText(current));
                current = '';
                continue;
            }
        }
        current += ch;
    }
    if (cleanText(current) !== '' || hasSep) {
        items.push(cleanText(current));
    }
    return items;
}

function splitTopLevelComma(str) {
    return splitTopLevelByChar(str, ',');
}

function splitTopLevelSemicolon(str) {
    return splitTopLevelByChar(str, ';');
}

function hasTopLevelChar(str, targetChar) {
    let quoteChar = null;
    let parenDepth = 0;
    let bracketDepth = 0;
    let braceDepth = 0;
    for (let i = 0; i < str.length; i++) {
        const ch = str[i];
        if (ch === '"' || ch === "'") {
            if (quoteChar === null) quoteChar = ch;
            else if (quoteChar === ch) quoteChar = null;
            continue;
        }
        if (quoteChar === null) {
            if (ch === '(') parenDepth++;
            else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
            else if (ch === '[') bracketDepth++;
            else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
            else if (ch === '{') braceDepth++;
            else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
            else if (ch === targetChar && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
                return true;
            }
        }
    }
    return false;
}

// 配列添字・in命令の次元指定を解析（; 区切りは逆順に反転して返す）
function parseBracketIndexExprList(insideStr) {
    const s = cleanText(insideStr);
    if (s === '') return { exprs: [], isSemicolon: false };
    if (hasTopLevelChar(s, ';')) {
        return { exprs: splitTopLevelSemicolon(s).reverse(), isSemicolon: true };
    }
    return { exprs: splitTopLevelComma(s), isSemicolon: false };
}

function extractParenHead(str) {
    const s = cleanText(str);
    if (!s.startsWith('(')) return null;

    let depth = 0;
    let quoteChar = null;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === '"' || ch === "'") {
            if (quoteChar === null) quoteChar = ch;
            else if (quoteChar === ch) quoteChar = null;
            continue;
        }
        if (quoteChar === null) {
            if (ch === '/' && isSlashStringStartInLine(s, i)) {
                if (s[i + 1] !== '=' && s[i + 1] !== '.') {
                    i = findSlashStringEnd(s, i) - 1;
                    continue;
                }
            }
            if (ch === '(') depth++;
            else if (ch === ')') {
                depth--;
                if (depth === 0) {
                    return {
                        inside: cleanText(s.slice(1, i)),
                        after: cleanText(s.slice(i + 1))
                    };
                }
            }
        }
    }
    return null;
}

// ==========================================
// 3. 式のトークナイザ & ASTプリコンパイラ（処理順 1〜15 + quad(q)リテラル + 名前空間ドット + 逆順添字 ;）
// ==========================================

function tokenizeExpression(exprStr) {
    const tokens = [];
    let i = 0;
    const len = exprStr.length;
    let afterValue = false;

    while (i < len) {
        const ch = exprStr[i];

        if (isSpaceChar(ch)) {
            i++;
            continue;
        }

        if (ch === '"' || ch === "'") {
            const q = ch;
            let end = i + 1;
            while (end < len && exprStr[end] !== q) {
                end++;
            }
            const rawStr = exprStr.slice(i + 1, end);
            const unescaped = unescapeCasicString(rawStr);
            tokens.push({
                type: 'STRING',
                value: unescaped,
                isTrueLiteral: (rawStr.toLowerCase() === 'true')
            });
            i = (end < len) ? end + 1 : len;
            afterValue = true;
            continue;
        }

        if (ch === '[' && !afterValue) {
            let depth = 0;
            let quoteChar = null;
            let end = i;
            while (end < len) {
                const c = exprStr[end];
                if (c === '"' || c === "'") {
                    if (quoteChar === null) quoteChar = c;
                    else if (quoteChar === c) quoteChar = null;
                } else if (quoteChar === null) {
                    if (c === '[') depth++;
                    else if (c === ']') {
                        depth--;
                        if (depth === 0) break;
                    }
                }
                end++;
            }
            if (end >= len) {
                throw new Error('配列リテラルに対応する "]" がありません');
            }
            const rawArrStr = exprStr.slice(i, end + 1);
            tokens.push({
                type: 'ARRAY_LITERAL_RAW',
                raw: rawArrStr,
                hasDollar: (rawArrStr.indexOf('$') !== -1)
            });
            i = end + 1;
            afterValue = true;
            continue;
        }

        if (ch === '{' && !afterValue) {
            let depth = 0;
            let quoteChar = null;
            let end = i;
            while (end < len) {
                const c = exprStr[end];
                if (c === '"' || c === "'") {
                    if (quoteChar === null) quoteChar = c;
                    else if (quoteChar === c) quoteChar = null;
                } else if (quoteChar === null) {
                    if (c === '{') depth++;
                    else if (c === '}') {
                        depth--;
                        if (depth === 0) break;
                    }
                }
                end++;
            }
            if (end >= len) {
                throw new Error('JSONリテラルに対応する "}" がありません');
            }
            const rawJsonStr = exprStr.slice(i, end + 1);
            tokens.push({
                type: 'JSON_LITERAL',
                raw: rawJsonStr
            });
            i = end + 1;
            afterValue = true;
            continue;
        }

        if (ch === '/') {
            if (afterValue) {
                if (exprStr[i + 1] === '.') {
                    tokens.push({ type: 'OP', value: '/.' });
                    i += 2;
                } else {
                    tokens.push({ type: 'OP', value: '/' });
                    i += 1;
                }
                afterValue = false;
                continue;
            } else {
                const end = findSlashStringEnd(exprStr, i);
                const rawSlash = exprStr.slice(i + 1, end);
                const unescaped = unescapeCasicString(rawSlash);
                tokens.push({
                    type: 'STRING',
                    value: unescaped,
                    isTrueLiteral: (rawSlash.toLowerCase() === 'true')
                });
                i = end;
                afterValue = true;
                continue;
            }
        }

        if (ch === CHAR_BSLASH) {
            const nextCh = exprStr[i + 1];
            if (nextCh === 's') {
                tokens.push({ type: 'STRING', value: ' ', isTrueLiteral: false });
                i += 2;
                afterValue = true;
                continue;
            }
            if (nextCh === 'n') {
                tokens.push({ type: 'STRING', value: '\n', isTrueLiteral: false });
                i += 2;
                afterValue = true;
                continue;
            }
            if (nextCh === 't') {
                tokens.push({ type: 'STRING', value: '\t', isTrueLiteral: false });
                i += 2;
                afterValue = true;
                continue;
            }
        }

        if (ch === '(' || ch === '[' || ch === '{') {
            tokens.push({ type: 'PUNC', value: ch });
            i++;
            afterValue = false;
            continue;
        }
        if (ch === ')' || ch === ']' || ch === '}') {
            tokens.push({ type: 'PUNC', value: ch });
            i++;
            afterValue = true;
            continue;
        }
        if (ch === ',' || ch === ';' || ch === ':') {
            tokens.push({ type: 'PUNC', value: ch });
            i++;
            afterValue = false;
            continue;
        }

        const twoChars = exprStr.slice(i, i + 2);
        if (twoChars === '**') {
            tokens.push({ type: 'OP', value: '**' });
            i += 2;
            afterValue = false;
            continue;
        }
        if (twoChars === CHAR_DIV_U + '.') {
            tokens.push({ type: 'OP', value: '/.' });
            i += 2;
            afterValue = false;
            continue;
        }
        if (twoChars === '<<' || twoChars === '>>' ||
            twoChars === '<=' || twoChars === '>=' ||
            twoChars === '==' || twoChars === '!=' || twoChars === '<>' ||
            twoChars === '&&' || twoChars === '||' || twoChars === CHAR_CARET + CHAR_CARET) {
            const normOp = (twoChars === CHAR_CARET + CHAR_CARET) ? '^^' : twoChars;
            tokens.push({ type: 'OP', value: normOp });
            i += 2;
            afterValue = false;
            continue;
        }

        if (ch === CHAR_CARET) {
            tokens.push({ type: 'OP', value: '^' });
            i++;
            afterValue = false;
            continue;
        }
        if (ch === '*' || ch === CHAR_MUL_U) {
            tokens.push({ type: 'OP', value: '*' });
            i++;
            afterValue = false;
            continue;
        }
        if (ch === CHAR_DIV_U) {
            tokens.push({ type: 'OP', value: '/' });
            i++;
            afterValue = false;
            continue;
        }
        if (ch === '%' || ch === '+' || ch === '-' || ch === '&' ||
            ch === '~' || ch === '!' || ch === '<' || ch === '>' || ch === '=') {
            tokens.push({ type: 'OP', value: ch });
            i++;
            afterValue = false;
            continue;
        }

        if (isDigitChar(ch) || (ch === '.' && isDigitChar(exprStr[i + 1]))) {
            let end = i;
            let hasDot = false;
            while (end < len) {
                if (isDigitChar(exprStr[end])) {
                    end++;
                } else if (exprStr[end] === '.' && !hasDot) {
                    hasDot = true;
                    end++;
                } else {
                    break;
                }
            }
            let hasBigSuffix = false;
            let hasQuadSuffix = false;
            if (!hasDot && (exprStr[end] === 'n' || exprStr[end] === 'N')) {
                hasBigSuffix = true;
                end++;
            } else if (exprStr[end] === 'q' || exprStr[end] === 'Q') {
                hasQuadSuffix = true;
                end++;
            }
            const rawNumStr = exprStr.slice(i, end);
            const numStr = hasQuadSuffix
                ? (rawNumStr.slice(0, -1) + 'q')
                : (hasBigSuffix ? (rawNumStr.slice(0, -1) + 'n') : rawNumStr);
            const tokenVal = (!hasDot && !hasBigSuffix && !hasQuadSuffix && isCanonicalSafeIntString(numStr))
                ? Number(numStr)
                : numStr;
            tokens.push({ type: 'NUMBER', value: tokenVal });
            i = end;
            afterValue = true;
            continue;
        }

        if (isVarStartChar(ch)) {
            let end = i + 1;
            while (end < len && isIdentPartChar(exprStr[end])) {
                end++;
            }

            // フォルダ階層ドット連結 (folder1.folder2.func) または rand.() / hrand.()
            while (end < len && exprStr[end] === '.') {
                if (end + 1 < len && isVarStartChar(exprStr[end + 1])) {
                    let segEnd = end + 2;
                    while (segEnd < len && isIdentPartChar(exprStr[segEnd])) segEnd++;
                    end = segEnd;
                } else {
                    let look = end + 1;
                    while (look < len && isSpaceChar(exprStr[look])) look++;
                    const curLower = toCasicKey(exprStr.slice(i, end));
                    if (exprStr[look] === '(' && (curLower === 'rand' || curLower === 'hrand' || curLower === 'randh')) {
                        end++;
                    }
                    break;
                }
            }

            const word = exprStr.slice(i, end);
            const lower = toCasicKey(word);

            if (word === '_') {
                throw new Error('"_" 単体を変数名として使用することはできません');
            }

            const prevHasSpace = (i > 0 && isSpaceChar(exprStr[i - 1]));
            const nextHasSpace = (end < len && isSpaceChar(exprStr[end]));
            if ((lower === 'and' || lower === 'xor' || lower === 'or') && prevHasSpace && nextHasSpace) {
                const opMap = { 'and': '&&', 'xor': '^^', 'or': '||' };
                tokens.push({ type: 'OP', value: opMap[lower] });
                i = end;
                afterValue = false;
                continue;
            }

            tokens.push({ type: 'IDENT', value: word, normKey: lower });
            i = end;
            afterValue = true;
            continue;
        }

        if (ch === '$') {
            throw new Error('変数名や式の途中に "$" は使用できません');
        }

        throw new Error('式の中に解釈できない文字があります: ' + ch);
    }

    return tokens;
}

function evalIndexToInt(nodeResult, defaultVal) {
    if (!nodeResult) return defaultVal;
    const v = nodeResult.value;
    if (typeof v === 'number') return v | 0;
    return Math.trunc(toCasicNum(v));
}

function applyStringBraceSlice(targetStr, startRes, endRes, hasColon) {
    const s = toDisplayString(targetStr);
    const sLen = s.length;
    if (sLen === 0) return "";

    if (!hasSurrogatePair(s)) {
        if (!hasColon) {
            let idx = evalIndexToInt(startRes, 1);
            if (idx < 0) idx = sLen + 1 + idx;
            if (idx < 1 || idx > sLen) return "";
            const ch = s[idx - 1];
            const c = ch.charCodeAt(0);
            return (c >= 48 && c <= 57) ? (c - 48) : ch;
        }
        let rawStart = startRes ? evalIndexToInt(startRes, 1) : 1;
        let rawEnd = endRes ? evalIndexToInt(endRes, sLen) : sLen;
        if (rawStart < 0) rawStart = sLen + 1 + rawStart;
        if (rawEnd < 0) rawEnd = sLen + 1 + rawEnd;

        const sIdx = Math.max(1, rawStart);
        const eIdx = Math.min(sLen, rawEnd);
        if (sIdx > eIdx || sIdx > sLen || eIdx < 1) return "";
        return s.slice(sIdx - 1, eIdx);
    }

    const chars = Array.from(s);
    const len = chars.length;

    if (!hasColon) {
        let idx = evalIndexToInt(startRes, 1);
        if (idx < 0) idx = len + 1 + idx;
        if (idx < 1 || idx > len) return "";
        const ch = chars[idx - 1];
        const c = ch.charCodeAt(0);
        return (ch.length === 1 && c >= 48 && c <= 57) ? (c - 48) : ch;
    }

    let rawStart = startRes ? evalIndexToInt(startRes, 1) : 1;
    let rawEnd = endRes ? evalIndexToInt(endRes, len) : len;
    if (rawStart < 0) rawStart = len + 1 + rawStart;
    if (rawEnd < 0) rawEnd = len + 1 + rawEnd;

    const sIdx = Math.max(1, rawStart);
    const eIdx = Math.min(len, rawEnd);
    if (sIdx > eIdx || sIdx > len || eIdx < 1) return "";
    return chars.slice(sIdx - 1, eIdx).join('');
}

function resolveArgAsCollectionOrValue(argRes) {
    if (!argRes) return "";
    if (Array.isArray(argRes.value) || isPlainDictObject(argRes.value)) {
        return argRes.value;
    }
    if (argRes.identName && argRes.value === '') {
        const k = argRes.normKey || toCasicKey(argRes.identName);
        if (hasArrayByKey(k)) return getArrayByKey(k);
        if (hasDictByKey(k)) return getDictByKey(k);
    }
    if (typeof argRes.value === 'number') return argRes.value;
    const s = String(argRes.value);
    if (s.startsWith('[') && s.endsWith(']')) {
        return parseCasicArrayLiteralString(s);
    }
    if (s.startsWith('{') && s.endsWith('}')) {
        const parsed = parseCasicJsonToDict(s);
        if (parsed.valid) return parsed.dict;
    }
    return argRes.value;
}

function resolveArgAsDict(argRes) {
    if (!argRes) return {};
    if (isPlainDictObject(argRes.value)) return argRes.value;
    if (argRes.identName) {
        const k = argRes.normKey || toCasicKey(argRes.identName);
        if (hasDictByKey(k)) return getDictByKey(k);
    }
    const parsed = parseCasicJsonToDict(argRes.value);
    return parsed.valid ? parsed.dict : {};
}

// ==========================================
// 4. トークン列 -> AST コンパイラ & 高速評価器
// ==========================================

const exprAstCache = new Map();

function buildAstFromTokens(tokens) {
    let pos = 0;

    function peek() {
        return pos < tokens.length ? tokens[pos] : null;
    }

    function consume() {
        return tokens[pos++];
    }

    function matchPunc(val) {
        const t = peek();
        if (t && t.type === 'PUNC' && t.value === val) {
            pos++;
            return true;
        }
        return false;
    }

    function matchOp(val) {
        const t = peek();
        if (t && t.type === 'OP' && t.value === val) {
            pos++;
            return true;
        }
        return false;
    }

    // 処理順15: ||, or
    function parseLogicalOr() {
        let left = parseLogicalXor();
        while (matchOp('||')) {
            const right = parseLogicalXor();
            left = { kind: 'OR', left: left, right: right };
        }
        return left;
    }

    // 処理順14: ^^, xor
    function parseLogicalXor() {
        let left = parseLogicalAnd();
        while (matchOp('^^')) {
            const right = parseLogicalAnd();
            left = { kind: 'XOR', left: left, right: right };
        }
        return left;
    }

    // 処理順13: &&, and
    function parseLogicalAnd() {
        let left = parseEquality();
        while (matchOp('&&')) {
            const right = parseEquality();
            left = { kind: 'AND', left: left, right: right };
        }
        return left;
    }

    // 処理順12: =, ==, !=, <>
    function parseEquality() {
        let left = parseRelational();
        while (true) {
            const t = peek();
            if (t && t.type === 'OP' && (t.value === '=' || t.value === '==' || t.value === '!=' || t.value === '<>')) {
                const op = consume().value;
                const right = parseRelational();
                left = { kind: 'EQ', op: op, left: left, right: right };
            } else {
                break;
            }
        }
        return left;
    }

    // 処理順11: <, <=, >, >=
    function parseRelational() {
        const first = parseShift();
        const ops = [];
        const operands = [first];

        while (true) {
            const t = peek();
            if (t && t.type === 'OP' && (t.value === '<' || t.value === '<=' || t.value === '>' || t.value === '>=')) {
                ops.push(consume().value);
                operands.push(parseShift());
            } else {
                break;
            }
        }

        if (ops.length === 0) return first;
        if (ops.length === 1) {
            return { kind: 'REL1', op: ops[0], left: operands[0], right: operands[1] };
        }
        return { kind: 'REL_CHAIN', ops: ops, operands: operands };
    }

    // 処理順10: <<, >>
    function parseShift() {
        let left = parseConcat();
        while (true) {
            const t = peek();
            if (t && t.type === 'OP' && (t.value === '<<' || t.value === '>>')) {
                const op = consume().value;
                const right = parseConcat();
                left = { kind: 'BIN_NUM', op: op, left: left, right: right };
            } else {
                break;
            }
        }
        return left;
    }

    // 処理順9: & (結合 — 加減より後、ビットシフトより前)
    function parseConcat() {
        let left = parseAdditive();
        while (matchOp('&')) {
            const right = parseAdditive();
            left = { kind: 'CONCAT', left: left, right: right };
        }
        return left;
    }

    // 処理順8: +, - (加減 — 結合より優先)
    function parseAdditive() {
        let left = parseMultiplicative();
        while (true) {
            const t = peek();
            if (t && t.type === 'OP' && (t.value === '+' || t.value === '-')) {
                const op = consume().value;
                const right = parseMultiplicative();
                left = { kind: 'ADD', op: op, left: left, right: right };
            } else {
                break;
            }
        }
        return left;
    }

    // 処理順7: *, ×, /, /., ÷, ÷., %
    function parseMultiplicative() {
        let left = parseExponentiation();
        while (true) {
            const t = peek();
            if (t && t.type === 'OP' && (t.value === '*' || t.value === '/' || t.value === '/.' || t.value === '%')) {
                const op = consume().value;
                const right = parseExponentiation();
                left = { kind: 'BIN_NUM', op: op, left: left, right: right };
            } else {
                break;
            }
        }
        return left;
    }

    // 処理順6: ^, **
    function parseExponentiation() {
        const left = parseBraceSlice();
        const t = peek();
        if (t && t.type === 'OP' && (t.value === '^' || t.value === '**')) {
            consume();
            const right = parseExponentiation();
            return { kind: 'BIN_NUM', op: '^', left: left, right: right };
        }
        return left;
    }

    // 処理順5: {}
    function parseBraceSlice() {
        let node = parseUnary();
        while (matchPunc('{')) {
            node = parseBraceSliceBody(node);
        }
        return node;
    }

    function parseBraceSliceBody(targetNode) {
        if (matchPunc('}')) {
            return { kind: 'DICT_REF', target: targetNode };
        }

        let startNode = null;
        let endNode = null;
        let hasColon = false;

        if (!matchPunc(':')) {
            startNode = parseLogicalOr();
            if (matchPunc(':')) {
                hasColon = true;
                if (!(peek() && peek().type === 'PUNC' && peek().value === '}')) {
                    endNode = parseLogicalOr();
                }
            }
        } else {
            hasColon = true;
            if (!(peek() && peek().type === 'PUNC' && peek().value === '}')) {
                endNode = parseLogicalOr();
            }
        }

        if (!matchPunc('}')) {
            throw new Error('文字列の範囲指定に対応する "}" がありません');
        }

        return { kind: 'BRACE_SLICE', target: targetNode, start: startNode, end: endNode, hasColon: hasColon };
    }

    // 処理順4: -, ~, !
    function parseUnary() {
        const t = peek();
        if (t && t.type === 'OP' && (t.value === '-' || t.value === '~' || t.value === '!')) {
            const op = consume().value;
            const operand = parseUnary();
            if (op === '!') {
                return { kind: 'NOT', operand: operand };
            }
            return { kind: 'NEG', operand: operand };
        }
        return parsePostfix();
    }

    // 処理順3: 関数(引数), 配列[番号], 配列[n1;n2;...], 辞書[キー]
    function parsePostfix() {
        let node = parsePrimary();

        while (true) {
            if (matchPunc('[')) {
                if (matchPunc(']')) {
                    node = { kind: 'BRACKET_EMPTY', target: node };
                    continue;
                }

                let firstExpr = null;
                if (!matchPunc(':')) {
                    firstExpr = parseLogicalOr();
                    if (matchPunc(':')) {
                        let secondExpr = null;
                        if (!(peek() && peek().type === 'PUNC' && peek().value === ']')) {
                            secondExpr = parseLogicalOr();
                        }
                        if (!matchPunc(']')) throw new Error('配列の範囲指定に対応する "]" がありません');
                        node = { kind: 'BRACKET_SLICE', target: node, start: firstExpr, end: secondExpr };
                        continue;
                    }
                } else {
                    let secondExpr = null;
                    if (!(peek() && peek().type === 'PUNC' && peek().value === ']')) {
                        secondExpr = parseLogicalOr();
                    }
                    if (!matchPunc(']')) throw new Error('配列の範囲指定に対応する "]" がありません');
                    node = { kind: 'BRACKET_SLICE', target: node, start: null, end: secondExpr };
                    continue;
                }

                const indices = [firstExpr];
                if (matchPunc(';')) {
                    indices.push(parseLogicalOr());
                    while (matchPunc(';')) {
                        indices.push(parseLogicalOr());
                    }
                    indices.reverse();
                } else {
                    while (matchPunc(',')) {
                        indices.push(parseLogicalOr());
                    }
                }
                if (!matchPunc(']')) throw new Error('配列の要素指定に対応する "]" がありません');
                if (indices.length === 1) {
                    node = { kind: 'BRACKET_1', target: node, index: indices[0] };
                } else {
                    node = { kind: 'BRACKET_N', target: node, indices: indices };
                }
                continue;
            }

            if (matchPunc('{')) {
                node = parseBraceSliceBody(node);
                continue;
            }

            break;
        }

        return node;
    }

    // 処理順1 & 2: リテラル / (式) / 識別子
    function parsePrimary() {
        const t = peek();
        if (!t) {
            return { kind: 'LIT', value: "", isTrueSpecial: false };
        }

        if (matchPunc('(')) {
            if (matchPunc(')')) {
                return { kind: 'LIT', value: "", isTrueSpecial: false };
            }
            const inner = parseLogicalOr();
            if (!matchPunc(')')) {
                throw new Error('対応する閉じ括弧 ")" がありません');
            }
            return inner;
        }

        if (t.type === 'ARRAY_LITERAL_RAW') {
            consume();
            if (t.hasDollar) {
                return { kind: 'ARR_LIT_DYN', raw: t.raw };
            }
            return { kind: 'ARR_LIT_STATIC', value: parseCasicArrayLiteralString(t.raw) };
        }

        if (t.type === 'JSON_LITERAL') {
            consume();
            const parsed = parseCasicJsonToDict(t.raw);
            if (!parsed.valid) {
                return { kind: 'LIT', value: t.raw, isTrueSpecial: false };
            }
            return { kind: 'JSON_LIT_STATIC', dict: parsed.dict };
        }

        if (t.type === 'STRING') {
            consume();
            return { kind: 'LIT', value: t.value, isTrueSpecial: t.isTrueLiteral === true };
        }

        if (t.type === 'NUMBER') {
            consume();
            return { kind: 'LIT', value: t.value, isTrueSpecial: false };
        }

        if (t.type === 'IDENT') {
            consume();
            const name = t.value;
            const normKey = t.normKey || toCasicKey(name);

            if (matchPunc('(')) {
                const args = [];
                if (!matchPunc(')')) {
                    args.push(parseLogicalOr());
                    while (matchPunc(',')) {
                        args.push(parseLogicalOr());
                    }
                    if (!matchPunc(')')) {
                        throw new Error('関数呼び出しに対応する ")" がありません');
                    }
                }
                return { kind: 'CALL', normFn: normKey, args: args };
            }

            if (normKey === 'true') return { kind: 'LIT', value: 1, isTrueSpecial: true, identName: name, normKey: 'true' };
            if (normKey === 'false') return { kind: 'LIT', value: 0, isTrueSpecial: false, identName: name, normKey: 'false' };

            return {
                kind: 'VAR',
                identName: name,
                normKey: normKey
            };
        }

        throw new Error('式の構文が正しくありません: ' + t.value);
    }

    const ast = parseLogicalOr();
    if (pos < tokens.length) {
        throw new Error('式の途中に解釈できない部分があります: ' + tokens[pos].value);
    }
    return ast;
}

function evalAstNodeFull(node) {
    switch (node.kind) {
        case 'LIT':
            return node;
        case 'VAR':
            return {
                value: getVarByKey(node.normKey),
                isTrueSpecial: false,
                identName: node.identName,
                normKey: node.normKey
            };
        case 'ADD': {
            const lVal = evalAstNodeValue(node.left);
            const rVal = evalAstNodeValue(node.right);
            if (typeof lVal === 'number' && typeof rVal === 'number') {
                const res = node.op === '+' ? (lVal + rVal) : (lVal - rVal);
                if (Number.isSafeInteger(res)) {
                    return { value: res, isTrueSpecial: false };
                }
            }
            return { value: applyNumericBinaryOp(lVal, rVal, node.op), isTrueSpecial: false };
        }
        case 'BIN_NUM': {
            const lVal = evalAstNodeValue(node.left);
            const rVal = evalAstNodeValue(node.right);
            return { value: applyNumericBinaryOp(lVal, rVal, node.op), isTrueSpecial: false };
        }
        case 'CONCAT': {
            const lVal = evalAstNodeValue(node.left);
            const rVal = evalAstNodeValue(node.right);
            return { value: toDisplayString(lVal) + toDisplayString(rVal), isTrueSpecial: false };
        }
        case 'REL1': {
            const lVal = evalAstNodeValue(node.left);
            const rVal = evalAstNodeValue(node.right);
            if (typeof lVal === 'number' && typeof rVal === 'number') {
                const op = node.op;
                const b = op === '<' ? (lVal < rVal) : (op === '<=' ? (lVal <= rVal) : (op === '>' ? (lVal > rVal) : (lVal >= rVal)));
                return { value: b ? 1 : 0, isTrueSpecial: false };
            }
            return { value: applyRelationalOp(lVal, rVal, node.op), isTrueSpecial: false };
        }
        case 'REL_CHAIN': {
            const ops = node.ops;
            const operands = node.operands;
            let prevVal = evalAstNodeValue(operands[0]);
            for (let i = 0; i < ops.length; i++) {
                const nextVal = evalAstNodeValue(operands[i + 1]);
                if (!applyRelationalOp(prevVal, nextVal, ops[i])) {
                    return { value: 0, isTrueSpecial: false };
                }
                prevVal = nextVal;
            }
            return { value: 1, isTrueSpecial: false };
        }
        case 'EQ': {
            const lRes = evalAstNodeFull(node.left);
            const rRes = evalAstNodeFull(node.right);
            return { value: applyEqualityOp(lRes, rRes, node.op), isTrueSpecial: false };
        }
        case 'AND': {
            const lVal = evalAstNodeValue(node.left);
            const rVal = evalAstNodeValue(node.right);
            return { value: (isCasicTruthy(lVal) && isCasicTruthy(rVal)) ? 1 : 0, isTrueSpecial: false };
        }
        case 'OR': {
            const lVal = evalAstNodeValue(node.left);
            const rVal = evalAstNodeValue(node.right);
            return { value: (isCasicTruthy(lVal) || isCasicTruthy(rVal)) ? 1 : 0, isTrueSpecial: false };
        }
        case 'XOR': {
            const b1 = isCasicTruthy(evalAstNodeValue(node.left));
            const b2 = isCasicTruthy(evalAstNodeValue(node.right));
            return { value: (b1 === b2) ? 0 : 1, isTrueSpecial: false };
        }
        case 'NOT':
            return { value: isCasicTruthy(evalAstNodeValue(node.operand)) ? 0 : 1, isTrueSpecial: false };
        case 'NEG': {
            const v = evalAstNodeValue(node.operand);
            if (typeof v === 'number' && v !== 0 && Number.isSafeInteger(-v)) {
                return { value: -v, isTrueSpecial: false };
            }
            return { value: applyNumericBinaryOp(0, v, '-'), isTrueSpecial: false };
        }
        case 'CALL': {
            const argNodes = node.args;
            const argResults = new Array(argNodes.length);
            for (let i = 0; i < argNodes.length; i++) {
                argResults[i] = evalAstNodeFull(argNodes[i]);
            }
            return { value: callBuiltinFunction(node.normFn, argResults), isTrueSpecial: false };
        }
        case 'BRACKET_1': {
            const targetNode = node.target;
            const idxVal = evalAstNodeValue(node.index);
            if (targetNode.kind === 'VAR') {
                const k = targetNode.normKey;
                if (hasDictByKey(k)) {
                    const dictObj = getDictByKey(k);
                    const kStr = toDisplayString(idxVal);
                    const val = Object.prototype.hasOwnProperty.call(dictObj, kStr) ? dictObj[kStr] : "";
                    return { value: val, isTrueSpecial: false };
                }
                const arr = getArrayByKey(k);
                const idx = typeof idxVal === 'number' ? (idxVal | 0) : Math.trunc(toCasicNum(idxVal));
                if (idx < 1 || idx > arr.length) return { value: "", isTrueSpecial: false };
                const elem = arr[idx - 1];
                return { value: Array.isArray(elem) ? cloneArrayDeep(elem) : elem, isTrueSpecial: false };
            }
            const tRes = evalAstNodeFull(targetNode);
            if (tRes.identName && hasDict(tRes.identName)) {
                const dictObj = getDict(tRes.identName);
                const kStr = toDisplayString(idxVal);
                const val = Object.prototype.hasOwnProperty.call(dictObj, kStr) ? dictObj[kStr] : "";
                return { value: val, isTrueSpecial: false };
            }
            const baseArr = tRes.identName ? getArray(tRes.identName) : (Array.isArray(tRes.value) ? tRes.value : []);
            const idx = typeof idxVal === 'number' ? (idxVal | 0) : Math.trunc(toCasicNum(idxVal));
            if (idx < 1 || idx > baseArr.length) return { value: "", isTrueSpecial: false };
            const elem = baseArr[idx - 1];
            return { value: Array.isArray(elem) ? cloneArrayDeep(elem) : elem, isTrueSpecial: false };
        }
        case 'BRACKET_N': {
            const tRes = evalAstNodeFull(node.target);
            const k = tRes.normKey || (tRes.identName ? toCasicKey(tRes.identName) : null);
            if (k && hasDictByKey(k)) {
                let cur = getDictByKey(k);
                for (let i = 0; i < node.indices.length; i++) {
                    const kStr = toDisplayString(evalAstNodeValue(node.indices[i]));
                    if (typeof cur === 'string' && cur.startsWith('{')) {
                        const p = parseCasicJsonToDict(cur);
                        cur = p.valid ? p.dict : {};
                    }
                    if (!isPlainDictObject(cur) || !Object.prototype.hasOwnProperty.call(cur, kStr)) {
                        return { value: "", isTrueSpecial: false };
                    }
                    cur = cur[kStr];
                }
                return { value: cur, isTrueSpecial: false };
            }
            let cur = k ? getArrayByKey(k) : (Array.isArray(tRes.value) ? tRes.value : []);
            for (let i = 0; i < node.indices.length; i++) {
                if (!Array.isArray(cur)) return { value: "", isTrueSpecial: false };
                const idxVal = evalAstNodeValue(node.indices[i]);
                const idx = typeof idxVal === 'number' ? (idxVal | 0) : Math.trunc(toCasicNum(idxVal));
                if (idx < 1 || idx > cur.length) return { value: "", isTrueSpecial: false };
                cur = cur[idx - 1];
            }
            return { value: Array.isArray(cur) ? cloneArrayDeep(cur) : cur, isTrueSpecial: false };
        }
        case 'BRACKET_EMPTY': {
            if (node.target.kind === 'VAR') {
                return { value: getArrayByKey(node.target.normKey), isTrueSpecial: false };
            }
            const tRes = evalAstNodeFull(node.target);
            const baseArr = tRes.identName ? getArray(tRes.identName) : (Array.isArray(tRes.value) ? tRes.value : []);
            return { value: baseArr, isTrueSpecial: false };
        }
        case 'BRACKET_SLICE': {
            const tRes = evalAstNodeFull(node.target);
            const baseArr = tRes.normKey ? getArrayByKey(tRes.normKey) : (tRes.identName ? getArray(tRes.identName) : (Array.isArray(tRes.value) ? tRes.value : []));
            const len = baseArr.length;
            const sIdx = node.start ? Math.max(1, evalIndexToInt(evalAstNodeFull(node.start), 1)) : 1;
            const eIdx = node.end ? Math.min(len, evalIndexToInt(evalAstNodeFull(node.end), len)) : len;
            if (sIdx > eIdx || sIdx > len || eIdx < 1) return { value: [], isTrueSpecial: false };
            return { value: cloneArrayDeep(baseArr.slice(sIdx - 1, eIdx)), isTrueSpecial: false };
        }
        case 'DICT_REF': {
            if (node.target.kind === 'VAR') {
                const d = getDictByKey(node.target.normKey);
                return { value: d ? d : {}, isTrueSpecial: false };
            }
            const tRes = evalAstNodeFull(node.target);
            if (tRes.identName) {
                const d = getDict(tRes.identName);
                return { value: d ? d : {}, isTrueSpecial: false };
            }
            return { value: {}, isTrueSpecial: false };
        }
        case 'BRACE_SLICE': {
            const targetVal = evalAstNodeValue(node.target);
            const startRes = node.start ? evalAstNodeFull(node.start) : null;
            const endRes = node.end ? evalAstNodeFull(node.end) : null;
            return {
                value: applyStringBraceSlice(targetVal, startRes, endRes, node.hasColon),
                isTrueSpecial: false
            };
        }
        case 'ARR_LIT_STATIC':
            return { value: cloneArrayDeep(node.value), isTrueSpecial: false };
        case 'ARR_LIT_DYN':
            return { value: parseCasicArrayLiteralString(node.raw), isTrueSpecial: false };
        case 'JSON_LIT_STATIC':
            return { value: cloneDictDeep(node.dict), isTrueSpecial: false };
        default:
            return { value: "", isTrueSpecial: false };
    }
}

function evalAstNodeValue(node) {
    switch (node.kind) {
        case 'LIT':
            return node.value;
        case 'VAR':
            return getVarByKey(node.normKey);
        case 'ADD': {
            const lVal = evalAstNodeValue(node.left);
            const rVal = evalAstNodeValue(node.right);
            if (typeof lVal === 'number' && typeof rVal === 'number') {
                const res = node.op === '+' ? (lVal + rVal) : (lVal - rVal);
                if (Number.isSafeInteger(res)) return res;
            }
            return applyNumericBinaryOp(lVal, rVal, node.op);
        }
        case 'BIN_NUM':
            return applyNumericBinaryOp(evalAstNodeValue(node.left), evalAstNodeValue(node.right), node.op);
        case 'CONCAT':
            return toDisplayString(evalAstNodeValue(node.left)) + toDisplayString(evalAstNodeValue(node.right));
        case 'REL1': {
            const lVal = evalAstNodeValue(node.left);
            const rVal = evalAstNodeValue(node.right);
            if (typeof lVal === 'number' && typeof rVal === 'number') {
                const op = node.op;
                return (op === '<' ? (lVal < rVal) : (op === '<=' ? (lVal <= rVal) : (op === '>' ? (lVal > rVal) : (lVal >= rVal)))) ? 1 : 0;
            }
            return applyRelationalOp(lVal, rVal, node.op);
        }
        default:
            return evalAstNodeFull(node).value;
    }
}

function compileExpressionToAst(expr) {
    if (typeof expr === 'number') {
        return { kind: 'LIT', value: expr, isTrueSpecial: false };
    }
    const s = cleanText(expr);
    if (s === '') {
        return { kind: 'LIT', value: "", isTrueSpecial: false };
    }
    const cached = exprAstCache.get(s);
    if (cached !== undefined) {
        return cached;
    }
    const tokens = tokenizeExpression(s);
    const ast = tokens.length === 0
        ? { kind: 'LIT', value: "", isTrueSpecial: false }
        : buildAstFromTokens(tokens);

    if (exprAstCache.size > 8192) {
        exprAstCache.clear();
    }
    exprAstCache.set(s, ast);
    return ast;
}

function evaluateCompiledAst(ast) {
    return evalAstNodeValue(ast);
}

function evaluateExpression(expr) {
    if (typeof expr === 'number') return expr;
    const s = cleanText(expr);
    if (s === '') return "";
    const ast = compileExpressionToAst(s);
    return evalAstNodeValue(ast);
}