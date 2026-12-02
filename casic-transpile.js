// ==========================================
// CASIC -> JavaScript / HTML トランスコンパイラ (casic-transpile.js)
// ==========================================

// 1. 仮想タブ切り替えの拡張（「⚡ JS変換」タブ対応）
(function() {
    const origSwitchTab = window.switchVirtualTab;
    window.switchVirtualTab = function(tabName) {
        const jsPane = document.getElementById('tab-pane-js');
        const jsBtn = document.getElementById('tab-btn-js');

        if (tabName === 'js') {
            const otherTabs = ['code', 'func', 'import', 'settings'];
            for (let i = 0; i < otherTabs.length; i++) {
                const p = document.getElementById('tab-pane-' + otherTabs[i]);
                const b = document.getElementById('tab-btn-' + otherTabs[i]);
                if (p) p.classList.add('hidden');
                if (b) b.classList.remove('active');
            }
            if (jsPane) jsPane.classList.remove('hidden');
            if (jsBtn) jsBtn.classList.add('active');
            window.currentActiveTab = 'js';
            refreshTranspiledJsUI();
            return;
        }

        if (jsPane) jsPane.classList.add('hidden');
        if (jsBtn) jsBtn.classList.remove('active');
        if (typeof origSwitchTab === 'function') {
            origSwitchTab(tabName);
        }
    };
})();

// ==========================================
// 2. 識別子変換・非同期/ゲーム判定・シンボル収集
// ==========================================

const GAME_SYS_VARS = new Set(['mouse_x', 'mouse_y', 'mouse_wheel']);
const GRAPHICS_AUDIO_CMDS = new Set([
    'g_size', 'g_smooth', 'g_clear', 'g_line', 'g_poly',
    'g_rect', 'g_circle', 'g_image', 'g_text', 'a_play', 'a_stop'
]);
const GAME_GFX_FUNCS = new Set([
    'g_shape', 'g_image', 'g_text', 'a_sound', 'g_color',
    'key', 'key_down', 'key_up', 'fps'
]);

const DIRECT_BUILTIN_FUNCS = new Set([
    'abs', 'not', 'sqrt', 'round', 'floor', 'ceil', 'trunc',
    'min', 'max', 'sum', 'len', 'clamp', 'find', 'bs',
    'ord', 'chr', 'str', 'num', 'big', 'if'
]);

function normalizeCasicIdent(rawName) {
    if (typeof toCasicKey === 'function') {
        return toCasicKey(rawName);
    }
    return cleanText(rawName).replace(/[A-Z]/g, function(ch) {
        return String.fromCharCode(ch.charCodeAt(0) + 32);
    });
}

function isCanonicalSafeIntLiteral(s) {
    if (!s || s.length === 0 || s.length > 15) return false;
    if (s === '0') return true;
    let i = 0;
    if (s[0] === '-') {
        if (s.length === 1) return false;
        i = 1;
    }
    if (s[i] < '1' || s[i] > '9') return false;
    for (i++; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 48 || c > 57) return false;
    }
    return true;
}

// 関数内の _ 始まりおよび引数はローカル(_l_)、関数外の _ 始まりはグローバル(_v_)として分離
function toJsVarName(rawName, ctx) {
    const key = normalizeCasicIdent(rawName);
    if (ctx && ctx.inFunction) {
        if (key.startsWith('_') || (ctx.paramSet && ctx.paramSet.has(key))) {
            ctx.localVars.add(key);
            return '_l_' + key;
        }
    }
    if (ctx) ctx.globalVars.add(key);
    return '_v_' + key;
}

function toJsArrName(rawName, ctx) {
    const key = stripArraySuffix(rawName);
    if (ctx && ctx.inFunction && key.startsWith('_')) {
        ctx.localArrays.add(key);
        return '_la_' + key;
    }
    if (ctx) ctx.globalArrays.add(key);
    return '_a_' + key;
}

function toJsDictName(rawName, ctx) {
    const key = stripDictSuffix(rawName);
    if (ctx && ctx.inFunction && key.startsWith('_')) {
        ctx.localDicts.add(key);
        return '_ld_' + key;
    }
    if (ctx) ctx.globalDicts.add(key);
    return '_d_' + key;
}

function toJsFuncName(rawName) {
    const key = normalizeCasicIdent(rawName);
    return '_f_' + key;
}

function isKnownDictInCtx(rawName, ctx) {
    const key = stripDictSuffix(rawName);
    if (ctx && ctx.inFunction && key.startsWith('_')) {
        return ctx.localDicts.has(key);
    }
    if (ctx && ctx.globalDicts.has(key)) return true;
    return hasDict(key);
}

function isKnownArrInCtx(rawName, ctx) {
    const key = stripArraySuffix(rawName);
    if (ctx && ctx.inFunction && key.startsWith('_')) {
        return ctx.localArrays.has(key);
    }
    if (ctx && ctx.globalArrays.has(key)) return true;
    return hasArray(key);
}

function scanSingleStatementForSymbols(stmtRaw, ctx) {
    const stmt = cleanText(stmtRaw);
    if (!stmt) return;

    const cmdLen = readCommandWordLength(stmt);
    const rawCmd = cmdLen > 0 ? normalizeCasicIdent(stmt.slice(0, cmdLen)) : '';
    const normCmd = normalizeCommandName(rawCmd);
    const restAfterCmd = stmt.slice(cmdLen);
    const rest = cleanText(restAfterCmd);

    if (rawCmd === 'fun' && (stmt.length === 3 || isSpaceChar(stmt[3]))) {
        const parsedFun = parseFunHeader(rest);
        if (!parsedFun.error) {
            const fnKey = normalizeCasicIdent(parsedFun.funcName);
            const normParams = parsedFun.params.map(normalizeCasicIdent);
            ctx.userFunctions.add(fnKey);
            if (parsedFun.inlineCode) {
                const tempFnCtx = {
                    inFunction: true,
                    isAsyncMode: ctx.isAsyncMode,
                    needsGameRuntime: ctx.needsGameRuntime,
                    usedBuiltins: ctx.usedBuiltins,
                    paramSet: new Set(normParams),
                    localVars: new Set(),
                    localArrays: new Set(),
                    localDicts: new Set(),
                    globalVars: ctx.globalVars,
                    globalArrays: ctx.globalArrays,
                    globalDicts: ctx.globalDicts,
                    userFunctions: ctx.userFunctions
                };
                scanInlineCodeForSymbols(parsedFun.inlineCode, tempFnCtx);
                if (tempFnCtx.isAsyncMode) {
                    ctx.isAsyncMode = true;
                    ctx.needsGameRuntime = true;
                }
                if (tempFnCtx.needsGameRuntime) {
                    ctx.needsGameRuntime = true;
                }
            }
        }
        return;
    }

    if (isVarStartChar(stmt[0])) {
        let i = 1;
        while (i < stmt.length && isIdentPartChar(stmt[i])) i++;
        const ident = stmt.slice(0, i);
        const keyIdent = normalizeCasicIdent(ident);
        const afterIdent = cleanText(stmt.slice(i));

        if (afterIdent.startsWith('{}')) {
            const op = matchAssignmentOp(cleanText(afterIdent.slice(2)));
            if (op) {
                toJsDictName(keyIdent, ctx);
                return;
            }
        }
        if (afterIdent.startsWith('[')) {
            if (!isKnownDictInCtx(keyIdent, ctx)) {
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
                if (closeIdx !== -1 && matchAssignmentOp(cleanText(afterIdent.slice(closeIdx + 1)))) {
                    toJsArrName(keyIdent, ctx);
                    return;
                }
            }
        }
        if (!COMMAND_KEYWORDS.has(keyIdent) && matchAssignmentOp(afterIdent)) {
            toJsVarName(keyIdent, ctx);
            return;
        }
    }

    const isCmdBoundary = (restAfterCmd === '' || isSpaceChar(restAfterCmd[0]) || restAfterCmd[0] === '(' || restAfterCmd[0] === '"' || restAfterCmd[0] === "'" || restAfterCmd[0] === '/');
    if (isCmdBoundary) {
        if (GRAPHICS_AUDIO_CMDS.has(normCmd)) {
            ctx.needsGameRuntime = true;
        }
        if (normCmd === 'game' || normCmd === 'frame' || normCmd === 'wait' || normCmd === 'stop') {
            ctx.isAsyncMode = true;
            ctx.needsGameRuntime = true;
        } else if (normCmd === 'fetch') {
            ctx.needsGameRuntime = true;
            const parsedFetch = parseCommandOptionAndTarget(rest);
            const opt = parsedFetch.optStr !== null ? cleanText(parsedFetch.optStr).toLowerCase() : 'true';
            if (opt !== 'false' && opt !== '0') {
                ctx.isAsyncMode = true;
            }
            const fArgs = splitCommandTargetArgs(parsedFetch.targetStr);
            if (fArgs.length >= 1 && isValidVarIdentifier(fArgs[0])) {
                toJsVarName(fArgs[0], ctx);
            }
        }
    }

    if (rawCmd === 'if' || rawCmd === 'elseif' || rawCmd === 'while' || rawCmd === 'after' || (rawCmd === 'else' && rest.startsWith('('))) {
        const paren = extractParenHead(rest);
        if (paren && paren.after) {
            scanInlineCodeForSymbols(paren.after, ctx);
        }
        return;
    }
    if (rawCmd === 'for') {
        const paren = extractParenHead(rest);
        if (paren) {
            const parts = splitTopLevelComma(paren.inside);
            if (parts.length === 2 && isValidVarIdentifier(parts[0])) {
                toJsVarName(parts[0], ctx);
            }
            if (paren.after) {
                scanInlineCodeForSymbols(paren.after, ctx);
            }
        }
        return;
    }
    if (rawCmd === 'else' && rest !== '' && matchAssignmentOp(rest) === null) {
        scanInlineCodeForSymbols(rest, ctx);
        return;
    }

    if (normCmd === 'in' && matchAssignmentOp(rest) === null && !rest.startsWith('[')) {
        const parsedIn = parseCommandOptionAndTarget(rest);
        const targets = splitInTargetList(parsedIn.targetStr);
        for (let t = 0; t < targets.length; t++) {
            const spec = parseArrayTargetSpec(targets[t]);
            if (spec.hasExplicitBrackets && isValidVarIdentifier(spec.name)) {
                toJsArrName(spec.name, ctx);
            } else if (isValidVarIdentifier(targets[t])) {
                toJsVarName(targets[t], ctx);
            }
        }
    } else if ((normCmd === 'charin' || normCmd === 'allin') && matchAssignmentOp(rest) === null) {
        const parsedC = parseCommandOptionAndTarget(rest);
        if (isValidVarIdentifier(parsedC.targetStr)) {
            toJsVarName(parsedC.targetStr, ctx);
        }
    } else if (normCmd === 'watch' && matchAssignmentOp(rest) === null) {
        const parsedW = parseCommandOptionAndTarget(rest);
        const wTargets = splitCommandTargetArgs(parsedW.targetStr);
        for (let w = 0; w < wTargets.length; w++) {
            if (isValidVarIdentifier(wTargets[w])) toJsVarName(wTargets[w], ctx);
        }
    } else if (normCmd === 'push' && matchAssignmentOp(rest) === null) {
        const parsedP = parseCommandOptionAndTarget(rest);
        const args = splitCommandTargetArgs(parsedP.targetStr);
        if (args.length > 0) {
            const first = cleanText(args[0]);
            if (first.endsWith('{}')) toJsDictName(first, ctx);
            else {
                const spec = parseArrayTargetSpec(first);
                if (isValidVarIdentifier(spec.name)) toJsArrName(spec.name, ctx);
            }
        }
    }
}

function scanInlineCodeForSymbols(codeStr, ctx) {
    const stmts = splitStatementsByColon(codeStr);
    for (let i = 0; i < stmts.length; i++) {
        scanSingleStatementForSymbols(stmts[i], ctx);
    }
}

function preScanSymbolsForTranspile(lines, cfStructure, ctx) {
    let lIdx = 0;
    while (lIdx < lines.length) {
        const info = (cfStructure && cfStructure.lineInfos[lIdx]) ? cfStructure.lineInfos[lIdx] : classifyControlLine(lines[lIdx]);

        if (!ctx.inFunction && info.kind === 'fun_multi' && info.block) {
            const fnKey = normalizeCasicIdent(info.funcName || info.funcNameLower);
            const normParams = (info.params || []).map(normalizeCasicIdent);
            ctx.userFunctions.add(fnKey);
            const fnBodyLines = lines.slice(lIdx + 1, info.block.endLine);
            const fnCf = buildControlFlowStructure(fnBodyLines, 1, false);
            const tempFnCtx = {
                inFunction: true,
                isAsyncMode: ctx.isAsyncMode,
                needsGameRuntime: ctx.needsGameRuntime,
                usedBuiltins: ctx.usedBuiltins,
                paramSet: new Set(normParams),
                localVars: new Set(),
                localArrays: new Set(),
                localDicts: new Set(),
                globalVars: ctx.globalVars,
                globalArrays: ctx.globalArrays,
                globalDicts: ctx.globalDicts,
                userFunctions: ctx.userFunctions
            };
            preScanSymbolsForTranspile(fnBodyLines, fnCf, tempFnCtx);
            if (tempFnCtx.isAsyncMode) {
                ctx.isAsyncMode = true;
                ctx.needsGameRuntime = true;
            }
            if (tempFnCtx.needsGameRuntime) {
                ctx.needsGameRuntime = true;
            }
            lIdx = info.block.endLine + 1;
            continue;
        }

        scanInlineCodeForSymbols(lines[lIdx], ctx);
        lIdx++;
    }
}

// ==========================================
// 3. 式のトークナイザ & JSコード生成パーサ（処理順 1〜15）
// ==========================================

function transpileArrayLiteralRaw(rawStr, ctx) {
    const s = cleanText(rawStr);
    if (!s.startsWith('[') || !s.endsWith(']')) {
        return isCanonicalSafeIntLiteral(s) ? s : JSON.stringify(s);
    }
    const inner = cleanText(s.slice(1, -1));
    if (inner === '') return '[]';
    const parts = splitTopLevelComma(inner);
    const jsElems = parts.map(function(part) {
        const p = cleanText(part);
        if (p === '') return '""';
        if (p.startsWith('[') && p.endsWith(']')) {
            return transpileArrayLiteralRaw(p, ctx);
        }
        if (p.startsWith('{') && p.endsWith('}')) {
            return '_rt.parseJsonOrEmpty(' + JSON.stringify(p) + ')';
        }
        if (p.startsWith('$')) {
            const exprPart = cleanText(p.slice(1));
            if (exprPart === '') return '""';
            return transpileExpressionToJs(exprPart, ctx);
        }
        if ((p.startsWith('"') && p.endsWith('"')) || (p.startsWith("'") && p.endsWith("'"))) {
            if (p.length >= 2) {
                return JSON.stringify(unescapeCasicString(p.slice(1, -1)));
            }
        }
        if (p.startsWith('/')) {
            return JSON.stringify(unescapeCasicString(p.slice(1)));
        }
        const unesc = unescapeCasicString(p);
        if (isCanonicalSafeIntLiteral(unesc)) {
            return unesc;
        }
        return JSON.stringify(unesc);
    });
    return '[' + jsElems.join(', ') + ']';
}

function tokenizeExpressionForTranspile(exprStr) {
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
            while (end < len && exprStr[end] !== q) end++;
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
            let depth = 0, quoteChar = null, end = i;
            while (end < len) {
                const c = exprStr[end];
                if (c === '"' || c === "'") {
                    if (quoteChar === null) quoteChar = c;
                    else if (quoteChar === c) quoteChar = null;
                } else if (quoteChar === null) {
                    if (c === '[') depth++;
                    else if (c === ']') { depth--; if (depth === 0) break; }
                }
                end++;
            }
            if (end >= len) throw new Error('配列リテラルに対応する "]" がありません');
            tokens.push({
                type: 'ARRAY_LITERAL_RAW',
                raw: exprStr.slice(i, end + 1)
            });
            i = end + 1;
            afterValue = true;
            continue;
        }

        if (ch === '{' && !afterValue) {
            let depth = 0, quoteChar = null, end = i;
            while (end < len) {
                const c = exprStr[end];
                if (c === '"' || c === "'") {
                    if (quoteChar === null) quoteChar = c;
                    else if (quoteChar === c) quoteChar = null;
                } else if (quoteChar === null) {
                    if (c === '{') depth++;
                    else if (c === '}') { depth--; if (depth === 0) break; }
                }
                end++;
            }
            if (end >= len) throw new Error('JSONリテラルに対応する "}" がありません');
            tokens.push({
                type: 'JSON_LITERAL',
                raw: exprStr.slice(i, end + 1)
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
            if (nextCh === 's') { tokens.push({ type: 'STRING', value: ' ', isTrueLiteral: false }); i += 2; afterValue = true; continue; }
            if (nextCh === 'n') { tokens.push({ type: 'STRING', value: '\n', isTrueLiteral: false }); i += 2; afterValue = true; continue; }
            if (nextCh === 't') { tokens.push({ type: 'STRING', value: '\t', isTrueLiteral: false }); i += 2; afterValue = true; continue; }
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
        if (ch === ',' || ch === ':') {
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

        if (ch === CHAR_CARET) { tokens.push({ type: 'OP', value: '^' }); i++; afterValue = false; continue; }
        if (ch === '*' || ch === CHAR_MUL_U) { tokens.push({ type: 'OP', value: '*' }); i++; afterValue = false; continue; }
        if (ch === CHAR_DIV_U) { tokens.push({ type: 'OP', value: '/' }); i++; afterValue = false; continue; }
        if (ch === '%' || ch === '+' || ch === '-' || ch === '&' ||
            ch === '~' || ch === '!' || ch === '<' || ch === '>' || ch === '=') {
            tokens.push({ type: 'OP', value: ch });
            i++;
            afterValue = false;
            continue;
        }

        if (isDigitChar(ch) || (ch === '.' && isDigitChar(exprStr[i + 1]))) {
            let end = i, hasDot = false;
            while (end < len) {
                if (isDigitChar(exprStr[end])) end++;
                else if (exprStr[end] === '.' && !hasDot) { hasDot = true; end++; }
                else break;
            }
            if (!hasDot && (exprStr[end] === 'n' || exprStr[end] === 'N')) end++;
            tokens.push({ type: 'NUMBER', value: exprStr.slice(i, end) });
            i = end;
            afterValue = true;
            continue;
        }

        if (isVarStartChar(ch)) {
            let end = i + 1;
            while (end < len && isIdentPartChar(exprStr[end])) end++;
            let word = exprStr.slice(i, end);
            let lower = normalizeCasicIdent(word);

            if (word === '_') throw new Error('"_" 単体を変数名として使用することはできません');

            if (exprStr[end] === '.') {
                let look = end + 1;
                while (look < len && isSpaceChar(exprStr[look])) look++;
                if (exprStr[look] === '(' && (lower === 'rand' || lower === 'hrand')) {
                    word += '.';
                    lower += '.';
                    end++;
                }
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

            tokens.push({ type: 'IDENT', value: word });
            i = end;
            afterValue = true;
            continue;
        }

        throw new Error('式の中に解釈できない文字があります: ' + ch);
    }

    return tokens;
}

function resolveIdentifierNodeAsCollectionOrVar(node, ctx) {
    if (!node || !node.identName) return node ? node.code : '""';
    const key = normalizeCasicIdent(node.identName);
    if (key === 'true') return '1';
    if (key === 'false') return '0';
    if (ctx.needsGameRuntime && GAME_SYS_VARS.has(key) && !(ctx.inFunction && ctx.paramSet && ctx.paramSet.has(key))) {
        return '_rt.getSysVar(' + JSON.stringify(key) + ', ' + toJsVarName(key, ctx) + ')';
    }

    const isVarKnown = ctx.inFunction
        ? (key.startsWith('_') ? ctx.localVars.has(key) : ((ctx.paramSet && ctx.paramSet.has(key)) || ctx.localVars.has(key) || ctx.globalVars.has(key)))
        : ctx.globalVars.has(key);

    if (!isVarKnown) {
        if (isKnownArrInCtx(key, ctx)) return toJsArrName(key, ctx);
        if (isKnownDictInCtx(key, ctx)) return toJsDictName(key, ctx);
    }
    return toJsVarName(key, ctx);
}

function transpileArgAllowingCollection(exprStr, ctx) {
    const s = cleanText(exprStr);
    if (s === '') return '""';
    if (s.endsWith('[]') && isValidVarIdentifier(s.slice(0, -2))) {
        return toJsArrName(s, ctx);
    }
    if (s.endsWith('{}') && isValidVarIdentifier(s.slice(0, -2))) {
        return toJsDictName(s, ctx);
    }
    if (isValidVarIdentifier(s)) {
        const key = normalizeCasicIdent(s);
        const isVarKnown = ctx.inFunction
            ? (key.startsWith('_') ? ctx.localVars.has(key) : ((ctx.paramSet && ctx.paramSet.has(key)) || ctx.localVars.has(key) || ctx.globalVars.has(key)))
            : ctx.globalVars.has(key);
        if (!isVarKnown) {
            if (isKnownDictInCtx(key, ctx)) return toJsDictName(key, ctx);
            if (isKnownArrInCtx(key, ctx)) return toJsArrName(key, ctx);
        }
    }
    return transpileExpressionToJs(s, ctx);
}

function wrapTruthyIfNeeded(node) {
    if (!node) return 'false';
    if (node.isBoolInt) return node.code;
    return '_rt.truthy(' + node.code + ')';
}

function transpileTokensToJsNode(tokens, ctx) {
    let pos = 0;

    function peek() { return pos < tokens.length ? tokens[pos] : null; }
    function consume() { return tokens[pos++]; }
    function matchPunc(val) {
        const t = peek();
        if (t && t.type === 'PUNC' && t.value === val) { pos++; return true; }
        return false;
    }
    function matchOp(val) {
        const t = peek();
        if (t && t.type === 'OP' && t.value === val) { pos++; return true; }
        return false;
    }

    // 処理順15: ||, or
    function parseLogicalOr() {
        let left = parseLogicalXor();
        while (matchOp('||')) {
            const right = parseLogicalXor();
            left = {
                code: '((' + wrapTruthyIfNeeded(left) + ' || ' + wrapTruthyIfNeeded(right) + ') ? 1 : 0)',
                isTrueSpecial: false,
                isBoolInt: true,
                isDirectVarVal: true
            };
        }
        return left;
    }

    // 処理順14: ^^, xor
    function parseLogicalXor() {
        let left = parseLogicalAnd();
        while (matchOp('^^')) {
            const right = parseLogicalAnd();
            const lBool = left.isBoolInt ? ('Boolean(' + left.code + ')') : ('_rt.truthy(' + left.code + ')');
            const rBool = right.isBoolInt ? ('Boolean(' + right.code + ')') : ('_rt.truthy(' + right.code + ')');
            left = {
                code: '((' + lBool + ' !== ' + rBool + ') ? 1 : 0)',
                isTrueSpecial: false,
                isBoolInt: true,
                isDirectVarVal: true
            };
        }
        return left;
    }

    // 処理順13: &&, and
    function parseLogicalAnd() {
        let left = parseEquality();
        while (matchOp('&&')) {
            const right = parseEquality();
            left = {
                code: '((' + wrapTruthyIfNeeded(left) + ' && ' + wrapTruthyIfNeeded(right) + ') ? 1 : 0)',
                isTrueSpecial: false,
                isBoolInt: true,
                isDirectVarVal: true
            };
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
                const lTrue = left.isTrueSpecial ? 'true' : 'false';
                const rTrue = right.isTrueSpecial ? 'true' : 'false';
                left = {
                    code: '_rt.eqOp(' + left.code + ', ' + right.code + ', ' + JSON.stringify(op) + ', ' + lTrue + ', ' + rTrue + ')',
                    isTrueSpecial: false,
                    isBoolInt: true,
                    isDirectVarVal: true
                };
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
            return {
                code: '_rt.relOp(' + operands[0].code + ', ' + operands[1].code + ', ' + JSON.stringify(ops[0]) + ')',
                isTrueSpecial: false,
                isBoolInt: true,
                isDirectVarVal: true
            };
        }

        const opStrs = ops.map(function(o) { return JSON.stringify(o); }).join(', ');
        const valStrs = operands.map(function(o) { return o.code; }).join(', ');
        return {
            code: '_rt.relChain([' + valStrs + '], [' + opStrs + '])',
            isTrueSpecial: false,
            isBoolInt: true,
            isDirectVarVal: true
        };
    }

    // 処理順10: <<, >>
    function parseShift() {
        let left = parseConcat();
        while (true) {
            const t = peek();
            if (t && t.type === 'OP' && (t.value === '<<' || t.value === '>>')) {
                const op = consume().value;
                const right = parseConcat();
                left = {
                    code: '_rt.numOp(' + left.code + ', ' + right.code + ', ' + JSON.stringify(op) + ')',
                    isTrueSpecial: false,
                    isBoolInt: false,
                    isDirectVarVal: true
                };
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
            left = {
                code: '(_rt.disp(' + left.code + ') + _rt.disp(' + right.code + '))',
                isTrueSpecial: false,
                isBoolInt: false,
                isDirectVarVal: false
            };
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
                left = {
                    code: '_rt.numOp(' + left.code + ', ' + right.code + ', ' + JSON.stringify(op) + ')',
                    isTrueSpecial: false,
                    isBoolInt: false,
                    isDirectVarVal: true
                };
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
                left = {
                    code: '_rt.numOp(' + left.code + ', ' + right.code + ', ' + JSON.stringify(op) + ')',
                    isTrueSpecial: false,
                    isBoolInt: false,
                    isDirectVarVal: true
                };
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
            return {
                code: '_rt.numOp(' + left.code + ', ' + right.code + ', "^")',
                isTrueSpecial: false,
                isBoolInt: false,
                isDirectVarVal: true
            };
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
            if (targetNode.identName) {
                return { code: toJsDictName(targetNode.identName, ctx), isTrueSpecial: false, isBoolInt: false, isDirectVarVal: false };
            }
            return { code: '({})', isTrueSpecial: false, isBoolInt: false, isDirectVarVal: false };
        }

        let startCode = 'null';
        let endCode = 'null';
        let hasColon = false;

        if (!matchPunc(':')) {
            startCode = parseLogicalOr().code;
            if (matchPunc(':')) {
                hasColon = true;
                if (!(peek() && peek().type === 'PUNC' && peek().value === '}')) {
                    endCode = parseLogicalOr().code;
                }
            }
        } else {
            hasColon = true;
            if (!(peek() && peek().type === 'PUNC' && peek().value === '}')) {
                endCode = parseLogicalOr().code;
            }
        }

        if (!matchPunc('}')) {
            throw new Error('文字列の範囲指定に対応する "}" がありません');
        }

        return {
            code: '_rt.strSlice(' + targetNode.code + ', ' + startCode + ', ' + endCode + ', ' + (hasColon ? 'true' : 'false') + ')',
            isTrueSpecial: false,
            isBoolInt: false,
            isDirectVarVal: !hasColon
        };
    }

    // 処理順4: -, ~, !
    function parseUnary() {
        const t = peek();
        if (t && t.type === 'OP' && (t.value === '-' || t.value === '~' || t.value === '!')) {
            const op = consume().value;
            const operand = parseUnary();
            if (op === '!') {
                return {
                    code: '(' + wrapTruthyIfNeeded(operand) + ' ? 0 : 1)',
                    isTrueSpecial: false,
                    isBoolInt: true,
                    isDirectVarVal: true
                };
            } else {
                return {
                    code: '_rt.numOp(0, ' + operand.code + ', "-")',
                    isTrueSpecial: false,
                    isBoolInt: false,
                    isDirectVarVal: true
                };
            }
        }
        return parsePostfix();
    }

    // 処理順3: 関数(引数), 配列[番号], 辞書[キー]
    function parsePostfix() {
        let node = parsePrimary();

        while (true) {
            if (matchPunc('[')) {
                if (node.identName && isKnownDictInCtx(node.identName, ctx)) {
                    const dictCode = toJsDictName(node.identName, ctx);
                    const keys = [parseLogicalOr().code];
                    while (matchPunc(',')) {
                        keys.push(parseLogicalOr().code);
                    }
                    if (!matchPunc(']')) throw new Error('辞書のキー指定に対応する "]" がありません');
                    node = {
                        code: '_rt.dictGet(' + dictCode + ', [' + keys.join(', ') + '])',
                        isTrueSpecial: false,
                        isBoolInt: false,
                        isDirectVarVal: false
                    };
                    continue;
                }

                const arrCode = node.identName ? toJsArrName(node.identName, ctx) : node.code;
                if (matchPunc(']')) {
                    node = {
                        code: '_rt.arrClone(' + arrCode + ')',
                        rawArrCode: arrCode,
                        isTrueSpecial: false,
                        isBoolInt: false,
                        isDirectVarVal: false
                    };
                    continue;
                }

                let firstExpr = null;
                if (!matchPunc(':')) {
                    firstExpr = parseLogicalOr();
                    if (matchPunc(':')) {
                        let secondCode = 'null';
                        if (!(peek() && peek().type === 'PUNC' && peek().value === ']')) {
                            secondCode = parseLogicalOr().code;
                        }
                        if (!matchPunc(']')) throw new Error('配列の範囲指定に対応する "]" がありません');
                        node = {
                            code: '_rt.arrSlice(' + arrCode + ', ' + firstExpr.code + ', ' + secondCode + ')',
                            isTrueSpecial: false,
                            isBoolInt: false,
                            isDirectVarVal: false
                        };
                        continue;
                    }
                } else {
                    let secondCode = 'null';
                    if (!(peek() && peek().type === 'PUNC' && peek().value === ']')) {
                        secondCode = parseLogicalOr().code;
                    }
                    if (!matchPunc(']')) throw new Error('配列の範囲指定に対応する "]" がありません');
                    node = {
                        code: '_rt.arrSlice(' + arrCode + ', null, ' + secondCode + ')',
                        isTrueSpecial: false,
                        isBoolInt: false,
                        isDirectVarVal: false
                    };
                    continue;
                }

                const indices = [firstExpr.code];
                while (matchPunc(',')) {
                    indices.push(parseLogicalOr().code);
                }
                if (!matchPunc(']')) throw new Error('配列の要素指定に対応する "]" がありません');
                if (indices.length === 1) {
                    node = {
                        code: '_rt.a1(' + arrCode + ', ' + indices[0] + ')',
                        isTrueSpecial: false,
                        isBoolInt: false,
                        isDirectVarVal: true
                    };
                } else {
                    node = {
                        code: '_rt.arrGet(' + arrCode + ', [' + indices.join(', ') + '])',
                        isTrueSpecial: false,
                        isBoolInt: false,
                        isDirectVarVal: false
                    };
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
        if (!t) return { code: '""', isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true };

        if (matchPunc('(')) {
            if (matchPunc(')')) return { code: '""', isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true };
            const inner = parseLogicalOr();
            if (!matchPunc(')')) throw new Error('対応する閉じ括弧 ")" がありません');
            return inner;
        }

        if (t.type === 'ARRAY_LITERAL_RAW') {
            consume();
            return { code: transpileArrayLiteralRaw(t.raw, ctx), isTrueSpecial: false, isBoolInt: false, isDirectVarVal: false };
        }

        if (t.type === 'JSON_LITERAL') {
            consume();
            return { code: '_rt.parseJsonOrEmpty(' + JSON.stringify(t.raw) + ')', isTrueSpecial: false, isBoolInt: false, isDirectVarVal: false };
        }

        if (t.type === 'STRING') {
            consume();
            const isDirect = !isCanonicalSafeIntLiteral(t.value);
            return {
                code: JSON.stringify(t.value),
                isTrueSpecial: t.isTrueLiteral === true,
                isBoolInt: false,
                isDirectVarVal: isDirect
            };
        }

        if (t.type === 'NUMBER') {
            consume();
            if (isCanonicalSafeIntLiteral(t.value)) {
                return { code: t.value, isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true };
            }
            return { code: JSON.stringify(t.value), isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true };
        }

        if (t.type === 'IDENT') {
            consume();
            const name = t.value;
            const key = normalizeCasicIdent(name);

            if (matchPunc('(')) {
                const argNodes = [];
                if (!matchPunc(')')) {
                    argNodes.push(parseLogicalOr());
                    while (matchPunc(',')) {
                        argNodes.push(parseLogicalOr());
                    }
                    if (!matchPunc(')')) throw new Error('関数呼び出しに対応する ")" がありません');
                }

                const normFn = normalizeFunctionName(key);
                if (ctx && ctx.usedBuiltins) {
                    ctx.usedBuiltins.add(normFn);
                }

                if (GAME_GFX_FUNCS.has(normFn) || (normFn === 'keys' && argNodes.length === 0)) {
                    ctx.needsGameRuntime = true;
                }

                if (normFn === 'prev' || normFn === 'changed') {
                    const firstArg = argNodes[0];
                    const vKey = (firstArg && firstArg.identName) ? normalizeCasicIdent(firstArg.identName) : '""';
                    const getterCode = (firstArg && firstArg.identName) ? ('() => ' + toJsVarName(vKey, ctx)) : ('() => ' + (firstArg ? firstArg.code : '""'));
                    return {
                        code: '_rt.' + normFn + '(' + JSON.stringify(vKey) + ', ' + getterCode + ')',
                        isTrueSpecial: false,
                        isBoolInt: (normFn === 'changed'),
                        isDirectVarVal: true
                    };
                }

                if (ctx.userFunctions.has(key) && !BUILTIN_FUNCTION_NAMES.has(normFn)) {
                    const jsArgs = argNodes.map(function(a) {
                        if (a.rawArrCode) return a.rawArrCode;
                        return resolveIdentifierNodeAsCollectionOrVar(a, ctx);
                    });
                    const callExpr = toJsFuncName(key) + '(' + jsArgs.join(', ') + ')';
                    return {
                        code: ctx.isAsyncMode ? ('(await ' + callExpr + ')') : callExpr,
                        isTrueSpecial: false,
                        isBoolInt: false,
                        isDirectVarVal: false
                    };
                }

                const jsArgs = argNodes.map(function(a) {
                    if (a.rawArrCode) {
                        return a.rawArrCode;
                    }
                    if (a.identName) {
                        if (normFn === 'has' || normFn === 'keys' || normFn === 'json') {
                            return toJsDictName(a.identName, ctx);
                        }
                        return resolveIdentifierNodeAsCollectionOrVar(a, ctx);
                    }
                    return a.code;
                });

                const isBoolFn = (normFn === 'not' || normFn === 'has' || normFn === 'key' || normFn === 'key_down' || normFn === 'key_up');
                const isDirectFn = isBoolFn || ['abs', 'sqrt', 'round', 'floor', 'ceil', 'trunc', 'fix', 'min', 'max', 'sum', 'gcd', 'lcm', 'base', 'clamp', 'dist', 'sin', 'cos', 'tan', 'dx', 'dy', 'atan2', 'angle', 'band', 'bor', 'bxor', 'bnot', 'len', 'find', 'bs', 'ord', 'big', 'num'].indexOf(normFn) !== -1;

                if (DIRECT_BUILTIN_FUNCS.has(normFn)) {
                    return {
                        code: '_rt.f_' + normFn + '(' + jsArgs.join(', ') + ')',
                        isTrueSpecial: false,
                        isBoolInt: isBoolFn,
                        isDirectVarVal: isDirectFn
                    };
                }

                return {
                    code: '_rt.fn(' + JSON.stringify(normFn) + ', [' + jsArgs.join(', ') + '])',
                    isTrueSpecial: false,
                    isBoolInt: isBoolFn,
                    isDirectVarVal: isDirectFn
                };
            }

            if (key === 'true') return { code: '1', isTrueSpecial: true, identName: 'true', isBoolInt: true, isDirectVarVal: true };
            if (key === 'false') return { code: '0', isTrueSpecial: false, identName: 'false', isBoolInt: true, isDirectVarVal: true };

            if (ctx.needsGameRuntime && GAME_SYS_VARS.has(key) && !(ctx.inFunction && ctx.paramSet && ctx.paramSet.has(key))) {
                const backingVar = toJsVarName(key, ctx);
                return {
                    code: '_rt.getSysVar(' + JSON.stringify(key) + ', ' + backingVar + ')',
                    isTrueSpecial: false,
                    identName: key,
                    isBoolInt: false,
                    isDirectVarVal: true
                };
            }

            return {
                code: toJsVarName(key, ctx),
                isTrueSpecial: false,
                identName: key,
                isBoolInt: false,
                isDirectVarVal: true
            };
        }

        throw new Error('式の構文が正しくありません: ' + t.value);
    }

    const res = parseLogicalOr();
    if (pos < tokens.length) {
        throw new Error('式の途中に解釈できない部分があります: ' + tokens[pos].value);
    }
    return res;
}

function transpileExpressionToJsNode(exprStr, ctx) {
    const s = cleanText(exprStr);
    if (s === '') return { code: '""', isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true };
    const tokens = tokenizeExpressionForTranspile(s);
    if (tokens.length === 0) return { code: '""', isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true };
    return transpileTokensToJsNode(tokens, ctx);
}

function transpileExpressionToJs(exprStr, ctx) {
    return transpileExpressionToJsNode(exprStr, ctx).code;
}

function transpileConditionToJs(exprStr, ctx, invert) {
    const node = transpileExpressionToJsNode(exprStr, ctx);
    if (node.isBoolInt) {
        return invert ? ('!' + node.code) : node.code;
    }
    return (invert ? '!_rt.truthy(' : '_rt.truthy(') + node.code + ')';
}

// ==========================================
// 4. 単一命令のトランスコンパイル
// ==========================================

function tryTranspileDictBraceAssignment(trimmed, ctx) {
    let i = 0;
    if (!isVarStartChar(trimmed[0])) return null;
    i++;
    while (i < trimmed.length && isIdentPartChar(trimmed[i])) i++;
    const dictName = trimmed.slice(0, i);

    while (i < trimmed.length && isSpaceChar(trimmed[i])) i++;
    if (trimmed[i] !== '{' || trimmed[i + 1] !== '}') return null;

    const afterBrace = cleanText(trimmed.slice(i + 2));
    const op = matchAssignmentOp(afterBrace);
    if (!op) return null;

    const rhsRaw = cleanText(afterBrace.slice(op.length));
    const jsDict = toJsDictName(dictName, ctx);

    if (op === '=') {
        if (rhsRaw === '') return jsDict + ' = {};';
        return jsDict + ' = _rt.toDict(' + transpileExpressionToJs(rhsRaw, ctx) + ');';
    }
    if (op === '+=') {
        if (rhsRaw === '') return '';
        if (rhsRaw.endsWith('{}') && isValidVarIdentifier(rhsRaw.slice(0, -2))) {
            return '_rt.dictMerge(' + jsDict + ', ' + toJsDictName(rhsRaw.slice(0, -2), ctx) + ');';
        }
        return '_rt.dictMerge(' + jsDict + ', _rt.toDict(' + transpileExpressionToJs(rhsRaw, ctx) + '));';
    }
    throw new Error('辞書に対する "' + op + '" 代入は定義されていません');
}

function tryTranspileBracketAssignment(trimmed, ctx) {
    let i = 0;
    if (!isVarStartChar(trimmed[0])) return null;
    i++;
    while (i < trimmed.length && isIdentPartChar(trimmed[i])) i++;
    const targetName = trimmed.slice(0, i);

    while (i < trimmed.length && isSpaceChar(trimmed[i])) i++;
    if (trimmed[i] !== '[') return null;

    let depth = 0, quoteChar = null, closeBracketIdx = -1;
    for (let j = i; j < trimmed.length; j++) {
        const ch = trimmed[j];
        if ((ch === '"' || ch === "'") && trimmed[j - 1] !== CHAR_BSLASH) {
            if (quoteChar === null) quoteChar = ch;
            else if (quoteChar === ch) quoteChar = null;
            continue;
        }
        if (quoteChar === null) {
            if (ch === '[') depth++;
            else if (ch === ']') {
                depth--;
                if (depth === 0) { closeBracketIdx = j; break; }
            }
        }
    }
    if (closeBracketIdx === -1) return null;

    const insideBracket = cleanText(trimmed.slice(i + 1, closeBracketIdx));
    const afterBracket = cleanText(trimmed.slice(closeBracketIdx + 1));
    const op = matchAssignmentOp(afterBracket);
    if (!op) return null;

    const rhsRaw = cleanText(afterBracket.slice(op.length));

    if (isKnownDictInCtx(targetName, ctx)) {
        const jsDict = toJsDictName(targetName, ctx);
        const keyCode = transpileExpressionToJs(insideBracket, ctx);
        const defaultRhs = (op === '+=' || op === '-=') ? '1' : (op === '=' || op === '&=' ? '""' : '0');
        const rhsCode = rhsRaw === '' ? defaultRhs : transpileExpressionToJs(rhsRaw, ctx);
        return '_rt.dictSetOp(' + jsDict + ', ' + keyCode + ', ' + JSON.stringify(op) + ', ' + rhsCode + ');';
    }

    const jsArr = toJsArrName(targetName, ctx);
    if (insideBracket === '') {
        if (op === '=') {
            if (rhsRaw === '') return jsArr + ' = [];';
            const rhsNode = transpileExpressionToJsNode(rhsRaw, ctx);
            if (rhsNode.rawArrCode) return jsArr + ' = _rt.arrClone(' + rhsNode.rawArrCode + ');';
            return jsArr + ' = _rt.toArray(' + rhsNode.code + ');';
        }
        if (op === '+=') {
            const rhsCode = rhsRaw === '' ? '""' : transpileExpressionToJs(rhsRaw, ctx);
            return '_rt.arrPush(' + jsArr + ', ' + rhsCode + ');';
        }
        throw new Error('配列全体に対する "' + op + '" 代入は定義されていません');
    }

    const indexExprs = splitTopLevelComma(insideBracket).map(function(e) {
        return transpileExpressionToJs(e, ctx);
    });
    const defaultRhs = (op === '+=' || op === '-=') ? '1' : (op === '=' || op === '&=' ? '""' : '0');
    const rhsCode = rhsRaw === '' ? defaultRhs : transpileExpressionToJs(rhsRaw, ctx);
    return '_rt.arrSetOp(' + jsArr + ', [' + indexExprs.join(', ') + '], ' + JSON.stringify(op) + ', ' + rhsCode + ');';
}

function tryTranspileVariableAssignment(trimmed, ctx) {
    let i = 0;
    if (!isVarStartChar(trimmed[0])) return null;
    i++;
    while (i < trimmed.length && isIdentPartChar(trimmed[i])) i++;
    const varName = trimmed.slice(0, i);
    if (!isValidVarIdentifier(varName)) return null;

    while (i < trimmed.length && isSpaceChar(trimmed[i])) i++;
    const rest = trimmed.slice(i);
    const op = matchAssignmentOp(rest);
    if (!op) return null;

    const rhsRaw = cleanText(rest.slice(op.length));
    const key = normalizeCasicIdent(varName);
    if (key === 'true' || key === 'false') return '/* Attempted assignment to ' + key + ' ignored */';

    const jsVar = toJsVarName(key, ctx);
    const isSysVar = ctx.needsGameRuntime && GAME_SYS_VARS.has(key) && !(ctx.inFunction && ctx.paramSet && ctx.paramSet.has(key));
    const curExpr = isSysVar ? ('_rt.getSysVar(' + JSON.stringify(key) + ', ' + jsVar + ')') : jsVar;

    let assignStmt = '';
    if (op === '=') {
        if (rhsRaw === '') {
            assignStmt = jsVar + ' = "";';
        } else {
            const rhsNode = transpileExpressionToJsNode(rhsRaw, ctx);
            if (rhsNode.isDirectVarVal) {
                assignStmt = jsVar + ' = ' + rhsNode.code + ';';
            } else {
                assignStmt = jsVar + ' = _rt.toVarStr(' + rhsNode.code + ');';
            }
        }
    } else if (op === '&=') {
        const rhsCode = rhsRaw === '' ? '""' : transpileExpressionToJs(rhsRaw, ctx);
        assignStmt = jsVar + ' = _rt.disp(' + curExpr + ') + _rt.disp(' + rhsCode + ');';
    } else {
        const defaultRhs = (op === '+=' || op === '-=') ? '1' : '0';
        const rhsCode = rhsRaw === '' ? defaultRhs : transpileExpressionToJs(rhsRaw, ctx);
        const baseOp = op.slice(0, -1);
        assignStmt = jsVar + ' = _rt.numOp(' + curExpr + ', ' + rhsCode + ', ' + JSON.stringify(baseOp) + ');';
    }

    if (isSysVar) {
        return 'if (!_rt.isGameMode()) { ' + assignStmt + ' }';
    }
    return assignStmt;
}

function transpileOptRangeSpec(specStr, ctx) {
    if (specStr === null || specStr === undefined || cleanText(specStr) === '') {
        return 'null';
    }
    const s = cleanText(specStr);
    if (s.indexOf(':') !== -1) {
        const parts = s.split(':');
        const c1 = cleanText(parts[0]) !== '' ? transpileExpressionToJs(parts[0], ctx) : 'null';
        const c2 = cleanText(parts[1]) !== '' ? transpileExpressionToJs(parts[1], ctx) : 'null';
        return '{ isRange: true, n1: ' + c1 + ', n2: ' + c2 + ' }';
    }
    const commaParts = splitTopLevelComma(s);
    if (commaParts.length >= 2) {
        const c1 = cleanText(commaParts[0]) !== '' ? transpileExpressionToJs(commaParts[0], ctx) : 'null';
        const c2 = cleanText(commaParts[1]) !== '' ? transpileExpressionToJs(commaParts[1], ctx) : 'null';
        return '{ isRange: true, n1: ' + c1 + ', n2: ' + c2 + ' }';
    }
    const cn = transpileExpressionToJs(s, ctx);
    return '{ isRange: false, n: ' + cn + ', n1: ' + cn + ', n2: ' + cn + ' }';
}

function resolveBreakOrContinueLabel(lineIdx, count, mode, ctx) {
    const enclosing = (ctx.cfStructure && ctx.cfStructure.enclosingByLine[lineIdx]) ? ctx.cfStructure.enclosingByLine[lineIdx] : [];
    const inlineStack = ctx.inlineLoopStack || [];
    const combined = enclosing.concat(inlineStack);

    const targets = combined.filter(function(b) {
        if (mode === 'continue') return b.type === 'for' || b.type === 'while';
        return b.type === 'if' || b.type === 'else_cond' || b.type === 'for' || b.type === 'while';
    });

    if (targets.length === 0) return null;
    const targetIdx = Math.max(0, targets.length - count);
    const blk = targets[targetIdx];
    if (!blk.jsLabel) {
        blk.jsLabel = '_blk_' + (ctx.labelCounter++);
    }
    return blk.jsLabel;
}

function transpileGraphicsOrAudioCommand(cmdLower, restRaw, indent, ctx) {
    ctx.needsGameRuntime = true;
    const parsed = parseCommandOptionAndTarget(restRaw);
    const rawArgs = splitCommandTargetArgs(parsed.targetStr);

    if (cmdLower === 'g_size') {
        const wCode = rawArgs.length >= 1 && cleanText(rawArgs[0]) !== '' ? transpileExpressionToJs(rawArgs[0], ctx) : '480';
        const hCode = rawArgs.length >= 2 && cleanText(rawArgs[1]) !== '' ? transpileExpressionToJs(rawArgs[1], ctx) : '360';
        return indent + '_rt.g_size(' + wCode + ', ' + hCode + ');';
    }
    if (cmdLower === 'g_smooth') {
        const bCode = rawArgs.length >= 1 && cleanText(rawArgs[0]) !== '' ? transpileExpressionToJs(rawArgs[0], ctx) : '1';
        return indent + '_rt.g_smooth(' + bCode + ');';
    }
    if (cmdLower === 'g_clear') {
        const cCode = rawArgs.length >= 1 && cleanText(rawArgs[0]) !== '' ? transpileExpressionToJs(rawArgs[0], ctx) : '"#ffffff"';
        return indent + '_rt.g_clear(' + cCode + ');';
    }
    if (cmdLower === 'g_line') {
        const optParts = (parsed.optStr !== null && cleanText(parsed.optStr) !== '')
            ? splitTopLevelComma(parsed.optStr).map(function(o) { return cleanText(o) !== '' ? transpileExpressionToJs(o, ctx) : 'null'; })
            : [];
        const targetCodes = rawArgs.map(function(a) { return transpileArgAllowingCollection(a, ctx); });
        return indent + '_rt.g_line([' + optParts.join(', ') + '], [' + targetCodes.join(', ') + ']);';
    }

    const optCode = (parsed.optStr !== null && cleanText(parsed.optStr) !== '')
        ? transpileArgAllowingCollection(parsed.optStr, ctx)
        : 'null';
    const targetCodes = rawArgs.map(function(a) { return transpileArgAllowingCollection(a, ctx); });

    return indent + '_rt.' + cmdLower + '(' + optCode + ', [' + targetCodes.join(', ') + ']);';
}

function transpileStatementToJs(stmtRaw, lineIdx, indent, ctx) {
    const trimmed = cleanText(stmtRaw);
    if (trimmed === '') return '';

    const dictAssign = tryTranspileDictBraceAssignment(trimmed, ctx);
    if (dictAssign !== null) return indent + dictAssign;

    const bracketAssign = tryTranspileBracketAssignment(trimmed, ctx);
    if (bracketAssign !== null) return indent + bracketAssign;

    const varAssign = tryTranspileVariableAssignment(trimmed, ctx);
    if (varAssign !== null) return indent + varAssign;

    // ユーザー定義関数の単独呼び出し（日本語名・ギリシャ文字名・_始まり名にも対応）
    let identEnd = 0;
    if (isVarStartChar(trimmed[0])) {
        identEnd = 1;
        while (identEnd < trimmed.length && isIdentPartChar(trimmed[identEnd])) identEnd++;
    }
    const firstWordKey = identEnd > 0 ? normalizeCasicIdent(trimmed.slice(0, identEnd)) : '';
    const restAfterIdent = identEnd > 0 ? cleanText(trimmed.slice(identEnd)) : '';
    if (firstWordKey !== '' && restAfterIdent.startsWith('(') && !COMMAND_KEYWORDS.has(firstWordKey) && ctx.userFunctions.has(firstWordKey)) {
        return indent + transpileExpressionToJs(trimmed, ctx) + ';';
    }

    const cmdLen = readCommandWordLength(trimmed);
    if (cmdLen === 0) {
        return indent + '/* 解釈できない命令: ' + trimmed + ' */';
    }

    const rawCmdLower = normalizeCasicIdent(trimmed.slice(0, cmdLen));
    const cmdLower = normalizeCommandName(rawCmdLower);
    const rest = trimmed.slice(cmdLen);
    const restTrimmed = cleanText(rest);

    if (GRAPHICS_AUDIO_CMDS.has(cmdLower)) {
        return transpileGraphicsOrAudioCommand(cmdLower, rest, indent, ctx);
    }

    if (cmdLower === 'game' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '(')) {
        ctx.needsGameRuntime = true;
        const bCode = restTrimmed === '' ? '1' : transpileExpressionToJs(restTrimmed, ctx);
        return indent + '_rt.game(' + bCode + ');';
    }

    if (cmdLower === 'frame' && (rest === '' || isSpaceChar(rest[0]))) {
        ctx.needsGameRuntime = true;
        return indent + (ctx.isAsyncMode ? 'await _rt.frame();' : '_rt.frame();');
    }

    if (cmdLower === 'wait' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '(')) {
        ctx.needsGameRuntime = true;
        const msCode = restTrimmed === '' ? '1000' : transpileExpressionToJs(restTrimmed, ctx);
        return indent + (ctx.isAsyncMode ? ('await _rt.wait(' + msCode + ');') : ('_rt.wait(' + msCode + ');'));
    }

    if (cmdLower === 'stop' && restTrimmed === '') {
        ctx.needsGameRuntime = true;
        return indent + (ctx.isAsyncMode ? 'await _rt.stop();' : '_rt.stop();');
    }

    if (cmdLower === 'fetch') {
        ctx.needsGameRuntime = true;
        const parsed = parseCommandOptionAndTarget(rest);
        const args = splitCommandTargetArgs(parsed.targetStr);
        if (args.length < 2) return '';
        const jsVar = toJsVarName(args[0], ctx);
        const urlCode = transpileExpressionToJs(args[1], ctx);
        const syncCode = (parsed.optStr !== null && cleanText(parsed.optStr) !== '')
            ? transpileExpressionToJs(parsed.optStr, ctx)
            : '1';
        const assignCb = '(_val) => { ' + jsVar + ' = _val; }';
        return indent + (ctx.isAsyncMode
            ? ('await _rt.fetchCmd(' + syncCode + ', ' + urlCode + ', ' + assignCb + ');')
            : ('_rt.fetchCmd(' + syncCode + ', ' + urlCode + ', ' + assignCb + ');'));
    }

    if (cmdLower === 'if') {
        const paren = extractParenHead(restTrimmed);
        if (!paren || paren.after === '') return '';
        const condJs = transpileConditionToJs(paren.inside, ctx, false);
        const bodyCode = transpileInlineStatementsToJs(paren.after, lineIdx, indent + '    ', ctx);
        return indent + 'if (' + condJs + ') {\n' + bodyCode + '\n' + indent + '}';
    }

    if (cmdLower === 'else' && restTrimmed.startsWith('(')) {
        const paren = extractParenHead(restTrimmed);
        if (!paren || paren.after === '') return '';
        const condJs = transpileConditionToJs(paren.inside, ctx, true);
        const bodyCode = transpileInlineStatementsToJs(paren.after, lineIdx, indent + '    ', ctx);
        return indent + 'if (' + condJs + ') {\n' + bodyCode + '\n' + indent + '}';
    }

    if (cmdLower === 'for') {
        const paren = extractParenHead(restTrimmed);
        if (!paren || paren.after === '') return '';
        const parts = splitTopLevelComma(paren.inside);
        let varAssignLine = '';
        let countExpr = '';
        const loopId = ctx.loopCounter++;
        if (parts.length === 1) {
            countExpr = transpileExpressionToJs(parts[0], ctx);
        } else {
            const jsLoopVar = toJsVarName(parts[0], ctx);
            countExpr = transpileExpressionToJs(parts[1], ctx);
            varAssignLine = indent + '    ' + jsLoopVar + ' = _iter_' + loopId + ';\n';
        }
        const inlineBlk = { type: 'for', jsLabel: null };
        ctx.inlineLoopStack.push(inlineBlk);
        const bodyCode = transpileInlineStatementsToJs(paren.after, lineIdx, indent + '    ', ctx);
        ctx.inlineLoopStack.pop();
        const labelPrefix = inlineBlk.jsLabel ? (inlineBlk.jsLabel + ': ') : '';
        return indent + labelPrefix + 'for (let _iter_' + loopId + ' = 1, _max_' + loopId + ' = _rt.forCount(' + countExpr + '); _iter_' + loopId + ' <= _max_' + loopId + '; _iter_' + loopId + '++) {\n' +
               varAssignLine + bodyCode + '\n' + indent + '}';
    }

    if (cmdLower === 'while') {
        const paren = extractParenHead(restTrimmed);
        if (!paren || paren.after === '') return '';
        const condJs = transpileConditionToJs(paren.inside, ctx, false);
        const inlineBlk = { type: 'while', jsLabel: null };
        ctx.inlineLoopStack.push(inlineBlk);
        const bodyCode = transpileInlineStatementsToJs(paren.after, lineIdx, indent + '    ', ctx);
        ctx.inlineLoopStack.pop();
        const labelPrefix = inlineBlk.jsLabel ? (inlineBlk.jsLabel + ': ') : '';
        return indent + labelPrefix + 'while (' + condJs + ') {\n' + bodyCode + '\n' + indent + '}';
    }

    if (cmdLower === 'after') {
        const paren = extractParenHead(restTrimmed);
        if (!paren || paren.after === '') return '';
        const parts = splitTopLevelComma(paren.inside);
        const ticksCode = transpileExpressionToJs(parts[0] || '1', ctx);
        const nameCode = parts.length >= 2 && cleanText(parts[1]) !== '' ? transpileExpressionToJs(parts[1], ctx) : '""';
        const bodyCode = transpileInlineStatementsToJs(paren.after, lineIdx, indent + '    ', ctx);
        const asyncKw = ctx.isAsyncMode ? 'async ' : '';
        return indent + '_rt.after(' + ticksCode + ', ' + nameCode + ', ' + asyncKw + '() => {\n' + bodyCode + '\n' + indent + '});';
    }

    if (cmdLower === 'cancel') {
        const nameCode = restTrimmed === '' ? 'null' : transpileExpressionToJs(restTrimmed, ctx);
        return indent + '_rt.cancel(' + nameCode + ');';
    }

    if (cmdLower === 'break' || cmdLower === 'continue') {
        let count = 1;
        if (restTrimmed !== '') {
            const paren = extractParenHead(restTrimmed);
            const exprStr = paren ? paren.inside : restTrimmed;
            if (exprStr !== '' && isIntString(exprStr)) {
                count = Math.max(1, parseInt(exprStr, 10));
            }
        }
        const label = resolveBreakOrContinueLabel(lineIdx, count, cmdLower, ctx);
        if (label) {
            return indent + cmdLower + ' ' + label + ';';
        }
        return indent + cmdLower + ';';
    }

    if (cmdLower === 'return') {
        const retCode = restTrimmed === '' ? '""' : transpileExpressionToJs(restTrimmed, ctx);
        return indent + 'return ' + retCode + ';';
    }

    if (cmdLower === 'exit') {
        return indent + '_rt.exit();';
    }

    if (cmdLower === 'out' || cmdLower === 'put') {
        const isNewline = (cmdLower === 'out');
        if (restTrimmed === '') {
            return isNewline ? (indent + '_rt.out("", " ", true);') : '';
        }
        let sepCode = '" "';
        let targetExpr = restTrimmed;

        if (restTrimmed.startsWith('(')) {
            const paren = extractParenHead(restTrimmed);
            if (paren) {
                const inside = paren.inside;
                const after = paren.after;
                if (after !== '') {
                    const startsWithOperator = (
                        after.startsWith('+') || after.startsWith('-') || after.startsWith('*') ||
                        after.startsWith(CHAR_MUL_U) || after.startsWith(CHAR_DIV_U) ||
                        after.startsWith('/.') || after.startsWith('%') || after.startsWith('&') ||
                        after.startsWith(CHAR_CARET) || after.startsWith('<') || after.startsWith('>') ||
                        after.startsWith('=') || after.startsWith('!') || after.startsWith('|') ||
                        after.startsWith('{')
                    );
                    const lowerAfter = after.toLowerCase();
                    const startsWithWordOp = (
                        (lowerAfter.startsWith('and') && isSpaceChar(lowerAfter[3])) ||
                        (lowerAfter.startsWith('xor') && isSpaceChar(lowerAfter[3])) ||
                        (lowerAfter.startsWith('or') && isSpaceChar(lowerAfter[2]))
                    );
                    const isSlashDiv = after.startsWith('/') && !after.startsWith('/.') && inside !== '' && !after.startsWith('/[');
                    if (!startsWithOperator && !startsWithWordOp && !isSlashDiv) {
                        if (inside === '') sepCode = '" "';
                        else if (inside.length === 1 && isReservedSymbolChar(inside[0])) sepCode = JSON.stringify(inside);
                        else sepCode = '_rt.disp(' + transpileExpressionToJs(inside, ctx) + ')';
                        targetExpr = after;
                    }
                } else if (inside === '') {
                    return isNewline ? (indent + '_rt.out("", " ", true);') : '';
                }
            }
        }

        const valCode = transpileArgAllowingCollection(targetExpr, ctx);
        return indent + '_rt.out(' + valCode + ', ' + sepCode + ', ' + (isNewline ? 'true' : 'false') + ');';
    }

    if (cmdLower === 'in') {
        const parsed = parseCommandOptionAndTarget(rest);
        let sepCode = 'null';
        if (parsed.optStr !== null && cleanText(parsed.optStr) !== '') {
            const s = cleanText(parsed.optStr);
            sepCode = (s.length === 1 && isReservedSymbolChar(s[0]))
                ? JSON.stringify(s)
                : ('_rt.disp(' + transpileExpressionToJs(s, ctx) + ')');
        }
        const rawTargets = splitInTargetList(parsed.targetStr);
        const varLines = [];
        const arrSpecs = [];

        for (let i = 0; i < rawTargets.length; i++) {
            const spec = parseArrayTargetSpec(rawTargets[i]);
            if (spec.hasExplicitBrackets) {
                const jsArr = toJsArrName(spec.name, ctx);
                const maxCode = (spec.bracketInside !== null && spec.bracketInside !== '')
                    ? ('_rt.toInt(' + transpileExpressionToJs(spec.bracketInside, ctx) + ')')
                    : 'Infinity';
                arrSpecs.push('[' + jsArr + ', ' + maxCode + ']');
            } else {
                const jsVar = toJsVarName(rawTargets[i], ctx);
                varLines.push(indent + jsVar + ' = _rt.inVar(' + sepCode + ');');
            }
        }
        if (arrSpecs.length > 0) {
            return indent + '_rt.inArrays(' + sepCode + ', [' + arrSpecs.join(', ') + ']);';
        }
        return varLines.join('\n');
    }

    if (cmdLower === 'charin') {
        const parsed = parseCommandOptionAndTarget(rest);
        const jsVar = toJsVarName(parsed.targetStr, ctx);
        const nCode = (parsed.optStr !== null && cleanText(parsed.optStr) !== '')
            ? transpileExpressionToJs(parsed.optStr, ctx)
            : '1';
        return indent + jsVar + ' = _rt.charin(' + nCode + ');';
    }

    if (cmdLower === 'allin') {
        const jsVar = toJsVarName(restTrimmed, ctx);
        return indent + jsVar + ' = _rt.allin();';
    }

    if (cmdLower === 'resetin') {
        return indent + '_rt.resetin();';
    }

    if (cmdLower === 'filein') {
        return indent + '_rt.filein(' + transpileExpressionToJs(restTrimmed, ctx) + ');';
    }

    if (cmdLower === 'sort' || cmdLower === 'dsort' || cmdLower === 'rev') {
        const parsed = parseCommandOptionAndTarget(rest);
        const targetArgs = splitCommandTargetArgs(parsed.targetStr);
        if (targetArgs.length === 0) return '';
        const firstTarget = cleanText(targetArgs[0]);
        const isArr = firstTarget.endsWith('[]') || targetArgs.length >= 2 ||
            (isKnownArrInCtx(firstTarget, ctx) && !ctx.globalVars.has(normalizeCasicIdent(firstTarget)));

        if (cmdLower === 'rev') {
            if (isArr) return indent + toJsArrName(firstTarget, ctx) + '.reverse();';
            const jsVar = toJsVarName(firstTarget, ctx);
            return indent + jsVar + ' = _rt.fn("rev", [' + jsVar + ']);';
        }

        const nCode = (parsed.optStr !== null && cleanText(parsed.optStr) !== '')
            ? transpileExpressionToJs(parsed.optStr, ctx)
            : 'null';

        if (isArr) {
            const arrCodes = targetArgs.map(function(t) { return toJsArrName(t, ctx); });
            return indent + '_rt.cmdSortArrays(' + JSON.stringify(cmdLower) + ', ' + nCode + ', [' + arrCodes.join(', ') + ']);';
        } else {
            const jsVar = toJsVarName(firstTarget, ctx);
            return indent + jsVar + ' = _rt.cmdSortStr(' + jsVar + ', ' + nCode + ');';
        }
    }

    if (cmdLower === 'push') {
        const parsed = parseCommandOptionAndTarget(rest);
        const args = splitCommandTargetArgs(parsed.targetStr);
        if (args.length === 0) return '';
        const firstRaw = cleanText(args[0]);

        if (firstRaw.endsWith('{}')) {
            const jsDict = toJsDictName(firstRaw, ctx);
            if (args.length === 3) {
                const kCode = transpileExpressionToJs(args[1], ctx);
                const vCode = transpileExpressionToJs(args[2], ctx);
                return indent + '_rt.dictSetOp(' + jsDict + ', ' + kCode + ', "=", ' + vCode + ');';
            }
            if (args.length === 2) {
                const secRaw = cleanText(args[1]);
                const secCode = secRaw.endsWith('{}')
                    ? toJsDictName(secRaw, ctx)
                    : ('_rt.toDict(' + transpileExpressionToJs(secRaw, ctx) + ')');
                return indent + '_rt.dictMerge(' + jsDict + ', ' + secCode + ');';
            }
        }

        const targetSpec = parseArrayTargetSpec(firstRaw);
        const jsArr = toJsArrName(targetSpec.name, ctx);

        if (args.length >= 2 && targetSpec.hasExplicitBrackets && targetSpec.bracketInside === '') {
            const secRaw = cleanText(args[1]);
            if (secRaw.endsWith('[]') || (secRaw.startsWith('[') && secRaw.endsWith(']'))) {
                const secCode = secRaw.endsWith('[]')
                    ? toJsArrName(secRaw, ctx)
                    : ('_rt.toArray(' + transpileExpressionToJs(secRaw, ctx) + ')');
                return indent + '_rt.arrConcat(' + jsArr + ', ' + secCode + ');';
            }
        }

        const valCode = args.length >= 2 ? transpileExpressionToJs(args[1], ctx) : '""';
        let posCode = 'null';
        if (parsed.optStr !== null && cleanText(parsed.optStr) !== '') {
            posCode = transpileExpressionToJs(parsed.optStr, ctx);
        } else if (targetSpec.bracketInside !== null && targetSpec.bracketInside !== '') {
            posCode = transpileExpressionToJs(targetSpec.bracketInside, ctx);
        }
        return indent + '_rt.cmdPush(' + jsArr + ', ' + posCode + ', ' + valCode + ');';
    }

    if (cmdLower === 'replace') {
        const parsed = parseCommandOptionAndTarget(rest);
        const args = splitCommandTargetArgs(parsed.targetStr);
        if (args.length < 2) return '';
        const targetSpec = parseArrayTargetSpec(args[0]);
        const rawRangeStr = (parsed.optStr !== null && cleanText(parsed.optStr) !== '') ? parsed.optStr : targetSpec.bracketInside;
        const rangeCode = transpileOptRangeSpec(rawRangeStr, ctx);

        if (args.length === 2) {
            const jsArr = toJsArrName(targetSpec.name, ctx);
            return indent + '_rt.cmdReplaceArrAt(' + jsArr + ', ' + rangeCode + ', ' + transpileExpressionToJs(args[1], ctx) + ');';
        }

        const hasOptRange = (rawRangeStr !== null && rawRangeStr !== undefined && cleanText(rawRangeStr) !== '');
        const isArrMode = targetSpec.hasExplicitBrackets || hasOptRange ||
            (isKnownArrInCtx(targetSpec.name, ctx) && !ctx.globalVars.has(normalizeCasicIdent(targetSpec.name)));

        const s1Code = transpileExpressionToJs(args[1], ctx);
        const s2Code = transpileExpressionToJs(args[2], ctx);

        if (!isArrMode) {
            const jsVar = toJsVarName(targetSpec.name, ctx);
            return indent + jsVar + ' = _rt.disp(' + jsVar + ').split(_rt.disp(' + s1Code + ')).join(_rt.disp(' + s2Code + '));';
        }

        const jsArr = toJsArrName(targetSpec.name, ctx);
        return indent + '_rt.cmdReplaceArrRange(' + jsArr + ', ' + rangeCode + ', ' + s1Code + ', ' + s2Code + ');';
    }

    if (cmdLower === 'del') {
        const parsed = parseCommandOptionAndTarget(rest);
        const args = splitCommandTargetArgs(parsed.targetStr);
        if (args.length === 0) return '';
        const firstRaw = cleanText(args[0]);

        if (firstRaw.endsWith('{}')) {
            const jsDict = toJsDictName(firstRaw, ctx);
            const kCode = args.length >= 2 ? transpileExpressionToJs(args[1], ctx) : '""';
            return indent + 'delete ' + jsDict + '[_rt.disp(' + kCode + ')];';
        }

        const targetSpec = parseArrayTargetSpec(firstRaw);
        const jsArr = toJsArrName(targetSpec.name, ctx);
        const rawRangeStr = (parsed.optStr !== null && cleanText(parsed.optStr) !== '') ? parsed.optStr : targetSpec.bracketInside;
        const rangeCode = transpileOptRangeSpec(rawRangeStr, ctx);

        if (args.length === 1) {
            return indent + '_rt.cmdDelArrRange(' + jsArr + ', ' + rangeCode + ');';
        }
        const valCode = transpileExpressionToJs(args[1], ctx);
        return indent + '_rt.cmdDelArrVal(' + jsArr + ', ' + rangeCode + ', ' + valCode + ');';
    }

    if (cmdLower === 'clear' || cmdLower === 'uniq') {
        if (cmdLower === 'clear' && restTrimmed.endsWith('{}')) {
            return indent + toJsDictName(restTrimmed, ctx) + ' = {};';
        }
        const targetSpec = parseArrayTargetSpec(restTrimmed);
        const jsArr = toJsArrName(targetSpec.name, ctx);
        if (cmdLower === 'clear') return indent + jsArr + '.length = 0;';
        return indent + '_rt.cmdUniq(' + jsArr + ');';
    }

    if (cmdLower === 'rename') {
        const args = splitCommandTargetArgs(rest);
        if (args.length < 3) return '';
        const jsDict = toJsDictName(args[0], ctx);
        return indent + jsDict + ' = _rt.cmdRename(' + jsDict + ', ' + transpileExpressionToJs(args[1], ctx) + ', ' + transpileExpressionToJs(args[2], ctx) + ');';
    }

    if (cmdLower === 'watch') {
        const parsed = parseCommandOptionAndTarget(rest);
        const enableCode = (parsed.optStr !== null && cleanText(parsed.optStr) !== '')
            ? transpileConditionToJs(parsed.optStr, ctx, false)
            : 'true';
        const targets = splitCommandTargetArgs(parsed.targetStr);
        const lines = [];
        for (let i = 0; i < targets.length; i++) {
            const vKey = normalizeCasicIdent(targets[i]);
            const jsVar = toJsVarName(vKey, ctx);
            lines.push(indent + '_rt.watch(' + enableCode + ', ' + JSON.stringify(vKey) + ', () => ' + jsVar + ');');
        }
        return lines.join('\n');
    }

    if (cmdLower === 'tick') {
        return indent + (ctx.isAsyncMode ? 'await _rt.tick();' : '_rt.tick();');
    }

    if (cmdLower === 'seed') {
        const seedCode = restTrimmed === '' ? 'null' : transpileExpressionToJs(restTrimmed, ctx);
        return indent + '_rt.seed(' + seedCode + ');';
    }

    if (cmdLower === 'save') {
        const args = splitCommandTargetArgs(rest);
        if (args.length === 0) return '';
        const kCode = transpileExpressionToJs(args[0], ctx);
        const vCode = args.length >= 2 ? transpileExpressionToJs(args[1], ctx) : '""';
        return indent + '_rt.save(' + kCode + ', ' + vCode + ');';
    }

    if (cmdLower === 'js') {
        if (restTrimmed === '') return '';
        return indent + 'new Function(_rt.disp(' + transpileExpressionToJs(restTrimmed, ctx) + '))();';
    }

    if (restTrimmed.startsWith('(') && ctx.userFunctions.has(rawCmdLower)) {
        return indent + transpileExpressionToJs(trimmed, ctx) + ';';
    }

    return indent + '/* 未対応の命令: ' + trimmed + ' */';
}

function transpileInlineStatementsToJs(codeStr, lineIdx, indent, ctx) {
    const stmts = splitStatementsByColon(codeStr);
    const outLines = [];
    for (let i = 0; i < stmts.length; i++) {
        const line = transpileStatementToJs(stmts[i], lineIdx, indent, ctx);
        if (line !== '') outLines.push(line);
    }
    return outLines.join('\n');
}

// ==========================================
// 5. ブロック・関数全体のトランスコンパイル
// ==========================================

function transpileBlockRangeToJs(lines, startIdx, endIdx, cfStructure, indent, ctx) {
    const outLines = [];
    let idx = startIdx;

    while (idx <= endIdx && idx < lines.length) {
        const info = cfStructure.lineInfos[idx] || { kind: 'normal' };

        if (info.kind === 'fun_single') {
            ctx.transpiledFunctions.push(transpileUserFunctionToJs(info, [], cfStructure, ctx));
            idx++;
            continue;
        }

        if (info.kind === 'fun_multi') {
            const fnEnd = Math.min(endIdx, info.block.endLine - 1);
            const fnBodyLines = lines.slice(idx + 1, fnEnd + 1);
            ctx.transpiledFunctions.push(transpileUserFunctionToJs(info, fnBodyLines, cfStructure, ctx));
            idx = info.block.endLine + 1;
            continue;
        }

        if (info.kind === 'if_multi') {
            const blk = info.block;
            const branches = blk.branches;
            const branchChunks = [];

            for (let bIdx = 0; bIdx < branches.length; bIdx++) {
                const br = branches[bIdx];
                const nextBrLine = (bIdx + 1 < branches.length) ? (branches[bIdx + 1].lineIdx - 1) : (blk.endLine - 1);
                const innerLines = [];
                if (br.inlineCode && br.inlineCode !== '') {
                    const inl = transpileInlineStatementsToJs(br.inlineCode, br.lineIdx, indent + '    ', ctx);
                    if (inl !== '') innerLines.push(inl);
                }
                const subBody = transpileBlockRangeToJs(lines, br.lineIdx + 1, nextBrLine, cfStructure, indent + '    ', ctx);
                if (subBody !== '') innerLines.push(subBody);
                const combinedBody = innerLines.join('\n');

                if (bIdx === 0) {
                    const condJs = transpileConditionToJs(br.condExpr, ctx, false);
                    branchChunks.push('if (' + condJs + ') {\n' + combinedBody + '\n' + indent + '}');
                } else if (br.kind === 'elseif') {
                    const condJs = transpileConditionToJs(br.condExpr, ctx, false);
                    branchChunks.push(' else if (' + condJs + ') {\n' + combinedBody + '\n' + indent + '}');
                } else {
                    branchChunks.push(' else {\n' + combinedBody + '\n' + indent + '}');
                }
            }

            const labelPrefix = blk.jsLabel ? (blk.jsLabel + ': ') : '';
            outLines.push(indent + labelPrefix + branchChunks.join(''));
            idx = blk.endLine + 1;
            continue;
        }

        if (info.kind === 'else_cond_multi') {
            const blk = info.block;
            const condJs = transpileConditionToJs(info.condExpr, ctx, true);
            const subBody = transpileBlockRangeToJs(lines, idx + 1, blk.endLine - 1, cfStructure, indent + '    ', ctx);
            const labelPrefix = blk.jsLabel ? (blk.jsLabel + ': ') : '';
            outLines.push(indent + labelPrefix + 'if (' + condJs + ') {\n' + subBody + '\n' + indent + '}');
            idx = blk.endLine + 1;
            continue;
        }

        if (info.kind === 'for_multi') {
            const blk = info.block;
            const parts = splitTopLevelComma(info.condExpr);
            const loopId = ctx.loopCounter++;
            let varAssignLine = '';
            let countExpr = '';

            if (parts.length === 1) {
                countExpr = transpileExpressionToJs(parts[0], ctx);
            } else {
                const jsLoopVar = toJsVarName(parts[0], ctx);
                countExpr = transpileExpressionToJs(parts[1], ctx);
                varAssignLine = indent + '    ' + jsLoopVar + ' = _iter_' + loopId + ';\n';
            }

            const subBody = transpileBlockRangeToJs(lines, idx + 1, blk.endLine - 1, cfStructure, indent + '    ', ctx);
            const labelPrefix = blk.jsLabel ? (blk.jsLabel + ': ') : '';
            outLines.push(
                indent + labelPrefix + 'for (let _iter_' + loopId + ' = 1, _max_' + loopId + ' = _rt.forCount(' + countExpr + '); _iter_' + loopId + ' <= _max_' + loopId + '; _iter_' + loopId + '++) {\n' +
                varAssignLine + subBody + '\n' + indent + '}'
            );
            idx = blk.endLine + 1;
            continue;
        }

        if (info.kind === 'while_multi') {
            const blk = info.block;
            const condJs = transpileConditionToJs(info.condExpr, ctx, false);
            const subBody = transpileBlockRangeToJs(lines, idx + 1, blk.endLine - 1, cfStructure, indent + '    ', ctx);
            const labelPrefix = blk.jsLabel ? (blk.jsLabel + ': ') : '';
            outLines.push(indent + labelPrefix + 'while (' + condJs + ') {\n' + subBody + '\n' + indent + '}');
            idx = blk.endLine + 1;
            continue;
        }

        if (info.kind === 'after_multi') {
            const blk = info.block;
            const parts = splitTopLevelComma(info.condExpr);
            const ticksCode = transpileExpressionToJs(parts[0] || '1', ctx);
            const nameCode = (parts.length >= 2 && cleanText(parts[1]) !== '') ? transpileExpressionToJs(parts[1], ctx) : '""';
            const subBody = transpileBlockRangeToJs(lines, idx + 1, blk.endLine - 1, cfStructure, indent + '    ', ctx);
            const asyncKw = ctx.isAsyncMode ? 'async ' : '';
            outLines.push(indent + '_rt.after(' + ticksCode + ', ' + nameCode + ', ' + asyncKw + '() => {\n' + subBody + '\n' + indent + '});');
            idx = blk.endLine + 1;
            continue;
        }

        if (info.kind === 'end') {
            idx++;
            continue;
        }

        const lineCode = transpileInlineStatementsToJs(lines[idx], idx, indent, ctx);
        if (lineCode !== '') outLines.push(lineCode);
        idx++;
    }

    return outLines.join('\n');
}

function transpileUserFunctionToJs(funInfo, bodyLines, parentCf, parentCtx) {
    const fnKey = normalizeCasicIdent(funInfo.funcName || funInfo.funcNameLower);
    const normParams = (funInfo.params || []).map(normalizeCasicIdent);

    const fnCtx = {
        inFunction: true,
        isAsyncMode: parentCtx.isAsyncMode,
        needsGameRuntime: parentCtx.needsGameRuntime,
        usedBuiltins: parentCtx.usedBuiltins,
        paramSet: new Set(normParams),
        localVars: new Set(),
        localArrays: new Set(),
        localDicts: new Set(),
        globalVars: parentCtx.globalVars,
        globalArrays: parentCtx.globalArrays,
        globalDicts: parentCtx.globalDicts,
        userFunctions: parentCtx.userFunctions,
        transpiledFunctions: parentCtx.transpiledFunctions,
        loopCounter: parentCtx.loopCounter,
        labelCounter: parentCtx.labelCounter,
        inlineLoopStack: [],
        cfStructure: null
    };

    const paramDecls = normParams.map(function(p) { return '_l_' + p; });
    const paramInitLines = normParams.map(function(p) {
        return '    _l_' + p + ' = (_l_' + p + ' === undefined) ? "" : _rt.toVarStr(_l_' + p + ');';
    });

    let bodyCode = '';
    if (funInfo.kind === 'fun_single') {
        bodyCode = transpileInlineStatementsToJs(funInfo.inlineCode, 0, '    ', fnCtx);
    } else {
        const fnCf = buildControlFlowStructure(bodyLines, 1, false);
        fnCtx.cfStructure = fnCf;
        preScanSymbolsForTranspile(bodyLines, fnCf, fnCtx);
        bodyCode = transpileBlockRangeToJs(bodyLines, 0, bodyLines.length - 1, fnCf, '    ', fnCtx);
    }

    if (fnCtx.needsGameRuntime) parentCtx.needsGameRuntime = true;
    parentCtx.loopCounter = fnCtx.loopCounter;
    parentCtx.labelCounter = fnCtx.labelCounter;

    const localDeclChunks = [];
    fnCtx.localVars.forEach(function(v) {
        if (!fnCtx.paramSet.has(v)) localDeclChunks.push('_l_' + v + ' = ""');
    });
    fnCtx.localArrays.forEach(function(a) {
        localDeclChunks.push('_la_' + a + ' = []');
    });
    fnCtx.localDicts.forEach(function(d) {
        localDeclChunks.push('_ld_' + d + ' = {}');
    });

    const localDeclLine = localDeclChunks.length > 0 ? ('    let ' + localDeclChunks.join(', ') + ';\n') : '';
    const paramInitBlock = paramInitLines.length > 0 ? (paramInitLines.join('\n') + '\n') : '';
    const asyncPrefix = parentCtx.isAsyncMode ? 'async ' : '';

    return asyncPrefix + 'function ' + toJsFuncName(fnKey) + '(' + paramDecls.join(', ') + ') {\n' +
           paramInitBlock +
           localDeclLine +
           bodyCode + '\n' +
           '    return "";\n' +
           '}';
}

// ==========================================
// 6. CASIC スタンドアロンJSランタイム生成（マス中心座標系 (x+0.5, H-0.5-y) & _drawSharp 内蔵）
// ==========================================

function buildStandaloneRuntimeJsCode(initialInputStr, importedTextsMap, includeGameSubsystems, usedBuiltinsSet) {
    const cleanInitInput = String(initialInputStr || '').replace(/[\u200B-\u200D\uFEFF]/g, '');
    const used = usedBuiltinsSet || new Set();

    const needHash64 = used.has('hash') || used.has('hrand') || used.has('hrand.');
    const needHrand = used.has('hrand') || used.has('hrand.');
    const needMd5 = used.has('md5');
    const needSha256 = used.has('sha256');
    const needBetween = used.has('between_get') || used.has('between_replace') || used.has('between_list');
    const needUnescape = used.has('unescape');
    const needBase64 = used.has('base64');
    const needUnbase64 = used.has('unbase64');
    const needSqueeze = used.has('squeeze');
    const needAt = used.has('at');
    const needGcdLcm = used.has('gcd') || used.has('lcm');
    const needBase = used.has('base');

    const headerLines = [
'// ==========================================',
includeGameSubsystems
    ? '// CASIC Full Runtime Library (Game / Canvas / Audio / Input)'
    : '// CASIC Standard Runtime Library (AtCoder / Node.js Fast Slim)',
'// ==========================================',
'const _rt = (() => {',
'    const _CHAR_FW_SP = "\\u3000";',
'    const _SURROGATE_RE = /[\\uD800-\\uDFFF]/;',
'    const _TOK_RE = /[^\\s\\u3000]+/g;',
'    const _FILES = ' + JSON.stringify(importedTextsMap || {}) + ';',
'    let _rawInput = ' + JSON.stringify(cleanInitInput) + ';',
'    if (typeof process !== "undefined" && process.stdin && typeof require === "function") {',
'        try {',
'            const fs = require("fs");',
'            _rawInput = fs.readFileSync(0, "utf8").replace(/[\\u200B-\\u200D\\uFEFF]/g, "").replace(/\\r\\n/g, "\\n");',
'        } catch (e) {}',
'    }',
'    let _inPtr = 0, _outBuf = [], _rngSeed = null;',
'    let _lastTickTime = null, _lastFrameTime = null;',
'    let _afterTasks = [], _watched = {}, _saveStore = {};',
'    let _gameMode = false;',
'    const _EXIT_SIGNAL = { __casicExit: true };',
'    const _now = () => (typeof performance !== "undefined" && performance.now) ? performance.now() : Date.now();',
'    function hasSurrogate(s) { return _SURROGATE_RE.test(s); }'
    ];

    const gameSubsystemLines = includeGameSubsystems ? [
'',
'    // --- 物理入力 (AutoHotkey v2 準拠 キーボード・マウス) ---',
'    const _MOUSE_KEYS = new Set(["lbutton", "rbutton", "mbutton", "xbutton1", "xbutton2", "wheelup", "wheeldown", "wheelleft", "wheelright"]);',
'    const _AUDIO_EXT_RE = /\\.(wav|mp3|ogg|m4a|aac|flac|opus|webm)$/i;',
'    const _keyState = { current: new Set(), down: new Set(), up: new Set(), wheels: new Set(), mx: 0, my: 0, mw: 0 };',
'    function _mapKey(eKey, eCode) {',
'        if (eCode === "ShiftLeft") return "lshift"; if (eCode === "ShiftRight") return "rshift";',
'        if (eCode === "ControlLeft") return "lctrl"; if (eCode === "ControlRight") return "rctrl";',
'        if (eCode === "AltLeft") return "lalt"; if (eCode === "AltRight") return "ralt";',
'        if (eCode === "MetaLeft") return "lwin"; if (eCode === "MetaRight") return "rwin";',
'        if (eCode === "ArrowUp" || eKey === "ArrowUp") return "up";',
'        if (eCode === "ArrowDown" || eKey === "ArrowDown") return "down";',
'        if (eCode === "ArrowLeft" || eKey === "ArrowLeft") return "left";',
'        if (eCode === "ArrowRight" || eKey === "ArrowRight") return "right";',
'        if (eCode && eCode.startsWith("Numpad")) {',
'            if (eCode === "NumpadEnter") return "numpadenter"; if (eCode === "NumpadDivide") return "numpaddiv";',
'            if (eCode === "NumpadMultiply") return "numpadmult"; if (eCode === "NumpadAdd") return "numpadadd";',
'            if (eCode === "NumpadSubtract") return "numpadsub";',
'            if (eCode === "NumpadDecimal") return (eKey === "Delete" || eKey === "Del") ? "numpaddel" : "numpaddot";',
'            if (eCode.length === 7 && eCode[6] >= "0" && eCode[6] <= "9") {',
'                if (eKey.length === 1 && eKey >= "0" && eKey <= "9") return "numpad" + eCode[6];',
'                const m = { "0":"numpadins","1":"numpadend","2":"numpaddown","3":"numpadpgdn","4":"numpadleft","5":"numpadclear","6":"numpadright","7":"numpadhome","8":"numpadup","9":"numpadpgup" };',
'                return m[eCode[6]] || ("numpad" + eCode[6]);',
'            }',
'        }',
'        if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(eKey)) return eKey.toLowerCase();',
'        const l = String(eKey || "").toLowerCase();',
'        if (l === " " || eCode === "Space") return "space";',
'        if (l === "esc") return "escape"; if (l === "del") return "delete"; if (l === "ins") return "insert";',
'        if (l === "pageup") return "pgup"; if (l === "pagedown") return "pgdn";',
'        if (l === "contextmenu" || eCode === "ContextMenu") return "appskey";',
'        if (l === "shift") return "lshift"; if (l === "control") return "lctrl"; if (l === "alt") return "lalt"; if (l === "meta") return "lwin";',
'        return l;',
'    }',
'    function _normKeyQ(q) {',
'        const k = clean(q).toLowerCase();',
'        const m = { "esc":"escape","bs":"backspace","del":"delete","ins":"insert","lcontrol":"lctrl","rcontrol":"rctrl","control":"ctrl","left_arrow":"left","right_arrow":"right","up_arrow":"up","down_arrow":"down","left_shift":"lshift","right_shift":"rshift","left_control":"lctrl","right_control":"rctrl" };',
'        return m[k] || k;',
'    }',
'    function _matchKey(set, rawQ) {',
'        const q = _normKeyQ(rawQ); if (!q || (_MOUSE_KEYS.has(q) && !_gameMode)) return false;',
'        if (q === "shift") return set.has("lshift") || set.has("rshift") || set.has("shift");',
'        if (q === "ctrl") return set.has("lctrl") || set.has("rctrl") || set.has("ctrl");',
'        if (q === "alt") return set.has("lalt") || set.has("ralt") || set.has("alt");',
'        if (q === "win") return set.has("lwin") || set.has("rwin") || set.has("win");',
'        return set.has(q);',
'    }',
'    if (typeof window !== "undefined" && window.addEventListener) {',
'        window.addEventListener("keydown", (e) => { if (e.isComposing) return; const k = _mapKey(e.key, e.code); if (!_keyState.current.has(k)) { _keyState.current.add(k); _keyState.down.add(k); } });',
'        window.addEventListener("keyup", (e) => { const k = _mapKey(e.key, e.code); if (_keyState.current.has(k)) { _keyState.current.delete(k); _keyState.up.add(k); } });',
'        const mb = (b) => b === 0 ? "lbutton" : (b === 1 ? "mbutton" : (b === 2 ? "rbutton" : (b === 3 ? "xbutton1" : (b === 4 ? "xbutton2" : null))));',
'        window.addEventListener("mousedown", (e) => { const k = mb(e.button); if (k && !_keyState.current.has(k)) { _keyState.current.add(k); _keyState.down.add(k); } });',
'        window.addEventListener("mouseup", (e) => { const k = mb(e.button); if (k && _keyState.current.has(k)) { _keyState.current.delete(k); _keyState.up.add(k); } });',
'        window.addEventListener("wheel", (e) => {',
'            const w = e.deltaY < 0 ? "wheelup" : (e.deltaY > 0 ? "wheeldown" : (e.deltaX < 0 ? "wheelleft" : (e.deltaX > 0 ? "wheelright" : null)));',
'            if (w) { _keyState.current.add(w); _keyState.down.add(w); _keyState.wheels.add(w); }',
'            if (e.deltaY !== 0) { const u = -e.deltaY, st = Math.abs(u) >= 50 ? Math.round(u / 100) : Math.sign(u); _keyState.mw += (st !== 0 ? st : Math.sign(u)); }',
'        }, { passive: true });',
'        window.addEventListener("pointermove", (e) => {',
'            const c = _gfx.canvas; if (!c) return;',
'            const r = c.getBoundingClientRect(); if (r.width <= 0 || r.height <= 0) return;',
'            const rx = (e.clientX - r.left) / r.width, ry = (e.clientY - r.top) / r.height;',
'            _keyState.mx = Math.max(0, Math.min(_gfx.w - 1, Math.floor(rx * _gfx.w)));',
'            _keyState.my = Math.max(0, Math.min(_gfx.h - 1, Math.floor((1 - ry) * _gfx.h)));',
'        });',
'    }',
'',
'    // --- Canvas 描画・音声サブシステム (マス中心座標系 & _drawSharp アンチエイリアス二値化内蔵) ---',
'    const _gfx = { w: 480, h: 360, smooth: true, canvas: null, ctx: null, off: null, offCtx: null, sharp: null, sharpCtx: null, audioList: [] };',
'    function _ensureCanvas() {',
'        if (_gfx.offCtx) return _gfx.offCtx;',
'        if (typeof window !== "undefined" && typeof casicCanvas !== "undefined" && casicCanvas.getOffscreenCtx) {',
'            casicCanvas.show();',
'            _gfx.canvas = document.getElementById("casic-main-canvas");',
'            _gfx.ctx = _gfx.canvas ? _gfx.canvas.getContext("2d", { alpha: false }) : null;',
'            _gfx.off = casicCanvas.getOffscreenCanvas();',
'            _gfx.offCtx = casicCanvas.getOffscreenCtx();',
'            _gfx.w = casicCanvas.getWidth(); _gfx.h = casicCanvas.getHeight();',
'            return _gfx.offCtx;',
'        }',
'        if (typeof document !== "undefined") {',
'            let c = document.getElementById("casic-main-canvas");',
'            if (!c) {',
'                c = document.createElement("canvas"); c.id = "casic-main-canvas";',
'                c.width = _gfx.w; c.height = _gfx.h; c.style.background = "#ffffff"; c.style.imageRendering = "pixelated";',
'                document.body.appendChild(c);',
'            }',
'            c.style.imageRendering = "pixelated";',
'            _gfx.canvas = c; _gfx.ctx = c.getContext("2d", { alpha: false });',
'            _gfx.off = document.createElement("canvas"); _gfx.off.width = _gfx.w; _gfx.off.height = _gfx.h;',
'            _gfx.offCtx = _gfx.off.getContext("2d", { alpha: false });',
'            _gfx.offCtx.fillStyle = "#ffffff"; _gfx.offCtx.fillRect(0, 0, _gfx.w, _gfx.h);',
'            _gfx.ctx.drawImage(_gfx.off, 0, 0);',
'            if (typeof window !== "undefined" && typeof window._fitCasicCanvas === "function") window._fitCasicCanvas();',
'        }',
'        return _gfx.offCtx;',
'    }',
'    function _flushCanvas() {',
'        if (typeof window !== "undefined" && typeof casicCanvas !== "undefined" && casicCanvas.flush) { casicCanvas.flush(); return; }',
'        if (_gfx.ctx && _gfx.off) _gfx.ctx.drawImage(_gfx.off, 0, 0);',
'    }',
'    function _drawSharp(userAlpha, drawFn) {',
'        const ctx = _ensureCanvas(); if (!ctx) return;',
'        const aVal = (userAlpha !== undefined && userAlpha !== null && userAlpha !== "") ? Number(userAlpha) : 1;',
'        if (aVal <= 0) return;',
'        if (typeof window !== "undefined" && typeof casicCanvas !== "undefined" && casicCanvas.drawSharp) {',
'            casicCanvas.drawSharp(aVal, drawFn); return;',
'        }',
'        if (_gfx.smooth) {',
'            ctx.save(); ctx.globalAlpha = Math.max(0, Math.min(1, aVal)); drawFn(ctx); ctx.restore(); return;',
'        }',
'        if (!_gfx.sharp || !_gfx.sharpCtx) {',
'            _gfx.sharp = document.createElement("canvas");',
'            _gfx.sharp.width = _gfx.w; _gfx.sharp.height = _gfx.h;',
'            _gfx.sharpCtx = _gfx.sharp.getContext("2d", { willReadFrequently: true });',
'        }',
'        if (_gfx.sharp.width !== _gfx.w || _gfx.sharp.height !== _gfx.h) {',
'            _gfx.sharp.width = _gfx.w; _gfx.sharp.height = _gfx.h;',
'        }',
'        const sCtx = _gfx.sharpCtx;',
'        sCtx.clearRect(0, 0, _gfx.w, _gfx.h);',
'        sCtx.save(); sCtx.imageSmoothingEnabled = false; sCtx.globalAlpha = 1.0; drawFn(sCtx); sCtx.restore();',
'        const imgData = sCtx.getImageData(0, 0, _gfx.w, _gfx.h), data = imgData.data;',
'        const targetA = Math.max(0, Math.min(255, Math.round(aVal * 255)));',
'        for (let i = 0; i < data.length; i += 4) data[i + 3] = data[i + 3] >= 127 ? targetA : 0;',
'        sCtx.putImageData(imgData, 0, 0);',
'        ctx.save(); ctx.globalAlpha = 1.0; ctx.imageSmoothingEnabled = false; ctx.drawImage(_gfx.sharp, 0, 0); ctx.restore();',
'    }',
'    function _tx(x) { return x + 0.5; }',
'    function _ty(y) { return _gfx.h - 0.5 - y; }',
'    function g_size(w, h) {',
'        _ensureCanvas();',
'        if (typeof window !== "undefined" && typeof casicCanvas !== "undefined" && casicCanvas.setSize) {',
'            casicCanvas.setSize(toNum(w), toNum(h));',
'            _gfx.w = casicCanvas.getWidth(); _gfx.h = casicCanvas.getHeight(); return;',
'        }',
'        _gfx.w = Math.max(1, toInt(w)); _gfx.h = Math.max(1, toInt(h));',
'        if (_gfx.canvas) { _gfx.canvas.width = _gfx.w; _gfx.canvas.height = _gfx.h; }',
'        if (_gfx.off) { _gfx.off.width = _gfx.w; _gfx.off.height = _gfx.h; }',
'        if (_gfx.sharp) { _gfx.sharp.width = _gfx.w; _gfx.sharp.height = _gfx.h; }',
'        if (typeof window !== "undefined" && typeof window._fitCasicCanvas === "function") window._fitCasicCanvas();',
'        g_clear("#ffffff"); _flushCanvas();',
'    }',
'    function g_smooth(b) {',
'        _ensureCanvas(); _gfx.smooth = truthy(b);',
'        if (typeof window !== "undefined" && typeof casicCanvas !== "undefined" && casicCanvas.setSmooth) { casicCanvas.setSmooth(_gfx.smooth); return; }',
'        if (_gfx.offCtx) _gfx.offCtx.imageSmoothingEnabled = _gfx.smooth;',
'        if (_gfx.ctx) _gfx.ctx.imageSmoothingEnabled = _gfx.smooth;',
'    }',
'    function g_clear(c) {',
'        const ctx = _ensureCanvas(); if (!ctx) return;',
'        ctx.save(); ctx.fillStyle = disp(c) || "#ffffff"; ctx.fillRect(0, 0, _gfx.w, _gfx.h); ctx.restore();',
'    }',
'    function g_line(opts, args) {',
'        const w = opts[0] != null ? toNum(opts[0]) : 1, c = opts[1] != null ? disp(opts[1]) : "#000000", b = opts[2] != null ? truthy(opts[2]) : false;',
'        const coords = (args.length === 1 && Array.isArray(args[0]) ? args[0] : args).flat(Infinity).map(v => toNum(v));',
'        if (coords.length < 4) return;',
'        _drawSharp(1, (tCtx) => {',
'            tCtx.lineWidth = w; tCtx.strokeStyle = c;',
'            tCtx.lineCap = b ? "round" : "square"; tCtx.lineJoin = b ? "round" : "miter";',
'            tCtx.beginPath(); tCtx.moveTo(_tx(coords[0]), _ty(coords[1]));',
'            for (let i = 2; i + 1 < coords.length; i += 2) tCtx.lineTo(_tx(coords[i]), _ty(coords[i + 1]));',
'            tCtx.stroke();',
'        });',
'    }',
'    function g_poly(opt, args) {',
'        const d = opt ? toDict(opt) : {};',
'        const color = d.color !== undefined ? String(d.color) : "#000000", r = Number(d.r) || 0, alpha = d.alpha !== undefined ? Number(d.alpha) : 1;',
'        const fill = d.fill !== undefined ? truthy(d.fill) : true, frm = Number(d.frame) || 1;',
'        const coords = (args.length === 1 && Array.isArray(args[0]) ? args[0] : args).flat(Infinity).map(v => toNum(v));',
'        if (coords.length < 6) return;',
'        _drawSharp(alpha, (tCtx) => {',
'            if (fill) tCtx.fillStyle = color; else { tCtx.strokeStyle = color; tCtx.lineWidth = frm; }',
'            if (r > 0) tCtx.lineJoin = "round";',
'            tCtx.beginPath(); tCtx.moveTo(_tx(coords[0]), _ty(coords[1]));',
'            for (let i = 2; i + 1 < coords.length; i += 2) tCtx.lineTo(_tx(coords[i]), _ty(coords[i + 1]));',
'            tCtx.closePath(); if (fill) tCtx.fill(); else tCtx.stroke();',
'        });',
'    }',
'    function g_rect(opt, args) {',
'        const ctx = _ensureCanvas(); if (!ctx) return;',
'        if (args.length >= 3) {',
'            const c = disp(args[0]) || "#000000", x1 = Math.trunc(toNum(args[1])), y1 = Math.trunc(toNum(args[2]));',
'            const x2 = Math.trunc(args.length >= 4 ? toNum(args[3]) : x1), y2 = Math.trunc(args.length >= 5 ? toNum(args[4]) : y1);',
'            const l = Math.min(x1, x2), r = Math.max(x1, x2), b = Math.min(y1, y2), t = Math.max(y1, y2);',
'            ctx.save(); ctx.globalAlpha = 1; ctx.fillStyle = c; ctx.fillRect(l, _gfx.h - 1 - t, r - l + 1, t - b + 1); ctx.restore(); return;',
'        }',
'        const d = (args.length === 1 && (isDict(args[0]) || String(args[0]).startsWith("{"))) ? toDict(args[0]) : (opt ? toDict(opt) : {});',
'        const x = Number(d.x) || 0, y = Number(d.y) || 0, w = Number(d.w) || 1, h = Number(d.h) || 1, rot = Number(d.rot) || 0, r = Number(d.r) || 0;',
'        const alpha = d.alpha !== undefined ? Number(d.alpha) : 1, color = d.color !== undefined ? String(d.color) : "#000000";',
'        const fill = d.fill !== undefined ? truthy(d.fill) : true, frm = Number(d.frame) || 1;',
'        _drawSharp(alpha, (tCtx) => {',
'            tCtx.translate(_tx(x), _ty(y)); tCtx.rotate(rot * Math.PI / 180);',
'            if (fill) tCtx.fillStyle = color; else { tCtx.strokeStyle = color; tCtx.lineWidth = frm; }',
'            if (r > 0 && tCtx.roundRect) { tCtx.beginPath(); tCtx.roundRect(-w / 2, -h / 2, w, h, r); if (fill) tCtx.fill(); else tCtx.stroke(); }',
'            else { if (fill) tCtx.fillRect(-w / 2, -h / 2, w, h); else tCtx.strokeRect(-w / 2, -h / 2, w, h); }',
'        });',
'    }',
'    function g_circle(opt, args) {',
'        let d = {};',
'        if (args.length >= 4) d = { color: disp(args[0]), x: toNum(args[1]), y: toNum(args[2]), w: toNum(args[3]) * 2, h: toNum(args[3]) * 2, fill: 1 };',
'        else if (args.length === 3) d = { color: "#000000", x: toNum(args[0]), y: toNum(args[1]), w: toNum(args[2]) * 2, h: toNum(args[2]) * 2, fill: 1 };',
'        else d = (args.length === 1 && (isDict(args[0]) || String(args[0]).startsWith("{"))) ? toDict(args[0]) : (opt ? toDict(opt) : {});',
'        const x = Number(d.x) || 0, y = Number(d.y) || 0, w = Number(d.w) || 1, h = Number(d.h) || 1, rot = Number(d.rot) || 0;',
'        const alpha = d.alpha !== undefined ? Number(d.alpha) : 1, color = d.color !== undefined ? String(d.color) : "#000000";',
'        const fill = d.fill !== undefined ? truthy(d.fill) : true, frm = Number(d.frame) || 1;',
'        _drawSharp(alpha, (tCtx) => {',
'            tCtx.translate(_tx(x), _ty(y)); tCtx.rotate(rot * Math.PI / 180);',
'            tCtx.beginPath(); tCtx.ellipse(0, 0, w / 2, h / 2, 0, 0, 2 * Math.PI);',
'            if (fill) { tCtx.fillStyle = color; tCtx.fill(); } else { tCtx.strokeStyle = color; tCtx.lineWidth = frm; tCtx.stroke(); }',
'        });',
'    }',
'    function g_image(opt, args) {',
'        const ctx = _ensureCanvas(); if (!ctx || !args.length) return;',
'        const d = opt ? toDict(opt) : {}, s = disp(args[0]);',
'        let img = null;',
'        if (typeof getImportedImage === "function") { const a = getImportedImage(s); if (a && a.img) img = a.img; }',
'        if (!img) return;',
'        let cx0 = 0, cy0 = 0, cw = img.width, ch = img.height;',
'        if (d.clip && d.clip !== "" && d.clip !== "[]") {',
'            const ca = toArray(d.clip);',
'            if (ca.length >= 4) { cx0 = Number(ca[0]) || 0; cy0 = Number(ca[1]) || 0; cw = Number(ca[2]) || img.width; ch = Number(ca[3]) || img.height; cy0 = img.height - cy0 - ch; }',
'        }',
'        const w = d.w !== undefined && d.w !== "" ? Number(d.w) : cw, h = d.h !== undefined && d.h !== "" ? Number(d.h) : ch;',
'        const x = Number(d.x) || 0, y = Number(d.y) || 0, cx = d.cx !== undefined && d.cx !== "" ? Number(d.cx) : w / 2, cy = d.cy !== undefined && d.cy !== "" ? Number(d.cy) : h / 2;',
'        const rot = Number(d.rot) || 0, alpha = d.alpha !== undefined ? Number(d.alpha) : 1, fx = truthy(d.flipx), fy = truthy(d.flipy), hue = Number(d.hue) || 0;',
'        ctx.save(); ctx.imageSmoothingEnabled = _gfx.smooth; ctx.globalAlpha = alpha; if (hue !== 0) ctx.filter = "hue-rotate(" + hue + "deg)";',
'        ctx.translate(_tx(x), _ty(y)); ctx.rotate(rot * Math.PI / 180); ctx.scale(fx ? -1 : 1, fy ? -1 : 1);',
'        ctx.drawImage(img, cx0, cy0, cw, ch, -cx, -(h - cy), w, h); ctx.restore();',
'    }',
'    function g_text(opt, args) {',
'        if (!args.length) return;',
'        const d = opt ? toDict(opt) : {}, text = disp(args[0]);',
'        const x = Number(d.x) || 0, y = Number(d.y) || 0, size = Number(d.size) || 30, rot = Number(d.rot) || 0;',
'        const color = d.color !== undefined ? String(d.color) : "#000000", alpha = d.alpha !== undefined ? Number(d.alpha) : 1;',
'        let font = String(d.font || "sans-serif");',
'        if (typeof resolveCasicFontFamily === "function") font = resolveCasicFontFamily(font);',
'        else if (font.toLowerCase() === "pixel" || font.toLowerCase() === "dotgothic16") font = "\\"DotGothic16\\", sans-serif";',
'        else if (font.toLowerCase() === "marugo" || font.toLowerCase() === "zen maru gothic") font = "\\"Zen Maru Gothic\\", sans-serif";',
'        const al = String(d.align || "left").toLowerCase(), val = String(d.valign || "up").toLowerCase();',
'        _drawSharp(alpha, (tCtx) => {',
'            tCtx.font = size + "px " + font; tCtx.fillStyle = color;',
'            tCtx.textAlign = (al === "middle" || al === "center") ? "center" : (al === "right" ? "right" : "left");',
'            tCtx.textBaseline = (val === "middle" || val === "center") ? "middle" : (val === "down" ? "bottom" : "top");',
'            tCtx.translate(x, _gfx.h - y); tCtx.rotate(rot * Math.PI / 180);',
'            const wLim = d.w !== undefined && d.w !== "" && d.w !== "∞" ? Number(d.w) : Infinity, lH = d.h !== undefined && d.h !== "" ? Number(d.h) : size * 1.3;',
'            const lines = text.split("\\n"), drawL = [];',
'            for (const ln of lines) {',
'                if (wLim === Infinity) drawL.push(ln);',
'                else {',
'                    let cur = "";',
'                    for (let j = 0; j < ln.length; j++) {',
'                        const tst = cur + ln[j];',
'                        if (tCtx.measureText(tst).width > wLim && j > 0) { drawL.push(cur); cur = ln[j]; } else cur = tst;',
'                    }',
'                    drawL.push(cur);',
'                }',
'            }',
'            let curY = tCtx.textBaseline === "middle" ? (-(drawL.length - 1) * lH / 2) : (tCtx.textBaseline === "bottom" ? (-(drawL.length - 1) * lH) : 0);',
'            for (const dl of drawL) { tCtx.fillText(dl, 0, curY); curY += lH; }',
'        });',
'    }',
'    function a_play(opt, args) {',
'        if (typeof Audio === "undefined" || !args.length) return;',
'        const d = opt ? toDict(opt) : {}, s1 = disp(args[0]), s2 = args.length > 1 ? disp(args[1]) : "";',
'        let url = s1, fileKey = clean(s1).toLowerCase();',
'        if (typeof getImportedAudio === "function") {',
'            const a = getImportedAudio(s1);',
'            if (a && a.url) { url = a.url; if (a.key) fileKey = a.key.toLowerCase(); }',
'        }',
'        const aud = new Audio(url);',
'        aud.volume = Math.max(0, Math.min(1, d.vol !== undefined ? Number(d.vol) : 1));',
'        const loop = truthy(d.loop); aud.loop = loop;',
'        aud.playbackRate = Math.max(0.1, Math.min(16, d.pitch !== undefined ? Number(d.pitch) : 1));',
'        const startSec = Number(d.start) || 0, endSec = (d.end !== undefined && d.end !== "") ? Number(d.end) : null;',
'        aud.currentTime = startSec;',
'        if (endSec !== null) {',
'            aud.addEventListener("timeupdate", function onTu() {',
'                if (aud.currentTime >= endSec) {',
'                    if (loop) aud.currentTime = startSec;',
'                    else { aud.pause(); aud.removeEventListener("timeupdate", onTu); }',
'                }',
'            });',
'        }',
'        aud.play().catch(() => {});',
'        _gfx.audioList.push({ audio: aud, file: fileKey, rawFile: clean(s1).toLowerCase(), tag: s2 });',
'    }',
'    function a_stop(opt, args) {',
'        const s = args && args.length ? clean(disp(args[0])) : "";',
'        if (!s) {',
'            for (const item of _gfx.audioList) item.audio.pause();',
'            _gfx.audioList = []; return;',
'        }',
'        const isExt = _AUDIO_EXT_RE.test(s), sLower = s.toLowerCase();',
'        _gfx.audioList = _gfx.audioList.filter(item => {',
'            const hit = isExt ? (item.file === sLower || item.rawFile === sLower) : (item.tag === s);',
'            if (hit) item.audio.pause();',
'            return !hit;',
'        });',
'    }'
    ] : [];

    const coreLines = [
'',
'    // --- 文字・数値（number直接保持）・コレクション基本操作 ---',
'    function isSpace(ch) { return ch === " " || ch === "\\t" || ch === _CHAR_FW_SP; }',
'    function isDelim(ch) { return isSpace(ch) || ch === "\\n"; }',
'    function isDigit(ch) { if (!ch) return false; const c = ch.charCodeAt(0); return c >= 48 && c <= 57; }',
'    function clean(str) {',
'        if (typeof str === "number") return String(str);',
'        const s = String(str ?? "");',
'        const len = s.length;',
'        if (len === 0) return "";',
'        let st = 0, ed = len;',
'        while (st < ed && isSpace(s[st])) st++;',
'        while (ed > st && isSpace(s[ed - 1])) ed--;',
'        return (st === 0 && ed === len) ? s : s.slice(st, ed);',
'    }',
'    function isCanonicalSafeInt(s) {',
'        if (typeof s !== "string") return false;',
'        const len = s.length;',
'        if (len === 0 || len > 15) return false;',
'        if (s === "0") return true;',
'        let i = 0;',
'        if (s.charCodeAt(0) === 45) {',
'            if (len === 1) return false;',
'            i = 1;',
'        }',
'        const first = s.charCodeAt(i);',
'        if (first < 49 || first > 57) return false;',
'        for (i++; i < len; i++) {',
'            const c = s.charCodeAt(i);',
'            if (c < 48 || c > 57) return false;',
'        }',
'        return true;',
'    }',
'    function isIntStr(s) {',
'        if (!s) return false;',
'        let i = (s[0] === "+" || s[0] === "-") ? 1 : 0;',
'        if (i >= s.length) return false;',
'        for (; i < s.length; i++) if (!isDigit(s[i])) return false;',
'        return true;',
'    }',
'    function isBigStr(s) { return Boolean(s && s.length >= 2 && (s.endsWith("n") || s.endsWith("N")) && isIntStr(s.slice(0, -1))); }',
'    function isFloatStr(s) {',
'        if (!s) return false;',
'        let i = (s[0] === "+" || s[0] === "-") ? 1 : 0, dots = 0, digs = 0;',
'        for (; i < s.length; i++) {',
'            if (s[i] === ".") { if (++dots > 1) return false; }',
'            else if (isDigit(s[i])) digs++;',
'            else return false;',
'        }',
'        return dots === 1 && digs >= 1;',
'    }',
'    function isInfStr(s) {',
'        const l = clean(s).toLowerCase();',
'        return l === "inf" || l === "+inf" || l === "-inf" || l === "∞" || l === "+∞" || l === "-∞" || l === "infinity" || l === "+infinity" || l === "-infinity";',
'    }',
'    function isNumLit(v) {',
'        if (typeof v === "number") return Number.isFinite(v);',
'        const s = clean(v);',
'        return isIntStr(s) || isBigStr(s) || isFloatStr(s) || isInfStr(s);',
'    }',
'    function isDict(v) { return v !== null && typeof v === "object" && !Array.isArray(v); }',
'    function fmtFloat(n) {',
'        if (n === Infinity) return "inf"; if (n === -Infinity) return "-inf";',
'        if (!Number.isFinite(n)) return String(n);',
'        return Math.floor(n) === n ? (String(n) + ".0") : String(n);',
'    }',
'    function numRank(v) {',
'        if (typeof v === "number") return 1;',
'        if (typeof v !== "string") return 1;',
'        const s = clean(v);',
'        if (s === "" || s === "0" || s === "1") return 1;',
'        if (isFloatStr(s) || isInfStr(s)) return 3;',
'        if (isBigStr(s)) return 2;',
'        return 1;',
'    }',
'    function toNum(v) {',
'        if (typeof v === "number") return v;',
'        if (v === "" || v === "0" || v === false) return 0;',
'        if (v === "1" || v === true) return 1;',
'        if (Array.isArray(v) || isDict(v)) return 0;',
'        const s = clean(v);',
'        if (s === "" || s === "0") return 0;',
'        if (s === "1") return 1;',
'        if (isIntStr(s) || isFloatStr(s)) return Number(s);',
'        if (isBigStr(s)) return Number(BigInt(s.slice(0, -1)));',
'        const l = s.toLowerCase();',
'        if (l === "true") return 1;',
'        if (l === "false") return 0;',
'        if (isInfStr(s)) return s.startsWith("-") ? -Infinity : Infinity;',
'        return 0;',
'    }',
'    function toBig(v) {',
'        if (typeof v === "number") return Number.isFinite(v) ? BigInt(Math.trunc(v)) : 0n;',
'        if (v === "" || v === "0" || v === false) return 0n;',
'        if (v === "1" || v === true) return 1n;',
'        if (Array.isArray(v) || isDict(v)) return 0n;',
'        const s = clean(v);',
'        if (s === "" || s === "0") return 0n;',
'        if (s === "1") return 1n;',
'        if (isIntStr(s)) return BigInt(s);',
'        if (isBigStr(s)) return BigInt(s.slice(0, -1));',
'        if (isFloatStr(s)) { const f = Number(s); return Number.isFinite(f) ? BigInt(Math.trunc(f)) : 0n; }',
'        if (s.toLowerCase() === "true") return 1n;',
'        return 0n;',
'    }',
'    function truthy(v) {',
'        if (typeof v === "number") return v !== 0;',
'        if (v === "0" || v === "" || v === false) return false;',
'        if (v === "1" || v === true) return true;',
'        if (typeof v === "string") {',
'            const s = clean(v);',
'            if (isBigStr(s)) return BigInt(s.slice(0, -1)) !== 0n;',
'            return toNum(s) !== 0;',
'        }',
'        return false;',
'    }',
'    function toInt(v) { return typeof v === "number" ? Math.trunc(v) : Math.trunc(toNum(v)); }',
'    function forCount(v) { return typeof v === "number" ? Math.round(v) : Math.round(toNum(v)); }',
'    function disp(v) {',
'        if (typeof v === "number") return String(v);',
'        if (typeof v === "string") {',
'            if (isBigStr(v)) return v.slice(0, -1);',
'            if (isFloatStr(v)) { const n = Number(v); if (Number.isFinite(n) && Math.floor(n) === n) return String(Math.trunc(n)); }',
'            return v;',
'        }',
'        if (Array.isArray(v)) return v.map(disp).join(" ");',
'        if (isDict(v)) return fmtJson(v);',
'        return String(v ?? "");',
'    }',
'    function fmtArr(a) {',
'        if (!Array.isArray(a)) {',
'            if (typeof a === "number") return String(a);',
'            if (isDict(a)) return fmtJson(a);',
'            const s = disp(a); return (isNumLit(s) && !isInfStr(s)) ? s : JSON.stringify(s);',
'        }',
'        return "[" + a.map(el => typeof el === "number" ? String(el) : (Array.isArray(el) ? fmtArr(el) : (isDict(el) ? fmtJson(el) : ((isNumLit(String(el)) && !isInfStr(String(el))) ? disp(el) : JSON.stringify(String(el)))))).join(",") + "]";',
'    }',
'    function fmtJson(d) {',
'        if (!isDict(d)) return "{}";',
'        return "{" + Object.keys(d).map(k => {',
'            const val = d[k];',
'            const vs = typeof val === "number" ? String(val) : (Array.isArray(val) ? fmtArr(val) : (isDict(val) ? fmtJson(val) : ((isNumLit(String(val)) && !isInfStr(String(val))) ? disp(val) : JSON.stringify(String(val)))));',
'            return JSON.stringify(String(k)) + ":" + vs;',
'        }).join(",") + "}";',
'    }',
'    function toVarStr(v) {',
'        if (typeof v === "number") return v;',
'        if (typeof v === "string") return isCanonicalSafeInt(v) ? Number(v) : v;',
'        if (Array.isArray(v)) return fmtArr(v);',
'        if (isDict(v)) return fmtJson(v);',
'        return String(v ?? "");',
'    }',
'    function arrClone(a) { return Array.isArray(a) ? a.map(arrClone) : (typeof a === "number" ? a : String(a ?? "")); }',
'    function dictClone(d) {',
'        const out = {}; if (!isDict(d)) return out;',
'        for (const k of Object.keys(d)) {',
'            const v = d[k];',
'            out[k] = typeof v === "number" ? v : (Array.isArray(v) ? arrClone(v) : (isDict(v) ? dictClone(v) : String(v)));',
'        }',
'        return out;',
'    }',
'    function parseJsonOrEmpty(raw) {',
'        if (isDict(raw)) return dictClone(raw);',
'        try {',
'            const p = JSON.parse(clean(raw));',
'            if (p && typeof p === "object" && !Array.isArray(p)) {',
'                const norm = (x) => Array.isArray(x) ? x.map(norm) : (isDict(x) ? Object.fromEntries(Object.entries(x).map(([k, val]) => [String(k), norm(val)])) : (typeof x === "number" && Number.isSafeInteger(x) ? x : String(x)));',
'                return norm(p);',
'            }',
'        } catch (e) {}',
'        return {};',
'    }',
'    function toDict(v) { return parseJsonOrEmpty(v); }',
'    function toArray(v) {',
'        if (Array.isArray(v)) return arrClone(v);',
'        if (typeof v === "number") return [v];',
'        const s = clean(v); if (s === "") return [];',
'        if (s.startsWith("[") && s.endsWith("]")) { try { const p = JSON.parse(s); if (Array.isArray(p)) return p.map(arrClone); } catch (e) {} }',
'        return [isCanonicalSafeInt(s) ? Number(s) : String(v)];',
'    }',
'    function bigPow(b, e) {',
'        if (e < 0n) return 0n;',
'        let r = 1n, base = b, exp = e;',
'        while (exp > 0n) { if (exp & 1n) r *= base; base *= base; exp >>= 1n; }',
'        return r;',
'    }',
'    function numOp(l, r, op) {',
'        if (typeof l === "number" && typeof r === "number") {',
'            if (op === "+") { const res = l + r; return Number.isSafeInteger(res) ? res : String(res); }',
'            if (op === "-") { const res = l - r; return Number.isSafeInteger(res) ? res : String(res); }',
'            if (op === "*") { const res = l * r; return Number.isSafeInteger(res) ? res : String(res); }',
'            if (op === "/") { if (r === 0) throw new Error("0による除算"); return Math.trunc(l / r); }',
'            if (op === "%") { if (r === 0) throw new Error("0による剰余"); const ab = Math.abs(r); return ((l % ab) + ab) % ab; }',
'            if (op === "/.") { if (r === 0) throw new Error("0による除算"); return fmtFloat(l / r); }',
'            if (op === "^") {',
'                const p = Math.pow(l, r);',
'                if (r < 0) return fmtFloat(p);',
'                const tr = Math.trunc(p);',
'                return Number.isSafeInteger(tr) ? tr : String(tr);',
'            }',
'            if (op === "<<") { const res = Number(BigInt(l) << BigInt(r)); return Number.isSafeInteger(res) ? res : String(res); }',
'            if (op === ">>") { const res = Number(BigInt(l) >> BigInt(r)); return Number.isSafeInteger(res) ? res : String(res); }',
'        }',
'        if (op === "/.") {',
'            const rn = toNum(r); if (rn === 0) throw new Error("0による除算");',
'            return fmtFloat(toNum(l) / rn);',
'        }',
'        const lr = numRank(l), rr = numRank(r);',
'        if (op === "<<" || op === ">>") {',
'            const lb = toBig(l), rb = toBig(r);',
'            const res = op === "<<" ? (lb << rb) : (lb >> rb);',
'            if (lr === 2 || rr === 2) return res.toString() + "n";',
'            const numRes = Number(res);',
'            return Number.isSafeInteger(numRes) ? numRes : String(numRes);',
'        }',
'        const mr = lr > rr ? lr : rr;',
'        if (op === "/") {',
'            if (mr === 2) { const rb = toBig(r); if (rb === 0n) throw new Error("0による除算"); return (toBig(l) / rb).toString() + "n"; }',
'            const rn = toNum(r); if (rn === 0) throw new Error("0による除算");',
'            const q = toNum(l) / rn;',
'            if (!Number.isFinite(q)) return fmtFloat(q);',
'            const tr = Math.trunc(q);',
'            return Number.isSafeInteger(tr) ? tr : String(tr);',
'        }',
'        if (mr === 3) {',
'            const a = toNum(l), b = toNum(r);',
'            if (op === "+") return fmtFloat(a + b); if (op === "-") return fmtFloat(a - b);',
'            if (op === "*") return fmtFloat(a * b); if (op === "^") return fmtFloat(Math.pow(a, b));',
'            if (op === "%") { if (b === 0) throw new Error("0による剰余"); const ab = Math.abs(b); return fmtFloat(((a % ab) + ab) % ab); }',
'        }',
'        if (mr === 2) {',
'            const a = toBig(l), b = toBig(r);',
'            if (op === "+") return (a + b).toString() + "n"; if (op === "-") return (a - b).toString() + "n";',
'            if (op === "*") return (a * b).toString() + "n"; if (op === "^") return bigPow(a, b).toString() + "n";',
'            if (op === "%") { if (b === 0n) throw new Error("0による剰余"); const ab = b < 0n ? -b : b; return (((a % ab) + ab) % ab).toString() + "n"; }',
'        }',
'        const a = toNum(l), b = toNum(r);',
'        if (op === "+") { const res = a + b; return Number.isSafeInteger(res) ? res : String(res); }',
'        if (op === "-") { const res = a - b; return Number.isSafeInteger(res) ? res : String(res); }',
'        if (op === "*") { const res = a * b; return Number.isSafeInteger(res) ? res : String(res); }',
'        if (op === "^") {',
'            const p = Math.pow(a, b);',
'            if (b < 0) return fmtFloat(p);',
'            const tr = Math.trunc(p);',
'            return Number.isSafeInteger(tr) ? tr : String(tr);',
'        }',
'        if (op === "%") {',
'            if (b === 0) throw new Error("0による剰余");',
'            const ab = Math.abs(b), res = ((a % ab) + ab) % ab;',
'            return Number.isSafeInteger(res) ? res : String(res);',
'        }',
'        return 0;',
'    }',
'    function relOp(l, r, op) {',
'        if (typeof l === "number" && typeof r === "number") {',
'            if (op === "<") return l < r ? 1 : 0;',
'            if (op === "<=") return l <= r ? 1 : 0;',
'            if (op === ">") return l > r ? 1 : 0;',
'            if (op === ">=") return l >= r ? 1 : 0;',
'        }',
'        let res = false;',
'        if (numRank(l) === 2 && numRank(r) === 2) {',
'            const lb = toBig(l), rb = toBig(r);',
'            if (op === "<") res = lb < rb; else if (op === "<=") res = lb <= rb;',
'            else if (op === ">") res = lb > rb; else if (op === ">=") res = lb >= rb;',
'        } else {',
'            const ln = toNum(l), rn = toNum(r);',
'            if (op === "<") res = ln < rn; else if (op === "<=") res = ln <= rn;',
'            else if (op === ">") res = ln > rn; else if (op === ">=") res = ln >= rn;',
'        }',
'        return res ? 1 : 0;',
'    }',
'    function relChain(vals, ops) {',
'        for (let i = 0; i < ops.length; i++) if (!relOp(vals[i], vals[i + 1], ops[i])) return 0;',
'        return 1;',
'    }',
'    function normDec(raw) {',
'        let s = clean(raw); if (isBigStr(s)) s = s.slice(0, -1);',
'        let sign = ""; if (s.startsWith("-")) { sign = "-"; s = s.slice(1); } else if (s.startsWith("+")) s = s.slice(1);',
'        const pts = s.split(".");',
'        let ip = (pts[0] || "0").replace(/^0+(?=\\d)/, "") || "0";',
'        let dp = pts.length > 1 ? pts[1].replace(/0+$/, "") : "";',
'        return (ip === "0" && dp === "") ? "0" : (sign + ip + (dp !== "" ? ("." + dp) : ""));',
'    }',
'    function valEq(v1, v2) {',
'        if (typeof v1 === "number" && typeof v2 === "number") return v1 === v2;',
'        if (typeof v1 === "string" && typeof v2 === "string" && v1 === v2) return true;',
'        if (Array.isArray(v1) || Array.isArray(v2) || isDict(v1) || isDict(v2)) return JSON.stringify(v1) === JSON.stringify(v2);',
'        const s1 = String(v1 ?? ""), s2 = String(v2 ?? "");',
'        if (s1 === s2) return true;',
'        if (isNumLit(s1) && isNumLit(s2)) {',
'            const c1 = clean(s1), c2 = clean(s2);',
'            if (c1 === c2) return true;',
'            if (isInfStr(c1) || isInfStr(c2)) return toNum(c1) === toNum(c2);',
'            const b1 = isBigStr(c1), b2 = isBigStr(c2);',
'            if (c1.length < 15 && c2.length < 15 && !b1 && !b2) return Number(c1) === Number(c2);',
'            if ((isIntStr(c1) || b1) && (isIntStr(c2) || b2)) return BigInt(b1 ? c1.slice(0, -1) : c1) === BigInt(b2 ? c2.slice(0, -1) : c2);',
'            return normDec(c1) === normDec(c2);',
'        }',
'        return disp(s1) === disp(s2);',
'    }',
'    function eqOp(lVal, rVal, op, lTrue, rTrue) {',
'        if (!lTrue && !rTrue) {',
'            if (typeof lVal === "number" && typeof rVal === "number") {',
'                const eq = (lVal === rVal);',
'                return (op === "!=" || op === "<>") ? (eq ? 0 : 1) : (eq ? 1 : 0);',
'            }',
'            if (typeof lVal === "string" && typeof rVal === "string" && lVal === rVal) {',
'                return (op === "!=" || op === "<>") ? 0 : 1;',
'            }',
'            const eq = valEq(lVal, rVal);',
'            return (op === "!=" || op === "<>") ? (eq ? 0 : 1) : (eq ? 1 : 0);',
'        }',
'        const eq = (lTrue && !rTrue) ? truthy(rVal) : ((!lTrue && rTrue) ? truthy(lVal) : true);',
'        return (op === "!=" || op === "<>") ? (eq ? 0 : 1) : (eq ? 1 : 0);',
'    }',
'    function strSlice(target, st, ed, hasColon) {',
'        const s = disp(target), sLen = s.length;',
'        if (sLen === 0) return "";',
'        if (!hasSurrogate(s)) {',
'            if (!hasColon) {',
'                let idx = st !== null ? toInt(st) : 1;',
'                if (idx < 0) idx = sLen + 1 + idx;',
'                if (idx < 1 || idx > sLen) return "";',
'                const ch = s[idx - 1], c = ch.charCodeAt(0);',
'                return (c >= 48 && c <= 57) ? (c - 48) : ch;',
'            }',
'            let rSt = st !== null ? toInt(st) : 1, rEd = ed !== null ? toInt(ed) : sLen;',
'            if (rSt < 0) rSt = sLen + 1 + rSt; if (rEd < 0) rEd = sLen + 1 + rEd;',
'            const sIdx = Math.max(1, rSt), eIdx = Math.min(sLen, rEd);',
'            return (sIdx > eIdx || sIdx > sLen || eIdx < 1) ? "" : s.slice(sIdx - 1, eIdx);',
'        }',
'        const chars = Array.from(s), len = chars.length;',
'        if (!hasColon) {',
'            let idx = st !== null ? toInt(st) : 1;',
'            if (idx < 0) idx = len + 1 + idx;',
'            if (idx < 1 || idx > len) return "";',
'            const ch = chars[idx - 1], c = ch.charCodeAt(0);',
'            return (ch.length === 1 && c >= 48 && c <= 57) ? (c - 48) : ch;',
'        }',
'        let rSt = st !== null ? toInt(st) : 1, rEd = ed !== null ? toInt(ed) : len;',
'        if (rSt < 0) rSt = len + 1 + rSt; if (rEd < 0) rEd = len + 1 + rEd;',
'        const sIdx = Math.max(1, rSt), eIdx = Math.min(len, rEd);',
'        return (sIdx > eIdx || sIdx > len || eIdx < 1) ? "" : chars.slice(sIdx - 1, eIdx).join("");',
'    }',
'    function a1(arr, i) {',
'        const idx = typeof i === "number" ? (i | 0) : toInt(i);',
'        return (idx >= 1 && idx <= arr.length) ? arr[idx - 1] : "";',
'    }',
'    function arrSlice(arr, st, ed) {',
'        if (!Array.isArray(arr)) return [];',
'        const len = arr.length, sIdx = st !== null ? Math.max(1, toInt(st)) : 1, eIdx = ed !== null ? Math.min(len, toInt(ed)) : len;',
'        return (sIdx > eIdx || sIdx > len || eIdx < 1) ? [] : arrClone(arr.slice(sIdx - 1, eIdx));',
'    }',
'    function arrGet(arr, indices) {',
'        let cur = arr;',
'        for (let i = 0; i < indices.length; i++) {',
'            if (!Array.isArray(cur)) return "";',
'            const idx = toInt(indices[i]); if (idx < 1 || idx > cur.length) return "";',
'            cur = cur[idx - 1];',
'        }',
'        return Array.isArray(cur) ? arrClone(cur) : cur;',
'    }',
'    function arrPush(arr, val) { arr.push(Array.isArray(val) ? arrClone(val) : toVarStr(val)); }',
'    function arrConcat(arr, other) { const c = arrClone(other); for (let i = 0; i < c.length; i++) arr.push(c[i]); }',
'    function arrSetOp(arr, indices, op, rhs) {',
'        let cur = arr;',
'        for (let k = 0; k < indices.length - 1; k++) {',
'            const idx = toInt(indices[k]); while (cur.length < idx) cur.push("");',
'            if (!Array.isArray(cur[idx - 1])) cur[idx - 1] = cur[idx - 1] === "" ? [] : [cur[idx - 1]];',
'            cur = cur[idx - 1];',
'        }',
'        const lastIdx = toInt(indices[indices.length - 1]); while (cur.length < lastIdx) cur.push("");',
'        const oldRaw = cur[lastIdx - 1];',
'        const oldVal = Array.isArray(oldRaw) ? fmtArr(oldRaw) : oldRaw;',
'        if (op === "=") cur[lastIdx - 1] = Array.isArray(rhs) ? arrClone(rhs) : toVarStr(rhs);',
'        else if (op === "&=") cur[lastIdx - 1] = disp(oldVal) + disp(rhs);',
'        else cur[lastIdx - 1] = numOp(oldVal, rhs, op.slice(0, -1));',
'    }',
'    function dictGet(d, keys) {',
'        let cur = d;',
'        for (let i = 0; i < keys.length; i++) {',
'            if (typeof cur === "string" && cur.startsWith("{")) cur = parseJsonOrEmpty(cur);',
'            if (!isDict(cur)) return "";',
'            const k = disp(keys[i]); if (!Object.prototype.hasOwnProperty.call(cur, k)) return "";',
'            cur = cur[k];',
'        }',
'        return cur;',
'    }',
'    function dictSetOp(d, key, op, rhs) {',
'        const k = disp(key), oldVal = Object.prototype.hasOwnProperty.call(d, k) ? d[k] : "";',
'        if (op === "=") d[k] = Array.isArray(rhs) ? fmtArr(rhs) : toVarStr(rhs);',
'        else if (op === "&=") d[k] = disp(oldVal) + disp(rhs);',
'        else d[k] = numOp(oldVal, rhs, op.slice(0, -1));',
'    }',
'    function dictMerge(d, addObj) { if (isDict(addObj)) for (const k of Object.keys(addObj)) d[k] = addObj[k]; }',
'',
'    // --- 入出力（_TOK_RE 正規表現スキャン）・ソート・配列操作 (O(N) Set uniq 内蔵) ---',
'    function readNextTok(sep, adv) {',
'        let p = _inPtr; if (p >= _rawInput.length) return { token: "", eof: true };',
'        if (sep === null || sep === undefined) {',
'            _TOK_RE.lastIndex = p;',
'            const m = _TOK_RE.exec(_rawInput);',
'            if (!m) { if (adv) _inPtr = _rawInput.length; return { token: "", eof: true }; }',
'            if (adv) {',
'                const endIdx = m.index + m[0].length;',
'                _inPtr = endIdx < _rawInput.length ? endIdx + 1 : _rawInput.length;',
'            }',
'            return { token: m[0], eof: false };',
'        }',
'        const s = String(sep);',
'        if (s === "") {',
'            const rem = _rawInput.slice(p);',
'            const ch = hasSurrogate(rem) ? Array.from(rem)[0] : rem[0];',
'            if (!ch) return { token: "", eof: true };',
'            if (adv) _inPtr = p + ch.length; return { token: ch, eof: false };',
'        }',
'        const idx = _rawInput.indexOf(s, p);',
'        if (idx !== -1) { if (adv) _inPtr = idx + s.length; return { token: _rawInput.slice(p, idx), eof: false }; }',
'        if (adv) _inPtr = _rawInput.length; return { token: _rawInput.slice(p), eof: false };',
'    }',
'    function inVar(sep) {',
'        const r = readNextTok(sep, true);',
'        if (r.eof) return "";',
'        return isCanonicalSafeInt(r.token) ? Number(r.token) : r.token;',
'    }',
'    function inArrays(sep, specs) {',
'        const counts = specs.map(() => 0);',
'        while (specs.some((sp, i) => counts[i] < sp[1])) {',
'            let eof = false;',
'            for (let i = 0; i < specs.length; i++) {',
'                if (counts[i] >= specs[i][1]) continue;',
'                const r = readNextTok(sep, true); if (r.eof) { eof = true; break; }',
'                specs[i][0].push(isCanonicalSafeInt(r.token) ? Number(r.token) : r.token);',
'                counts[i]++;',
'            }',
'            if (eof) break;',
'        }',
'    }',
'    function charin(n, adv = true) {',
'        const cnt = Math.max(0, toInt(n)); if (_inPtr >= _rawInput.length || cnt <= 0) return "";',
'        const rem = _rawInput.slice(_inPtr);',
'        const res = hasSurrogate(rem) ? Array.from(rem).slice(0, cnt).join("") : rem.slice(0, cnt);',
'        if (adv) _inPtr += res.length; return res;',
'    }',
'    function allin() { return _inPtr >= _rawInput.length ? "" : _rawInput.slice(_inPtr); }',
'    function resetin() { _inPtr = 0; }',
'    function filein(name) {',
'        const k = clean(disp(name)).toLowerCase();',
'        _rawInput = (_FILES[k] || "").replace(/[\\u200B-\\u200D\\uFEFF]/g, "").replace(/\\r\\n/g, "\\n");',
'        _inPtr = 0;',
'    }',
'    function out(val, sep, nl) {',
'        const s = typeof val === "number" ? String(val) : (Array.isArray(val) ? val.map(disp).join(sep) : (isDict(val) ? fmtJson(val) : disp(val)));',
'        _outBuf.push(nl ? (s + "\\n") : s);',
'    }',
'    function flushOutput() {',
        includeGameSubsystems ? '        _flushCanvas();' : '',
'        if (_outBuf.length === 0) return;',
'        const text = _outBuf.join(""); _outBuf.length = 0;',
'        if (typeof document !== "undefined") {',
'            const box = document.getElementById("casic-stdout-box");',
'            if (box) { box.style.display = "block"; box.textContent += text; box.scrollTop = box.scrollHeight; return; }',
'        }',
'        if (typeof process !== "undefined" && process.stdout) process.stdout.write(text);',
'        else console.log(text.replace(/\\n$/, ""));',
'    }',
'    function cmpNumSort(a, b) {',
'        if (typeof a === "number" && typeof b === "number") return a - b;',
'        const sa = Array.isArray(a) ? fmtArr(a) : String(a), sb = Array.isArray(b) ? fmtArr(b) : String(b);',
'        const ca = sa === "" ? 3 : (isNumLit(sa) ? 1 : 2), cb = sb === "" ? 3 : (isNumLit(sb) ? 1 : 2);',
'        if (ca !== cb) return ca - cb;',
'        if (ca === 1) {',
'            if (numRank(sa) === 2 && numRank(sb) === 2) { const ba = toBig(sa), bb = toBig(sb); return ba < bb ? -1 : (ba > bb ? 1 : 0); }',
'            const na = toNum(sa), nb = toNum(sb);',
'            return na < nb ? -1 : (na > nb ? 1 : 0);',
'        }',
'        return sa < sb ? -1 : (sa > sb ? 1 : 0);',
'    }',
'    function cmpDictSort(a, b) {',
'        const sa = Array.isArray(a) ? fmtArr(a) : disp(a), sb = Array.isArray(b) ? fmtArr(b) : disp(b);',
'        if (sa === "" && sb === "") return 0; if (sa === "") return 1; if (sb === "") return -1;',
'        return sa < sb ? -1 : (sa > sb ? 1 : 0);',
'    }',
'    function cmdSortStr(v, n) {',
'        const s = disp(v), ch = hasSurrogate(s) ? Array.from(s) : s.split("");',
'        const lim = n === null ? ch.length : Math.min(ch.length, Math.max(0, toInt(n)));',
'        return ch.slice(0, lim).sort().concat(ch.slice(lim)).join("");',
'    }',
'    function cmdSortArrays(mode, n, arrs) {',
'        const pri = arrs[0], lim = n === null ? pri.length : Math.min(pri.length, Math.max(0, toInt(n)));',
'        if (arrs.length === 1 && lim === pri.length) {',
'            pri.sort(mode === "sort" ? cmpNumSort : cmpDictSort);',
'            return;',
'        }',
'        const idx = Array.from({ length: lim }, (_, i) => i), cmp = mode === "sort" ? cmpNumSort : cmpDictSort;',
'        idx.sort((a, b) => cmp(pri[a], pri[b]));',
'        for (const arr of arrs) { const copy = arr.slice(); for (let i = 0; i < lim; i++) arr[i] = idx[i] < copy.length ? copy[idx[i]] : ""; }',
'    }',
'    function cmdPush(arr, pos, val) {',
'        const fv = Array.isArray(val) ? arrClone(val) : toVarStr(val), n = pos === null ? (arr.length + 1) : toInt(pos);',
'        if (n > arr.length + 1) { while (arr.length < n - 1) arr.push(""); arr.push(fv); } else arr.splice(Math.max(0, n - 1), 0, fv);',
'    }',
'    function cmdReplaceArrAt(arr, rSpec, val) {',
'        if (!rSpec) return; const n = toInt(rSpec.n1); if (n < 1) return;',
'        while (arr.length < n) arr.push(""); arr[n - 1] = Array.isArray(val) ? arrClone(val) : toVarStr(val);',
'    }',
'    function cmdReplaceArrRange(arr, rSpec, s1, s2) {',
'        const n1 = rSpec && rSpec.n1 !== null ? Math.max(1, toInt(rSpec.n1)) : 1, n2 = rSpec && rSpec.n2 !== null ? Math.min(arr.length, toInt(rSpec.n2)) : arr.length;',
'        const fv = Array.isArray(s2) ? arrClone(s2) : toVarStr(s2);',
'        for (let i = n1; i <= n2; i++) if (valEq(arr[i - 1], s1)) arr[i - 1] = fv;',
'    }',
'    function cmdDelArrRange(arr, rSpec) {',
'        if (!arr.length) return; if (!rSpec) { arr.pop(); return; }',
'        const n1 = rSpec.n1 !== null ? Math.max(1, toInt(rSpec.n1)) : 1, n2 = rSpec.n2 !== null ? Math.min(arr.length, toInt(rSpec.n2)) : arr.length;',
'        if (n1 <= n2 && n1 <= arr.length) arr.splice(n1 - 1, n2 - n1 + 1);',
'    }',
'    function cmdDelArrVal(arr, rSpec, val) {',
'        const n1 = rSpec && rSpec.n1 !== null ? Math.max(1, toInt(rSpec.n1)) : 1, n2 = rSpec && rSpec.n2 !== null ? Math.min(arr.length, toInt(rSpec.n2)) : arr.length;',
'        const next = []; for (let i = 0; i < arr.length; i++) { const ob = i + 1; if (ob >= n1 && ob <= n2 && valEq(arr[i], val)) continue; next.push(arr[i]); }',
'        arr.length = 0; for (const x of next) arr.push(x);',
'    }',
'    function _uniqKey(v) {',
'        if (typeof v === "number") {',
'            if (Number.isInteger(v)) return "N:" + (v === 0 ? "0" : String(v));',
'            if (!Number.isFinite(v)) return v < 0 ? "N:-inf" : "N:inf";',
'            return "N:" + normDec(String(v));',
'        }',
'        if (Array.isArray(v) || isDict(v)) return "O:" + JSON.stringify(v);',
'        const s = String(v ?? "");',
'        if (isNumLit(s)) {',
'            const c = clean(s);',
'            if (isInfStr(c)) return c.startsWith("-") ? "N:-inf" : "N:inf";',
'            return "N:" + normDec(c);',
'        }',
'        return "S:" + disp(s);',
'    }',
'    function _uniqArr(a) {',
'        const seen = new Set(), u = [];',
'        for (let i = 0; i < a.length; i++) {',
'            const x = a[i], k = _uniqKey(x);',
'            if (!seen.has(k)) { seen.add(k); u.push(x); }',
'        }',
'        return u;',
'    }',
'    function cmdUniq(arr) {',
'        const u = _uniqArr(arr);',
'        arr.length = 0;',
'        for (let i = 0; i < u.length; i++) arr.push(u[i]);',
'    }',
'    function cmdRename(d, oldK, newK) {',
'        const ok = disp(oldK), nk = disp(newK); if (!Object.prototype.hasOwnProperty.call(d, ok)) return d;',
'        const out = {}; for (const k of Object.keys(d)) out[k === ok ? nk : k] = d[k]; return out;',
'    }',
'',
'    // --- tick / watch / after / 乱数 / save ---'
    ];

    const gameControlLines = includeGameSubsystems ? [
'    function game(b) { _gameMode = truthy(b); }',
'    function isGameMode() { return _gameMode; }',
'    function getSysVar(name, fallback) {',
'        if (!_gameMode) return fallback;',
'        if (name === "mouse_x") return _keyState.mx;',
'        if (name === "mouse_y") return _keyState.my;',
'        if (name === "mouse_wheel") return _keyState.mw;',
'        return fallback;',
'    }',
'    function wait(ms) { _gameMode = true; flushOutput(); return new Promise(res => setTimeout(res, Math.max(0, toInt(ms)))); }',
'    function frame() { _gameMode = true; _lastFrameTime = _now(); flushOutput(); return new Promise(res => setTimeout(res, 0)); }',
'    function stop() {',
'        _gameMode = true; flushOutput();',
'        return new Promise(res => {',
'            if (typeof window !== "undefined" && typeof window.alert === "function") { window.alert("CASIC: stop命令で一時停止しました (OKで続行)"); res(); }',
'            else res();',
'        });',
'    }',
'    async function fetchCmd(isSyncVal, urlVal, assignCb) {',
'        _gameMode = true; const u = disp(urlVal), sync = truthy(isSyncVal);',
'        if (typeof fetch !== "function") { assignCb(""); return; }',
'        if (sync) { try { const r = await fetch(u); assignCb(r.ok ? await r.text() : ""); } catch (e) { assignCb(""); } }',
'        else { assignCb(""); fetch(u).then(r => r.ok ? r.text() : "").then(t => assignCb(t)).catch(() => {}); }',
'    }'
    ] : [];

    const optionalHelpers = [];
    if (needHash64) {
        optionalHelpers.push(
'    function _hash64(str) {',
'        const b = new TextEncoder().encode(String(str)); let h = 14695981039346656037n; const p = 1099511628211n, m = 18446744073709551615n;',
'        for (let i = 0; i < b.length; i++) { h ^= BigInt(b[i]); h = (h * p) & m; }',
'        h ^= h >> 30n; h = (h * 13787848793156543929n) & m; h ^= h >> 27n; h = (h * 10723151780598845931n) & m; h ^= h >> 31n; return h;',
'    }'
        );
    }
    if (needHrand) {
        optionalHelpers.push('    function _hrand01(str) { return Number(_hash64(str) >> 11n) / 9007199254740992; }');
    }
    if (needMd5) {
        optionalHelpers.push(
'    function _md5(str) {',
'        if (typeof computeMd5Hex === "function") return computeMd5Hex(str);',
'        const bytes = new TextEncoder().encode(String(str)), bitLen = bytes.length * 8, padLen = (((bytes.length + 8) >>> 6) + 1) << 6;',
'        const buf = new Uint8Array(padLen); buf.set(bytes); buf[bytes.length] = 0x80;',
'        const view = new DataView(buf.buffer); view.setUint32(padLen - 8, bitLen >>> 0, true); view.setUint32(padLen - 4, Math.floor(bitLen / 4294967296) >>> 0, true);',
'        const K = new Uint32Array(64); for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;',
'        const S = [7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21];',
'        let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;',
'        for (let off = 0; off < padLen; off += 64) {',
'            let A = a0, B = b0, C = c0, D = d0;',
'            for (let i = 0; i < 64; i++) {',
'                let F = 0, g = 0;',
'                if (i < 16) { F = (B & C) | (~B & D); g = i; } else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }',
'                else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; } else { F = C ^ (B | ~D); g = (7 * i) % 16; }',
'                F = (F + A + K[i] + view.getUint32(off + g * 4, true)) | 0; A = D; D = C; C = B; B = (B + ((F << S[i]) | (F >>> (32 - S[i])))) | 0;',
'            }',
'            a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;',
'        }',
'        const ob = new ArrayBuffer(16), ov = new DataView(ob); ov.setUint32(0, a0, true); ov.setUint32(4, b0, true); ov.setUint32(8, c0, true); ov.setUint32(12, d0, true);',
'        return Array.from(new Uint8Array(ob)).map(b => b.toString(16).padStart(2, "0")).join("");',
'    }'
        );
    }
    if (needSha256) {
        optionalHelpers.push(
'    function _sha256(str) {',
'        if (typeof computeSha256Hex === "function") return computeSha256Hex(str);',
'        const bytes = new TextEncoder().encode(String(str)), bitLen = bytes.length * 8, padLen = (((bytes.length + 8) >>> 6) + 1) << 6;',
'        const buf = new Uint8Array(padLen); buf.set(bytes); buf[bytes.length] = 0x80;',
'        const view = new DataView(buf.buffer); view.setUint32(padLen - 8, Math.floor(bitLen / 4294967296) >>> 0, false); view.setUint32(padLen - 4, bitLen >>> 0, false);',
'        const K = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];',
'        const H = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19], W = new Uint32Array(64), rotr = (n, x) => (x >>> n) | (x << (32 - n));',
'        for (let off = 0; off < padLen; off += 64) {',
'            for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false);',
'            for (let i = 16; i < 64; i++) W[i] = (W[i - 16] + (rotr(7, W[i - 15]) ^ rotr(18, W[i - 15]) ^ (W[i - 15] >>> 3)) + W[i - 7] + (rotr(17, W[i - 2]) ^ rotr(19, W[i - 2]) ^ (W[i - 2] >>> 10))) >>> 0;',
'            let [a, b, c, d, e, f, g, h] = H;',
'            for (let i = 0; i < 64; i++) {',
'                const t1 = (h + (rotr(6, e) ^ rotr(11, e) ^ rotr(25, e)) + ((e & f) ^ (~e & g)) + K[i] + W[i]) >>> 0;',
'                const t2 = ((rotr(2, a) ^ rotr(13, a) ^ rotr(22, a)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;',
'                h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;',
'            }',
'            H[0]=(H[0]+a)>>>0; H[1]=(H[1]+b)>>>0; H[2]=(H[2]+c)>>>0; H[3]=(H[3]+d)>>>0; H[4]=(H[4]+e)>>>0; H[5]=(H[5]+f)>>>0; H[6]=(H[6]+g)>>>0; H[7]=(H[7]+h)>>>0;',
'        }',
'        return H.map(x => x.toString(16).padStart(8, "0")).join("");',
'    }'
        );
    }
    if (needBetween) {
        optionalHelpers.push(
'    function _betweenPairs(s1, s2, s3) {',
'        if (!s2 || !s3) return [];',
'        if (s2 === s3) {',
'            const pos = []; let p = 0; while (p <= s1.length - s2.length) { const idx = s1.indexOf(s2, p); if (idx === -1) break; pos.push(idx); p = idx + s2.length; }',
'            const res = []; for (let i = 0; i + 1 < pos.length; i += 2) res.push({ openStart: pos[i], openEnd: pos[i] + s2.length, closeStart: pos[i + 1], closeEnd: pos[i + 1] + s3.length, children: [], parent: null });',
'            return res;',
'        }',
'        const st = [], pairs = []; let i = 0;',
'        while (i < s1.length) {',
'            const mo = s1.startsWith(s2, i), mc = s1.startsWith(s3, i);',
'            if (mo && (!mc || s2.length >= s3.length)) { st.push({ s: i, e: i + s2.length }); i += s2.length; }',
'            else if (mc) { if (st.length) { const op = st.pop(); pairs.push({ openStart: op.s, openEnd: op.e, closeStart: i, closeEnd: i + s3.length, children: [], parent: null }); } i += s3.length; }',
'            else i++;',
'        }',
'        return pairs;',
'    }'
        );
    }
    if (needGcdLcm) {
        optionalHelpers.push(
'    function bigGcd(a, b) { let x = a < 0n ? -a : a, y = b < 0n ? -b : b; while (y !== 0n) { const t = x % y; x = y; y = t; } return x; }',
'    function bigLcm(a, b) { if (a === 0n || b === 0n) return 0n; const x = a < 0n ? -a : a, y = b < 0n ? -b : b; return (x / bigGcd(x, y)) * y; }'
        );
    }

    const tickAndBuiltinLines = [
'    function watch(en, key, getter) { if (en) _watched[key] = { prevVal: getter(), getter }; else delete _watched[key]; }',
'    function prev(key, getter) { if (!_watched[key]) _watched[key] = { prevVal: getter(), getter }; return _watched[key].prevVal; }',
'    function changed(key, getter) { if (!_watched[key]) _watched[key] = { prevVal: getter(), getter }; return valEq(_watched[key].prevVal, getter()) ? 0 : 1; }',
'    function after(ticks, name, cb) { _afterTasks.push({ rem: Math.max(1, forCount(ticks)), name: disp(name), cb, cancelled: false }); }',
'    function cancel(name) {',
'        if (name === null) { _afterTasks.forEach(t => t.cancelled = true); _afterTasks = []; return; }',
'        const target = disp(name); _afterTasks = _afterTasks.filter(t => { if (t.name === target) { t.cancelled = true; return false; } return true; });',
'    }',
'    function tick() {',
'        _lastTickTime = _now();',
        includeGameSubsystems ? '        _keyState.down.clear(); _keyState.up.clear(); _keyState.mw = 0;\n        if (_keyState.wheels.size > 0) { _keyState.wheels.forEach(w => { _keyState.current.delete(w); _keyState.up.add(w); }); _keyState.wheels.clear(); }' : '',
'        for (const k of Object.keys(_watched)) _watched[k].prevVal = _watched[k].getter();',
'        const snap = _afterTasks.slice(); _afterTasks = []; const due = [];',
'        for (const t of snap) { if (t.cancelled) continue; if (--t.rem <= 0) due.push(t); else _afterTasks.push(t); }',
'        if (!due.length) return;',
        includeGameSubsystems ? '        if (_gameMode) return (async () => { for (const t of due) if (!t.cancelled) await t.cb(); })();' : '',
'        for (const t of due) if (!t.cancelled) t.cb();',
'    }',
'    function seed(v) { _rngSeed = v === null ? null : (toInt(v) | 0); }',
'    function nextRand() {',
'        if (_rngSeed === null) return Math.random();',
'        let t = (_rngSeed + 0x6D2B79F5) | 0; _rngSeed = t;',
'        t = Math.imul(t ^ (t >>> 15), t | 1); t = (t + Math.imul(t ^ (t >>> 7), t | 61)) | 0;',
'        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;',
'    }',
'    function save(k, v) {',
'        const ks = disp(k), vs = disp(v); _saveStore[ks] = vs;',
'        try { if (typeof localStorage !== "undefined") localStorage.setItem("casic_save_" + ks, vs); } catch (e) {}',
'    }',
'    function load(k) {',
'        const ks = disp(k); if (Object.prototype.hasOwnProperty.call(_saveStore, ks)) return _saveStore[ks];',
'        try { if (typeof localStorage !== "undefined") return localStorage.getItem("casic_save_" + ks) || ""; } catch (e) {}',
'        return "";',
'    }',
'    function exit() { throw _EXIT_SIGNAL; }',
        optionalHelpers.join('\n'),
'',
'    // --- 頻出組み込み関数ダイレクト実装 (_rt.f_*) ---',
'    function f_abs(v) {',
'        if (typeof v === "number") return Math.abs(v);',
'        const r = numRank(v);',
'        if (r === 2) { const b = toBig(v); return (b < 0n ? -b : b).toString() + "n"; }',
'        if (r === 3) return fmtFloat(Math.abs(toNum(v)));',
'        const res = Math.abs(toNum(v));',
'        return Number.isSafeInteger(res) ? res : String(res);',
'    }',
'    function f_not(v) { return truthy(v) ? 0 : 1; }',
'    function f_sqrt(v) { return fmtFloat(Math.sqrt(typeof v === "number" ? v : toNum(v))); }',
'    function _roundOp(mode, v, n2Raw) {',
'        const n1 = typeof v === "number" ? v : toNum(v);',
'        if (!Number.isFinite(n1)) return fmtFloat(n1);',
'        const n2 = (n2Raw !== undefined && n2Raw !== null && clean(n2Raw) !== "") ? toInt(n2Raw) : 0;',
'        if (n2 === 0) {',
'            const r0 = mode === "round" ? (n1 < 0 ? -Math.round(-n1) : Math.round(n1)) : Math[mode](n1);',
'            return Number.isSafeInteger(r0) ? r0 : String(r0);',
'        }',
'        const f = Math.pow(10, -n2), sc = Number((n1 * f).toPrecision(14));',
'        const r = mode === "round" ? (sc < 0 ? -Math.round(-sc) : Math.round(sc)) : Math[mode](sc);',
'        if (n2 > 0) { const ri = Math.round(r / f); return Number.isSafeInteger(ri) ? ri : String(ri); }',
'        return String(Number((r / f).toFixed(Math.min(20, -n2))));',
'    }',
'    function f_round(v, n2) { return _roundOp("round", v, n2); }',
'    function f_floor(v, n2) { return _roundOp("floor", v, n2); }',
'    function f_ceil(v, n2) { return _roundOp("ceil", v, n2); }',
'    function f_trunc(v, n2) { return _roundOp("trunc", v, n2); }',
'    function f_len(t) {',
'        if (Array.isArray(t)) return t.length;',
'        if (isDict(t)) return Object.keys(t).length;',
'        const s = disp(t);',
'        return hasSurrogate(s) ? Array.from(s).length : s.length;',
'    }',
'    function f_min(...args) {',
'        if (args.length === 2 && typeof args[0] === "number" && typeof args[1] === "number") {',
'            return args[0] <= args[1] ? args[0] : args[1];',
'        }',
'        const items = (args.length === 1 && Array.isArray(args[0])) ? args[0] : args;',
'        let best = null;',
'        for (let i = 0; i < items.length; i++) {',
'            const cur = items[i];',
'            if (!isNumLit(cur)) continue;',
'            if (best === null || cmpNumSort(cur, best) < 0) best = cur;',
'        }',
'        return best !== null ? best : 0;',
'    }',
'    function f_max(...args) {',
'        if (args.length === 2 && typeof args[0] === "number" && typeof args[1] === "number") {',
'            return args[0] >= args[1] ? args[0] : args[1];',
'        }',
'        const items = (args.length === 1 && Array.isArray(args[0])) ? args[0] : args;',
'        let best = null;',
'        for (let i = 0; i < items.length; i++) {',
'            const cur = items[i];',
'            if (!isNumLit(cur)) continue;',
'            if (best === null || cmpNumSort(cur, best) > 0) best = cur;',
'        }',
'        return best !== null ? best : 0;',
'    }',
'    function f_sum(...args) {',
'        const items = (args.length === 1 && Array.isArray(args[0])) ? args[0] : args;',
'        let acc = 0;',
'        for (let i = 0; i < items.length; i++) {',
'            const cur = items[i];',
'            if (typeof cur === "number" && typeof acc === "number" && Number.isSafeInteger(acc + cur)) {',
'                acc += cur; continue;',
'            }',
'            if (isNumLit(cur)) acc = numOp(acc, cur, "+");',
'        }',
'        return acc;',
'    }',
'    function f_clamp(v1, v2, v3) {',
'        if (typeof v1 === "number" && typeof v2 === "number" && typeof v3 === "number") {',
'            const lo = v2 <= v3 ? v2 : v3, hi = v2 <= v3 ? v3 : v2;',
'            return v1 < lo ? lo : (v1 > hi ? hi : v1);',
'        }',
'        const lo = cmpNumSort(v2, v3) <= 0 ? v2 : v3, hi = cmpNumSort(v2, v3) <= 0 ? v3 : v2;',
'        return cmpNumSort(v1, lo) < 0 ? lo : (cmpNumSort(v1, hi) > 0 ? hi : v1);',
'    }',
'    function f_find(t, nd) {',
'        if (Array.isArray(t)) { const i = t.findIndex(e => valEq(e, nd)); return i === -1 ? 0 : (i + 1); }',
'        const s = disp(t), sub = disp(nd), idx = s.indexOf(sub);',
'        if (idx === -1) return 0;',
'        return hasSurrogate(s) ? (Array.from(s.slice(0, idx)).length + 1) : (idx + 1);',
'    }',
'    function f_bs(aRaw, x, opRaw) {',
'        const a = Array.isArray(aRaw) ? aRaw : [], op = clean(opRaw || ">=");',
'        let lo = 0, hi = a.length;',
'        if (op === ">=" || op === "") { while (lo < hi) { const m = (lo + hi) >> 1; if (cmpNumSort(a[m], x) < 0) lo = m + 1; else hi = m; } return lo + 1; }',
'        if (op === ">") { while (lo < hi) { const m = (lo + hi) >> 1; if (cmpNumSort(a[m], x) <= 0) lo = m + 1; else hi = m; } return lo + 1; }',
'        if (op === "<=") { while (lo < hi) { const m = (lo + hi) >> 1; if (cmpNumSort(a[m], x) <= 0) lo = m + 1; else hi = m; } return lo; }',
'        if (op === "<") { while (lo < hi) { const m = (lo + hi) >> 1; if (cmpNumSort(a[m], x) < 0) lo = m + 1; else hi = m; } return lo; }',
'        return 0;',
'    }',
'    function f_ord(v) { const s = disp(v); return s.length ? s.codePointAt(0) : 0; }',
'    function f_chr(v) { return String.fromCodePoint(toInt(v)); }',
'    function f_str(v) { return disp(v); }',
'    function f_num(v) {',
'        if (typeof v === "number") return Math.trunc(v);',
'        if (numRank(v) === 3) return fmtFloat(toNum(v));',
'        const tr = Math.trunc(toNum(v));',
'        return Number.isSafeInteger(tr) ? tr : String(tr);',
'    }',
'    function f_big(v) { return toBig(v).toString() + "n"; }',
'    function f_if(cond, s1, s2) { return truthy(cond) ? (s1 ?? "") : (s2 ?? ""); }',
'',
'    // --- 組み込み関数ディスパッチ (_rt.fn) ---',
'    function fn(name, args) {',
'        if (name === "check") return readNextTok(args.length ? disp(args[0]) : null, false).token;',
'        if (name === "charcheck") return charin(args.length ? args[0] : 1, false);',
'        if (name === "allcheck") return allin();',
'        if (name === "abs") return f_abs(args[0]);',
'        if (name === "not") return f_not(args[0]);',
'        if (name === "sqrt") return f_sqrt(args[0]);',
'        if (name === "round" || name === "floor" || name === "ceil" || name === "trunc") return _roundOp(name, args[0], args[1]);',
'        if (name === "fix") {',
'            const n2 = Math.max(0, args.length >= 2 ? toInt(args[1]) : 0);',
'            let s = String(_roundOp("round", args[0], -n2));',
'            if (n2 > 0) { if (!s.includes(".")) s += "."; const pts = s.split("."); s = pts[0] + "." + (pts[1] || "").padEnd(n2, "0"); }',
'            return s;',
'        }',
'        if (name === "min") return f_min(...args);',
'        if (name === "max") return f_max(...args);',
'        if (name === "sum") return f_sum(...args);',
        needGcdLcm ? [
'        if (name === "gcd" || name === "lcm") {',
'            const items = (args.length === 1 && Array.isArray(args[0])) ? args[0] : args; if (!items.length) return 0;',
'            let hasBig = false; const list = items.map(x => { if (numRank(x) === 2) hasBig = true; return toBig(x); });',
'            let acc = list[0] < 0n ? -list[0] : list[0];',
'            for (let i = 1; i < list.length; i++) acc = name === "gcd" ? bigGcd(acc, list[i]) : bigLcm(acc, list[i]);',
'            if (hasBig) return acc.toString() + "n";',
'            const nr = Number(acc); return Number.isSafeInteger(nr) ? nr : acc.toString();',
'        }'
        ].join('\n') : '',
        needBase ? [
'        if (name === "base") {',
'            const rf = args.length >= 3 ? toInt(args[1]) : 10, rt = toInt(args[args.length >= 3 ? 2 : 1]);',
'            let s = clean(disp(args[0])).toUpperCase(), neg = false;',
'            if (s.startsWith("-")) { neg = true; s = s.slice(1); } else if (s.startsWith("+")) s = s.slice(1);',
'            const digs = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ"; let v = 0n;',
'            for (const c of s) v = v * BigInt(rf) + BigInt(digs.indexOf(c));',
'            if (v === 0n) return "0";',
'            let o = ""; while (v > 0n) { o = digs[Number(v % BigInt(rt))] + o; v /= BigInt(rt); }',
'            return neg ? ("-" + o) : o;',
'        }'
        ].join('\n') : '',
'        if (name === "clamp") return f_clamp(args[0], args[1], args[2]);',
'        if (name === "dist") {',
'            const x1 = toNum(args[0]), y1 = toNum(args[1]), x2 = args.length >= 3 ? toNum(args[2]) : 0, y2 = args.length >= 4 ? toNum(args[3]) : 0;',
'            return String(Number(Math.hypot(x2 - x1, y2 - y1).toPrecision(15)));',
'        }',
'        if (name === "sin" || name === "cos" || name === "tan" || name === "dx" || name === "dy") {',
'            const mode = name === "dx" ? "sin" : (name === "dy" ? "cos" : name);',
'            const deg = toNum(args[0]), n360 = ((deg % 360) + 360) % 360, n180 = ((deg % 180) + 180) % 180;',
'            if (mode === "sin") { if (n180 === 0) return 0; if (n360 === 90) return 1; if (n360 === 270) return -1; }',
'            if (mode === "cos") { if (n360 === 0) return 1; if (n360 === 180) return -1; if (n360 === 90 || n360 === 270) return 0; }',
'            if (mode === "tan") { if (n180 === 0) return 0; if (n180 === 45) return 1; if (n180 === 135) return -1; if (n180 === 90) return "inf"; }',
'            const v = Number(Math[mode](deg * Math.PI / 180).toPrecision(15));',
'            return Object.is(v, -0) ? 0 : String(v);',
'        }',
'        if (name === "atan2") return String(Number((Math.atan2(toNum(args[1]), toNum(args[0])) * 180 / Math.PI).toPrecision(15)));',
'        if (name === "angle") {',
'            const dx = args.length >= 4 ? (toNum(args[2]) - toNum(args[0])) : toNum(args[0]);',
'            const dy = args.length >= 4 ? (toNum(args[3]) - toNum(args[1])) : toNum(args[1]);',
'            return String(Number((Math.atan2(dx, dy) * 180 / Math.PI).toPrecision(15)));',
'        }',
'        if (name === "band" || name === "bor" || name === "bxor") {',
'            const ib = numRank(args[0]) === 2 || numRank(args[1]) === 2;',
'            const b1 = toBig(args[0]), b2 = toBig(args[1]);',
'            const r = name === "band" ? (b1 & b2) : (name === "bor" ? (b1 | b2) : (b1 ^ b2));',
'            if (ib) return r.toString() + "n";',
'            const nr = Number(r); return Number.isSafeInteger(nr) ? nr : r.toString();',
'        }',
'        if (name === "bnot") {',
'            const ib = numRank(args[0]) === 2, r = ~toBig(args[0]);',
'            if (ib) return r.toString() + "n";',
'            const nr = Number(r); return Number.isSafeInteger(nr) ? nr : r.toString();',
'        }',
'        if (name === "rand"' + (needHrand ? ' || name === "hrand"' : '') + ') {',
        needHrand
            ? '            const isH = name === "hrand", r = isH ? _hrand01(args.length ? disp(args[0]) : "") : nextRand();\n            const rest = isH ? args.slice(1) : args;'
            : '            const r = nextRand(), rest = args;',
'            if (!rest.length) return r < 0.5 ? 0 : 1;',
'            if (rest.length === 1) {',
'                if (Array.isArray(rest[0])) return rest[0].length ? rest[0][Math.floor(r * rest[0].length)] : "";',
'                const n = toInt(rest[0]); return n < 1 ? 0 : (Math.floor(r * n) + 1);',
'            }',
'            const n1 = toInt(rest[0]), n2 = toInt(rest[1]), lo = Math.min(n1, n2), hi = Math.max(n1, n2);',
'            return Math.floor(r * (hi - lo + 1)) + lo;',
'        }',
'        if (name === "rand."' + (needHrand ? ' || name === "hrand."' : '') + ') {',
        needHrand
            ? '            const isH = name === "hrand.", r = isH ? _hrand01(args.length ? disp(args[0]) : "") : nextRand();\n            const rest = isH ? args.slice(1) : args;'
            : '            const r = nextRand(), rest = args;',
'            if (!rest.length) return fmtFloat(r);',
'            if (rest.length === 1) return fmtFloat(r * toNum(rest[0]));',
'            const n1 = toNum(rest[0]), n2 = toNum(rest[1]); return fmtFloat(n1 + r * (n2 - n1));',
'        }',
        needHash64 ? '        if (name === "hash") return _hash64(args.length ? disp(args[0]) : "").toString();' : '',
        needMd5 ? '        if (name === "md5") return _md5(args.length ? disp(args[0]) : "");' : '',
        needSha256 ? '        if (name === "sha256") return _sha256(args.length ? disp(args[0]) : "");' : '',
'        if (name === "big") return f_big(args[0]);',
'        if (name === "num") return f_num(args[0]);',
'        if (name === "str") return f_str(args[0]);',
'        if (name === "chr") return f_chr(args[0]);',
'        if (name === "ord") return f_ord(args[0]);',
'        if (name === "uni") {',
'            const s = disp(args[0]), ch = hasSurrogate(s) ? Array.from(s) : s;',
'            if (ch.length === 1) return s.codePointAt(0);',
'            if (isIntStr(s)) return String.fromCodePoint(toInt(s));',
'            return (Array.isArray(ch) ? ch : s.split("")).map(c => c.codePointAt(0));',
'        }',
'        if (name === "len") return f_len(args[0]);',
'        if (name === "rev") {',
'            const t = args[0];',
'            if (Array.isArray(t)) return t.slice().reverse();',
'            const s = disp(t);',
'            return (hasSurrogate(s) ? Array.from(s) : s.split("")).reverse().join("");',
'        }',
'        if (name === "sort") {',
'            const t = args[0];',
'            if (Array.isArray(t)) return t.slice().sort(cmpNumSort);',
'            const s = disp(t);',
'            return (hasSurrogate(s) ? Array.from(s) : s.split("")).sort().join("");',
'        }',
'        if (name === "dsort") {',
'            const t = args[0];',
'            if (Array.isArray(t)) return t.slice().sort(cmpDictSort);',
'            const s = disp(t);',
'            return (hasSurrogate(s) ? Array.from(s) : s.split("")).sort().join("");',
'        }',
'        if (name === "find") return f_find(args[0], args[1]);',
'        if (name === "count") {',
'            const t = args[0];',
'            if (args.length === 1) {',
'                const fq = {};',
'                if (Array.isArray(t)) { for (let i = 0; i < t.length; i++) { const k = disp(t[i]); fq[k] = (Number(fq[k] || 0) + 1); } return fq; }',
'                if (isDict(t)) { const vals = Object.values(t); for (let i = 0; i < vals.length; i++) { const k = disp(vals[i]); fq[k] = (Number(fq[k] || 0) + 1); } return fq; }',
'                const s = disp(t);',
'                if (!hasSurrogate(s)) { for (let i = 0; i < s.length; i++) { const k = s[i]; fq[k] = (Number(fq[k] || 0) + 1); } return fq; }',
'                for (const k of Array.from(s)) fq[k] = (Number(fq[k] || 0) + 1);',
'                return fq;',
'            }',
'            const nd = args[1];',
'            if (Array.isArray(t)) return t.filter(e => valEq(e, nd)).length;',
'            if (isDict(t)) return Object.values(t).filter(e => valEq(e, nd)).length;',
'            const s = disp(t), sub = disp(nd); return sub === "" ? 0 : (s.split(sub).length - 1);',
'        }',
'        if (name === "replace") {',
'            const t = args[0], s1 = args[1], s2 = args.length >= 3 ? args[2] : "";',
'            return Array.isArray(t) ? t.map(e => valEq(e, s1) ? s2 : e) : disp(t).split(disp(s1)).join(disp(s2));',
'        }',
'        if (name === "split") {',
'            const s1 = disp(args[0]), s2 = args.length >= 2 ? disp(args[1]) : " ";',
'            const raw = s1.split(s2), flt = raw.filter(x => x !== "");',
'            if (args.length <= 2) return flt;',
'            const idx = toInt(args[2]);',
'            return (idx >= 1 && idx <= flt.length) ? flt[idx - 1] : ((idx >= 1 && idx <= raw.length) ? raw[idx - 1] : "");',
'        }',
'        if (name === "rep") return disp(args[0]).repeat(Math.max(0, args.length >= 2 ? toInt(args[1]) : 0));',
'        if (name === "trim") return clean(disp(args[0]).replace(/^[\\r\\n]+|[\\r\\n]+$/g, ""));',
'        if (name === "upper") return disp(args[0]).toUpperCase();',
'        if (name === "lower") return disp(args[0]).toLowerCase();',
'        if (name === "regex") { const m = disp(args[0]).match(new RegExp(disp(args[1]))); return m ? m[0] : ""; }',
'        if (name === "if") return f_if(args[0], args[1], args[2]);',
        needSqueeze ? [
'        if (name === "squeeze") {',
'            const s1 = disp(args[0]); if (args.length < 2) return s1;',
'            if (args.length === 2) { const s3 = disp(args[1]); return s1.replace(/[ \\t\\u3000\\r\\n]+/g, s3); }',
'            const s2 = disp(args[1]), s3 = disp(args[2]); if (!s2) return s1;',
'            let out = "", i = 0; while (i < s1.length) { if (s1.startsWith(s2, i)) { out += s3; while (s1.startsWith(s2, i)) i += s2.length; } else out += s1[i++]; } return out;',
'        }'
        ].join('\n') : '',
        needBetween ? [
'        if (name === "between_get") {',
'            if (args.length < 3) return ""; const s1 = disp(args[0]), s2 = disp(args[1]), s3 = disp(args[2]), n = args.length >= 4 && clean(args[3]) !== "" ? toInt(args[3]) : 1;',
'            const pairs = _betweenPairs(s1, s2, s3); if (!pairs.length || n === 0) return "";',
'            if (n > 0) { pairs.sort((a, b) => a.openStart - b.openStart); return n <= pairs.length ? s1.slice(pairs[n - 1].openEnd, pairs[n - 1].closeStart) : ""; }',
'            pairs.sort((a, b) => b.closeStart - a.closeStart); const idx = Math.abs(n) - 1; return idx < pairs.length ? s1.slice(pairs[idx].openEnd, pairs[idx].closeStart) : "";',
'        }',
'        if (name === "between_replace") {',
'            if (args.length < 3) return disp(args[0]); const s1 = disp(args[0]), s2 = disp(args[1]), s3 = disp(args[2]), s4 = args.length >= 4 ? disp(args[3]) : "";',
'            if (!s2 || !s3) return s1; let out = "", pos = 0;',
'            while (pos < s1.length) { const oi = s1.indexOf(s2, pos); if (oi === -1) { out += s1.slice(pos); break; } const ci = s1.indexOf(s3, oi + s2.length); if (ci === -1) { out += s1.slice(pos); break; } out += s1.slice(pos, oi + s2.length) + s4 + s3; pos = ci + s3.length; }',
'            return out;',
'        }',
'        if (name === "between_list") {',
'            if (args.length < 3) return []; const s1 = disp(args[0]), s2 = disp(args[1]), s3 = disp(args[2]), n = args.length >= 4 && clean(args[3]) !== "" ? toInt(args[3]) : 1;',
'            const pairs = _betweenPairs(s1, s2, s3); if (!pairs.length || n === 0) return [];',
'            if (s2 === s3) return (n === 1 || n === -1) ? pairs.map(p => s1.slice(p.openEnd, p.closeStart)) : [];',
'            pairs.sort((a, b) => a.openStart - b.openStart);',
'            for (let j = 0; j < pairs.length; j++) { for (let k = j - 1; k >= 0; k--) if (pairs[k].openStart < pairs[j].openStart && pairs[k].closeEnd >= pairs[j].closeEnd) { pairs[j].parent = pairs[k]; pairs[k].children.push(pairs[j]); break; } }',
'            for (const p of pairs) p.outerD = p.parent ? p.parent.outerD + 1 : 1;',
'            const compIn = (nd) => { nd.innerD = nd.children.length ? Math.max(...nd.children.map(compIn)) + 1 : 1; return nd.innerD; };',
'            for (const p of pairs) if (!p.parent) compIn(p);',
'            const td = Math.abs(n); return pairs.filter(p => (n > 0 ? p.innerD : p.outerD) === td).map(p => s1.slice(p.openEnd, p.closeStart));',
'        }'
        ].join('\n') : '',
        needUnescape ? [
'        if (name === "unescape") {',
'            let r = disp(args[0]), tp = args.length >= 2 ? clean(disp(args[1])).toLowerCase() : "all";',
'            if (tp === "all" || tp === "unicode") { r = r.replace(/\\\\u\\{([0-9a-fA-F]+)\\}/g, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/\\\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))); }',
'            if (tp === "all" || tp === "html") { const m = { amp:"&", lt:"<", gt:">", quot:"\\"", apos:"\'", nbsp:" ", omega:"ω" }; r = r.replace(/&(#?[a-zA-Z0-9]+);/g, (f, e) => e.startsWith("#x") || e.startsWith("#X") ? String.fromCodePoint(parseInt(e.slice(2), 16)) : (e.startsWith("#") ? String.fromCodePoint(parseInt(e.slice(1), 10)) : (m[e] || f))); }',
'            if (tp === "all" || tp === "url") { r = r.replace(/(?:%[0-9a-fA-F]{2})+/g, (s) => { try { return decodeURIComponent(s); } catch (e) { return s; } }); }',
'            return r;',
'        }'
        ].join('\n') : '',
        needBase64 ? '        if (name === "base64") { const s = disp(args[0]); try { return typeof Buffer !== "undefined" ? Buffer.from(s, "utf8").toString("base64") : btoa(unescape(encodeURIComponent(s))); } catch (e) { return ""; } }' : '',
        needUnbase64 ? '        if (name === "unbase64") { const s = disp(args[0]); try { return typeof Buffer !== "undefined" ? Buffer.from(s, "base64").toString("utf8") : decodeURIComponent(escape(atob(s))); } catch (e) { return ""; } }' : '',
        needAt ? [
'        if (name === "at") {',
'            if (args.length < 2) return ""; let cur = args[0];',
'            for (let i = 1; i < args.length; i++) {',
'                if (typeof cur === "string") { const cs = clean(cur); if (cs.startsWith("{")) cur = parseJsonOrEmpty(cs); else if (cs.startsWith("[")) cur = toArray(cs); }',
'                if (Array.isArray(cur)) { const idx = toInt(args[i]); if (idx < 1 || idx > cur.length) return ""; cur = cur[idx - 1]; }',
'                else if (isDict(cur)) { const k = disp(args[i]); if (!Object.prototype.hasOwnProperty.call(cur, k)) return ""; cur = cur[k]; }',
'                else return "";',
'            }',
'            return toVarStr(cur);',
'        }'
        ].join('\n') : '',
'        if (name === "join") {',
'            if (!Array.isArray(args[0])) return disp(args[0]);',
'            return args.length === 1 ? fmtArr(args[0]) : args[0].map(disp).join(disp(args[1]));',
'        }',
'        if (name === "grid") {',
'            const fill = toVarStr(args[0]), dims = args.slice(1).map(d => Math.max(0, toInt(d)));',
'            const mk = (dp) => Array.from({ length: dims[dp] }, () => dp === dims.length - 1 ? fill : mk(dp + 1));',
'            return mk(0);',
'        }',
'        if (name === "flat") { const out = [], rec = (a) => { for (const x of a) Array.isArray(x) ? rec(x) : out.push(x); }; rec(Array.isArray(args[0]) ? args[0] : [args[0]]); return out; }',
'        if (name === "uniq") {',
'            const a = Array.isArray(args[0]) ? args[0] : [args[0]];',
'            return _uniqArr(a);',
'        }',
'        if (name === "bs") return f_bs(args[0], args[1], args[2]);',
'        if (name === "has") return Object.prototype.hasOwnProperty.call(toDict(args[0]), disp(args[1])) ? 1 : 0;',
        includeGameSubsystems
            ? '        if (name === "keys") {\n            if (!args.length) { const a = []; _keyState.current.forEach(k => { if (!_MOUSE_KEYS.has(k) || _gameMode) a.push(k); }); return a; }\n            return Object.keys(toDict(args[0]));\n        }'
            : '        if (name === "keys") return args.length ? Object.keys(toDict(args[0])) : [];',
'        if (name === "json") return fmtJson(toDict(args[0]));',
        includeGameSubsystems ? [
'        if (name === "g_shape") return { x:0, y:0, w:60, h:60, color:"#000000", r:0, rot:0, fill:1, frame:5, alpha:1 };',
'        if (name === "g_image") return { x:0, y:0, w:"", h:"", rot:0, cx:"", cy:"", flipx:0, flipy:0, alpha:1, clip:"", hue:0 };',
'        if (name === "g_text") return { x:0, y:0, w:300, h:"", rot:0, color:"#000000", font:"", size:30, align:"left", valign:"up", alpha:1 };',
'        if (name === "a_sound") return { vol:1, loop:0, pitch:1, pan:0, start:0, end:"" };',
'        if (name === "key") return _matchKey(_keyState.current, args[0]) ? 1 : 0;',
'        if (name === "key_down") return _matchKey(_keyState.down, args[0]) ? 1 : 0;',
'        if (name === "key_up") return _matchKey(_keyState.up, args[0]) ? 1 : 0;',
'        if (name === "g_color") {',
'            const ctx = _ensureCanvas(); if (!ctx) return "#ffffff";',
'            const cx = toInt(args[0] ?? 0), cy = _gfx.h - 1 - toInt(args[1] ?? 0);',
'            if (cx < 0 || cx >= _gfx.w || cy < 0 || cy >= _gfx.h) return "#ffffff";',
'            const p = ctx.getImageData(cx, cy, 1, 1).data;',
'            return "#" + [p[0], p[1], p[2]].map(v => v.toString(16).padStart(2, "0")).join("");',
'        }',
'        if (name === "fps") { const n = _now(); if (_lastFrameTime === null) { _lastFrameTime = n; return 0; } const d = n - _lastFrameTime; return d <= 0 ? 0 : String(Number((1000 / d).toPrecision(15))); }'
        ].join('\n') : '',
'        if (name === "tps") { const n = _now(); if (_lastTickTime === null) return 0; const d = n - _lastTickTime; return d <= 0 ? 0 : String(Number((1000 / d).toPrecision(15))); }',
'        if (name === "file") { const k = clean(disp(args[0])).toLowerCase(); return _FILES[k] || ""; }',
'        if (name === "load") return load(args[0]);',
'        return "";',
'    }',
'',
'    return {',
'        truthy, toInt, forCount, disp, toVarStr, toDict, toArray, parseJsonOrEmpty,',
'        a1, arrClone, arrSlice, arrGet, arrPush, arrConcat, arrSetOp,',
'        dictGet, dictSetOp, dictMerge, numOp, relOp, relChain, eqOp, strSlice,',
'        inVar, inArrays, charin, allin, resetin, filein, out, flushOutput,',
'        cmdSortStr, cmdSortArrays, cmdPush, cmdReplaceArrAt, cmdReplaceArrRange,',
'        cmdDelArrRange, cmdDelArrVal, cmdUniq, cmdRename,',
        includeGameSubsystems
            ? '        game, isGameMode, getSysVar, wait, frame, stop, fetchCmd,\n        g_size, g_smooth, g_clear, g_line, g_poly, g_rect, g_circle, g_image, g_text, a_play, a_stop,'
            : '',
'        f_abs, f_not, f_sqrt, f_round, f_floor, f_ceil, f_trunc,',
'        f_min, f_max, f_sum, f_len, f_clamp, f_find, f_bs,',
'        f_ord, f_chr, f_str, f_num, f_big, f_if,',
'        watch, prev, changed, after, cancel, tick, seed, save, load, exit, fn,',
'        _EXIT_SIGNAL',
'    };',
'})();'
    ];

    return headerLines
        .concat(gameSubsystemLines)
        .concat(coreLines)
        .concat(gameControlLines)
        .concat(tickAndBuiltinLines)
        .filter(function(line) { return line !== ''; })
        .join('\n');
}

// ==========================================
// 7. スタンドアロン HTML ドキュメント生成 & UI操作
// ==========================================

function buildStandaloneHtmlDocument(jsCode) {
    return [
'<!DOCTYPE html>',
'<html lang="ja">',
'<head>',
'    <meta charset="UTF-8">',
'    <meta name="viewport" content="width=device-width, initial-scale=1.0">',
'    <title>CASIC App</title>',
'    <link rel="preconnect" href="https://fonts.googleapis.com">',
'    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>',
'    <link href="https://fonts.googleapis.com/css2?family=DotGothic16&family=Zen+Maru+Gothic:wght@400;700&display=swap" rel="stylesheet">',
'    <style>',
'        * { box-sizing: border-box; }',
'        body {',
'            margin: 0;',
'            padding: 0;',
'            background-color: #1e1e1e;',
'            color: #d4d4d4;',
'            font-family: Menlo, Monaco, Consolas, "Courier New", monospace;',
'            width: 100vw;',
'            height: 100vh;',
'            display: flex;',
'            flex-direction: column;',
'            align-items: center;',
'            justify-content: center;',
'            overflow: hidden;',
'        }',
'        #canvas-stage {',
'            flex: 1;',
'            width: 100%;',
'            min-height: 0;',
'            display: flex;',
'            align-items: center;',
'            justify-content: center;',
'            padding: 8px;',
'        }',
'        canvas#casic-main-canvas {',
'            background-color: #ffffff;',
'            display: block;',
'            image-rendering: pixelated;',
'            box-shadow: 0 6px 24px rgba(0, 0, 0, 0.6);',
'        }',
'        pre#casic-stdout-box {',
'            display: none;',
'            width: 100%;',
'            max-height: 30vh;',
'            margin: 0;',
'            padding: 10px 14px;',
'            background-color: #141414;',
'            border-top: 1px solid #3c3c3c;',
'            color: #d4d4d4;',
'            font-size: 14px;',
'            line-height: 1.45;',
'            white-space: pre-wrap;',
'            word-break: break-all;',
'            overflow-y: auto;',
'        }',
'    </style>',
'</head>',
'<body>',
'    <div id="canvas-stage">',
'        <canvas id="casic-main-canvas" width="480" height="360"></canvas>',
'    </div>',
'    <pre id="casic-stdout-box"></pre>',
'    <script>',
'    window._fitCasicCanvas = function() {',
'        const c = document.getElementById("casic-main-canvas");',
'        const stage = document.getElementById("canvas-stage");',
'        if (!c || !stage) return;',
'        const availW = Math.max(1, stage.clientWidth - 16);',
'        const availH = Math.max(1, stage.clientHeight - 16);',
'        const cW = Math.max(1, c.width || 480);',
'        const cH = Math.max(1, c.height || 360);',
'        const scale = Math.min(availW / cW, availH / cH);',
'        c.style.width = Math.max(1, Math.floor(cW * scale)) + "px";',
'        c.style.height = Math.max(1, Math.floor(cH * scale)) + "px";',
'    };',
'    window.addEventListener("resize", window._fitCasicCanvas);',
'    window.addEventListener("DOMContentLoaded", window._fitCasicCanvas);',
'',
jsCode,
'    <\/script>',
'</body>',
'</html>'
    ].join('\n');
}

function transpileCasicToJs(includeRuntime, exportAsHtml) {
    const funcCodeEl = document.getElementById('func-code');
    const mainCodeEl = document.getElementById('code');
    const inputEl = document.getElementById('input-data');

    const funcRaw = funcCodeEl ? String(funcCodeEl.value).split('\r\n').join('\n') : '';
    const mainRaw = mainCodeEl ? String(mainCodeEl.value).split('\r\n').join('\n') : '';
    const combinedLines = (funcRaw.trim() !== '' ? (funcRaw + '\n' + mainRaw) : mainRaw).split('\n');

    const ctx = {
        inFunction: false,
        isAsyncMode: false,
        needsGameRuntime: false,
        usedBuiltins: new Set(),
        paramSet: null,
        localVars: new Set(),
        localArrays: new Set(),
        localDicts: new Set(),
        globalVars: new Set(),
        globalArrays: new Set(),
        globalDicts: new Set(),
        userFunctions: new Set(),
        transpiledFunctions: [],
        loopCounter: 1,
        labelCounter: 1,
        inlineLoopStack: [],
        cfStructure: null
    };

    const cfStructure = buildControlFlowStructure(combinedLines, 1, false);
    ctx.cfStructure = cfStructure;
    preScanSymbolsForTranspile(combinedLines, cfStructure, ctx);

    const mainBodyCode = transpileBlockRangeToJs(combinedLines, 0, combinedLines.length - 1, cfStructure, '        ', ctx);

    const declLines = [];
    if (ctx.globalVars.size > 0) {
        const vList = Array.from(ctx.globalVars)
            .map(function(v) { return '_v_' + v + ' = ""'; });
        if (vList.length > 0) declLines.push('let ' + vList.join(', ') + ';');
    }
    if (ctx.globalArrays.size > 0) {
        const aList = Array.from(ctx.globalArrays)
            .map(function(a) { return '_a_' + a + ' = []'; });
        if (aList.length > 0) declLines.push('let ' + aList.join(', ') + ';');
    }
    if (ctx.globalDicts.size > 0) {
        const dList = Array.from(ctx.globalDicts)
            .map(function(d) { return '_d_' + d + ' = {}'; });
        if (dList.length > 0) declLines.push('let ' + dList.join(', ') + ';');
    }

    const sections = [];
    const shouldIncludeRt = includeRuntime || exportAsHtml;
    const shouldIncludeGame = ctx.needsGameRuntime || exportAsHtml;

    if (shouldIncludeRt) {
        const importedTextsMap = {};
        if (typeof casicAssets !== 'undefined' && casicAssets.texts) {
            Object.keys(casicAssets.texts).forEach(function(k) {
                const entry = casicAssets.texts[k];
                importedTextsMap[entry.key] = entry.content;
                if (entry.noExtKey) importedTextsMap[entry.noExtKey] = entry.content;
            });
        }
        const initIn = inputEl ? String(inputEl.value).split('\r\n').join('\n') : '';
        sections.push(buildStandaloneRuntimeJsCode(initIn, importedTextsMap, shouldIncludeGame, ctx.usedBuiltins));
    }

    const modeComment = ctx.isAsyncMode ? 'Async Mode' : 'Sync Mode';
    const rtComment = shouldIncludeGame ? 'Full Game/Gfx Runtime' : 'Slim AtCoder Runtime';
    sections.push('// ==========================================');
    sections.push('// Transpiled CASIC Code [' + modeComment + ' / ' + rtComment + ']');
    sections.push('// ==========================================');

    if (declLines.length > 0) {
        sections.push(declLines.join('\n'));
    }

    if (ctx.transpiledFunctions.length > 0) {
        sections.push(ctx.transpiledFunctions.join('\n\n'));
    }

    const asyncKw = ctx.isAsyncMode ? 'async ' : '';
    sections.push([
        asyncKw + 'function _casic_main() {',
        '    try {',
        mainBodyCode || '        // (コードなし)',
        '    } catch (_e) {',
        '        if (!_e || !_e.__casicExit) throw _e;',
        '    } finally {',
        '        _rt.flushOutput();',
        '    }',
        '}',
        '_casic_main();'
    ].join('\n'));

    const rawJsCode = sections.join('\n\n');
    const finalCode = exportAsHtml ? buildStandaloneHtmlDocument(rawJsCode) : rawJsCode;

    return {
        code: finalCode,
        isAsyncMode: ctx.isAsyncMode,
        needsGameRuntime: shouldIncludeGame,
        isHtml: Boolean(exportAsHtml)
    };
}

function refreshTranspiledJsUI() {
    const outEl = document.getElementById('js-transpile-output');
    const chkRtEl = document.getElementById('js-include-runtime');
    const chkHtmlEl = document.getElementById('js-export-html');
    const dlBtn = document.getElementById('btn-download-transpiled');
    const statusEl = document.getElementById('js-transpile-status');
    if (!outEl) return;

    try {
        const exportHtml = chkHtmlEl ? chkHtmlEl.checked : false;
        if (chkRtEl) {
            if (exportHtml) {
                chkRtEl.checked = true;
                chkRtEl.disabled = true;
            } else {
                chkRtEl.disabled = false;
            }
        }
        if (dlBtn) {
            dlBtn.textContent = exportHtml ? '💾 .html保存' : '💾 .js保存';
        }

        const includeRuntime = chkRtEl ? chkRtEl.checked : true;
        const res = transpileCasicToJs(includeRuntime, exportHtml);
        outEl.value = res.code;
        if (statusEl) {
            statusEl.style.color = '#4ec9b0';
            const fmtBadge = res.isHtml ? 'HTML単体' : (res.needsGameRuntime ? 'フルJS' : '軽量JS');
            const modeBadge = res.isAsyncMode ? '非同期(async)' : '同期(sync)';
            statusEl.textContent = '✓ 変換完了 [' + fmtBadge + ' / ' + modeBadge + ' / ' + res.code.split('\n').length + '行]';
        }
    } catch (e) {
        outEl.value = '// [トランスコンパイル エラー]\n// ' + e.message;
        if (statusEl) {
            statusEl.style.color = '#ff6b6b';
            statusEl.textContent = '⚠ エラー: ' + e.message;
        }
    }
}

function copyTranspiledJs() {
    const outEl = document.getElementById('js-transpile-output');
    const statusEl = document.getElementById('js-transpile-status');
    if (!outEl) return;

    if (typeof copyTextToClipboard === 'function') {
        copyTextToClipboard(outEl.value, window, function() {
            if (statusEl) {
                statusEl.style.color = '#4ec9b0';
                statusEl.textContent = '✓ クリップボードにコピーしました！';
            }
        });
    } else if (navigator.clipboard) {
        navigator.clipboard.writeText(outEl.value);
        if (statusEl) statusEl.textContent = '✓ クリップボードにコピーしました！';
    }
}

function downloadTranspiledJs() {
    const outEl = document.getElementById('js-transpile-output');
    const chkHtmlEl = document.getElementById('js-export-html');
    if (!outEl) return;
    const isHtml = chkHtmlEl ? chkHtmlEl.checked : false;
    const mimeType = isHtml ? 'text/html;charset=utf-8' : 'text/javascript;charset=utf-8';
    const fileName = isHtml ? 'casic-app.html' : 'casic-program.js';

    const blob = new Blob([outEl.value], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}