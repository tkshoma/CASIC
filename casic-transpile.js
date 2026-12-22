// ==========================================
// CASIC -> JavaScript / HTML / ZIP トランスコンパイラ本体 (casic-transpile.js)
// ※ ランタイムは casic-transpile-runtime.js、最適化解析は casic-transpile-opt.js に分離
// ==========================================

let currentTranspileFormat = 'js'; // 'html' | 'js' | 'zip'

function setTranspileExportFormat(fmt) {
    if (fmt !== 'html' && fmt !== 'js' && fmt !== 'zip') return;
    currentTranspileFormat = fmt;

    const fmts = ['html', 'js', 'zip'];
    for (let i = 0; i < fmts.length; i++) {
        const btn = document.getElementById('js-fmt-' + fmts[i]);
        if (btn) {
            if (fmts[i] === fmt) btn.classList.add('active');
            else btn.classList.remove('active');
        }
    }
    refreshTranspiledJsUI();
}

// ==========================================
// 1. 識別子変換・スコープ追跡・シンボル収集
// ==========================================

const GAME_SYS_VARS = new Set(['mouse_x', 'mouse_y', 'mouse_wheel']);
const GRAPHICS_AUDIO_CMDS = new Set([
    'g_size', 'g_smooth', 'g_clear', 'g_line', 'g_poly',
    'g_rect', 'g_circle', 'g_image', 'g_text', 'a_play', 'a_stop'
]);
const GAME_GFX_FUNCS = new Set([
    'g_shape', 'g_image', 'g_text', 'a_sound', 'g_color', 'g_hit',
    'key', 'key_down', 'key_up', 'fps'
]);

const DIRECT_BUILTIN_FUNCS = new Set([
    'abs', 'not', 'sqrt', 'round', 'floor', 'ceil', 'trunc',
    'min', 'max', 'sum', 'len', 'clamp', 'find', 'bs',
    'log', 'log2', 'log10', 'pow',
    'bit', 'comb', 'next_comb',
    'ord', 'chr', 'str', 'num', 'big', 'quad', 'if'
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

function recordScopeUse(scopeMap, key, ctx) {
    if (!ctx || !ctx.trackScopes || !scopeMap || !ctx.currentScopeId) return;
    if (!scopeMap[key]) scopeMap[key] = new Set();
    scopeMap[key].add(ctx.currentScopeId);
}

function recordEmittedFuncCall(resolvedKey, ctx) {
    if (!ctx || !ctx.trackScopes || !ctx.emittedFuncCalls || !ctx.currentScopeId) return;
    if (!ctx.emittedFuncCalls[ctx.currentScopeId]) {
        ctx.emittedFuncCalls[ctx.currentScopeId] = new Set();
    }
    ctx.emittedFuncCalls[ctx.currentScopeId].add(resolvedKey);
}

function toJsVarName(rawName, ctx) {
    const key = normalizeCasicIdent(rawName);
    if (ctx && ctx.inFunction) {
        if (key.startsWith('_') || (ctx.paramSet && ctx.paramSet.has(key))) {
            ctx.localVars.add(key);
            return (ctx.inlineLocalPrefix || '_l_') + key;
        }
    }
    if (ctx) {
        ctx.globalVars.add(key);
        recordScopeUse(ctx.varScopes, key, ctx);
    }
    return '_v_' + key;
}

function toJsArrName(rawName, ctx) {
    const key = stripArraySuffix(rawName);
    if (ctx && ctx.inFunction && key.startsWith('_')) {
        ctx.localArrays.add(key);
        return '_la_' + key;
    }
    if (ctx) {
        ctx.globalArrays.add(key);
        recordScopeUse(ctx.arrScopes, key, ctx);
    }
    return '_a_' + key;
}

function toJsDictName(rawName, ctx) {
    const key = stripDictSuffix(rawName);
    if (ctx && ctx.inFunction && key.startsWith('_')) {
        ctx.localDicts.add(key);
        return '_ld_' + key;
    }
    if (ctx) {
        ctx.globalDicts.add(key);
        recordScopeUse(ctx.dictScopes, key, ctx);
    }
    return '_d_' + key;
}

function toJsFuncName(fullKey) {
    const key = normalizeCasicIdent(fullKey);
    return '_f_' + key.split('.').join('__');
}

function resolveTranspileUserFuncKey(rawCallKey, ctx) {
    const key = normalizeCasicIdent(rawCallKey);
    if (!key) return null;
    if (key.indexOf('.') !== -1) {
        return ctx.userFunctions.has(key) ? key : null;
    }
    const ns = ctx.currentNamespace || '';
    if (ns !== '') {
        const scoped = ns + '.' + key;
        if (ctx.userFunctions.has(scoped)) return scoped;
    }
    if (ctx.userFunctions.has(key)) return key;
    return null;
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

function detectVarUsageInCodeLine(line) {
    const s = stripLineComment(line);
    if (s.toLowerCase().indexOf('var') === -1) return false;
    let q = null;
    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === '"' || ch === "'") {
            if (q === null) q = ch;
            else if (q === ch) q = null;
            continue;
        }
        if (q !== null) continue;
        if (ch === '/' && isSlashStringStartInLine(s, i)) {
            if (s[i + 1] !== '=' && s[i + 1] !== '.') {
                i = findSlashStringEnd(s, i) - 1;
                continue;
            }
        }
        if ((ch === 'v' || ch === 'V') && s.slice(i, i + 3).toLowerCase() === 'var') {
            const prevOk = (i === 0 || !isIdentPartChar(s[i - 1]));
            if (prevOk) {
                let look = i + 3;
                while (look < s.length && isSpaceChar(s[look])) look++;
                if (s[look] === '(') return true;
            }
        }
    }
    return false;
}

function scanSingleStatementForSymbols(stmtRaw, ctx) {
    const stmt = cleanText(stmtRaw);
    if (!stmt) return;

    if (detectVarUsageInCodeLine(stmt)) {
        ctx.usesDynamicVar = true;
    }

    const cmdLen = readCommandWordLength(stmt);
    const rawCmd = cmdLen > 0 ? normalizeCasicIdent(stmt.slice(0, cmdLen)) : '';
    const normCmd = normalizeCommandName(rawCmd);
    const restAfterCmd = stmt.slice(cmdLen);
    const rest = cleanText(restAfterCmd);

    if (rawCmd === 'fun' && (stmt.length === 3 || isSpaceChar(stmt[3]))) {
        const parsedFun = parseFunHeader(rest);
        if (!parsedFun.error) {
            const fnKey = normalizeCasicIdent(parsedFun.funcName);
            const ns = ctx.currentNamespace || '';
            const fullKey = ns ? (ns + '.' + fnKey) : fnKey;
            if (!ctx.inFunction) {
                if (ctx.userFunctions.has(fullKey)) {
                    throw new Error('同一フォルダ内で関数名 "' + parsedFun.funcName + '" が重複しています');
                }
                ctx.userFunctions.add(fullKey);
            }
            const normParams = parsedFun.params.map(normalizeCasicIdent);
            if (parsedFun.inlineCode) {
                const tempFnCtx = {
                    inFunction: true,
                    currentNamespace: ns,
                    trackScopes: false,
                    isAsyncMode: ctx.isAsyncMode,
                    needsGameRuntime: ctx.needsGameRuntime,
                    usesDynamicVar: ctx.usesDynamicVar,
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
                if (tempFnCtx.needsGameRuntime) ctx.needsGameRuntime = true;
                if (tempFnCtx.usesDynamicVar) ctx.usesDynamicVar = true;
            }
        }
        return;
    }

    if (rawCmd === 'var' && rest.startsWith('(')) {
        ctx.usesDynamicVar = true;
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
        if (paren && paren.after) scanInlineCodeForSymbols(paren.after, ctx);
        return;
    }
    if (rawCmd === 'for') {
        const paren = extractParenHead(rest);
        if (paren) {
            const parts = splitTopLevelComma(paren.inside);
            if (parts.length === 2 && isValidVarIdentifier(parts[0])) {
                toJsVarName(parts[0], ctx);
            }
            if (paren.after) scanInlineCodeForSymbols(paren.after, ctx);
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
        if (isValidVarIdentifier(parsedC.targetStr)) toJsVarName(parsedC.targetStr, ctx);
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

function preScanSymbolsForTranspile(lines, cfStructure, ctx, functionsOnly = false) {
    let lIdx = 0;
    const ns = ctx.currentNamespace || '';
    const savedTrack = ctx.trackScopes;
    ctx.trackScopes = false;
    try {
        while (lIdx < lines.length) {
            const info = (cfStructure && cfStructure.lineInfos[lIdx]) ? cfStructure.lineInfos[lIdx] : classifyControlLine(lines[lIdx]);

            if (!ctx.inFunction && info.kind === 'fun_multi' && info.block) {
                const fnKey = normalizeCasicIdent(info.funcName || info.funcNameLower);
                const fullKey = ns ? (ns + '.' + fnKey) : fnKey;
                if (ctx.userFunctions.has(fullKey)) {
                    throw new Error('同一フォルダ内で関数名 "' + (info.funcName || fnKey) + '" が重複しています');
                }
                ctx.userFunctions.add(fullKey);
                const normParams = (info.params || []).map(normalizeCasicIdent);
                const fnBodyLines = lines.slice(lIdx + 1, info.block.endLine);
                const fnCf = buildControlFlowStructure(fnBodyLines, 1, false, ns, '');
                const tempFnCtx = {
                    inFunction: true,
                    currentNamespace: ns,
                    trackScopes: false,
                    isAsyncMode: ctx.isAsyncMode,
                    needsGameRuntime: ctx.needsGameRuntime,
                    usesDynamicVar: ctx.usesDynamicVar,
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
                preScanSymbolsForTranspile(fnBodyLines, fnCf, tempFnCtx, false);
                if (tempFnCtx.isAsyncMode) {
                    ctx.isAsyncMode = true;
                    ctx.needsGameRuntime = true;
                }
                if (tempFnCtx.needsGameRuntime) ctx.needsGameRuntime = true;
                if (tempFnCtx.usesDynamicVar) ctx.usesDynamicVar = true;
                lIdx = info.block.endLine + 1;
                continue;
            }

            if (functionsOnly) {
                if (info.kind === 'fun_single') scanInlineCodeForSymbols(lines[lIdx], ctx);
                lIdx++;
                continue;
            }

            scanInlineCodeForSymbols(lines[lIdx], ctx);
            lIdx++;
        }
    } finally {
        ctx.trackScopes = savedTrack;
    }
}

// ==========================================
// 2. 式のトークナイザ & 最適化JSコード生成パーサ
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
        if (p.startsWith('[') && p.endsWith(']')) return transpileArrayLiteralRaw(p, ctx);
        if (p.startsWith('{') && p.endsWith('}')) return '_rt.parseJsonOrEmpty(' + JSON.stringify(p) + ')';
        if (p.startsWith('$')) {
            const exprPart = cleanText(p.slice(1));
            return exprPart === '' ? '""' : transpileExpressionToJs(exprPart, ctx);
        }
        if ((p.startsWith('"') && p.endsWith('"')) || (p.startsWith("'") && p.endsWith("'"))) {
            if (p.length >= 2) return JSON.stringify(unescapeCasicString(p.slice(1, -1)));
        }
        if (p.startsWith('/')) return JSON.stringify(unescapeCasicString(p.slice(1)));
        const unesc = unescapeCasicString(p);
        return isCanonicalSafeIntLiteral(unesc) ? unesc : JSON.stringify(unesc);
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
        if (isSpaceChar(ch)) { i++; continue; }

        if (ch === '"' || ch === "'") {
            const q = ch;
            let end = i + 1;
            while (end < len && exprStr[end] !== q) end++;
            const rawStr = exprStr.slice(i + 1, end);
            tokens.push({
                type: 'STRING',
                value: unescapeCasicString(rawStr),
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
            tokens.push({ type: 'ARRAY_LITERAL_RAW', raw: exprStr.slice(i, end + 1) });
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
            tokens.push({ type: 'JSON_LITERAL', raw: exprStr.slice(i, end + 1) });
            i = end + 1;
            afterValue = true;
            continue;
        }

        if (ch === '/') {
            if (afterValue) {
                if (exprStr[i + 1] === '.') { tokens.push({ type: 'OP', value: '/.' }); i += 2; }
                else { tokens.push({ type: 'OP', value: '/' }); i += 1; }
                afterValue = false;
                continue;
            } else {
                const end = findSlashStringEnd(exprStr, i);
                const rawSlash = exprStr.slice(i + 1, end);
                tokens.push({
                    type: 'STRING',
                    value: unescapeCasicString(rawSlash),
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

        if (ch === '(' || ch === '[' || ch === '{') { tokens.push({ type: 'PUNC', value: ch }); i++; afterValue = false; continue; }
        if (ch === ')' || ch === ']' || ch === '}') { tokens.push({ type: 'PUNC', value: ch }); i++; afterValue = true; continue; }
        if (ch === ',' || ch === ';' || ch === ':') { tokens.push({ type: 'PUNC', value: ch }); i++; afterValue = false; continue; }

        const twoChars = exprStr.slice(i, i + 2);
        if (twoChars === '**') { tokens.push({ type: 'OP', value: '**' }); i += 2; afterValue = false; continue; }
        if (twoChars === CHAR_DIV_U + '.') { tokens.push({ type: 'OP', value: '/.' }); i += 2; afterValue = false; continue; }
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
            let suffix = '';
            if (!hasDot && (exprStr[end] === 'n' || exprStr[end] === 'N')) {
                suffix = 'n';
                end++;
            } else if (exprStr[end] === 'q' || exprStr[end] === 'Q') {
                suffix = 'q';
                end++;
            }
            const rawVal = exprStr.slice(i, suffix ? (end - 1) : end) + suffix;
            tokens.push({ type: 'NUMBER', value: rawVal });
            i = end;
            afterValue = true;
            continue;
        }

        if (isVarStartChar(ch)) {
            let end = i + 1;
            while (end < len && isIdentPartChar(exprStr[end])) end++;

            while (end < len && exprStr[end] === '.') {
                if (end + 1 < len && isVarStartChar(exprStr[end + 1])) {
                    let segEnd = end + 2;
                    while (segEnd < len && isIdentPartChar(exprStr[segEnd])) segEnd++;
                    end = segEnd;
                } else {
                    let look = end + 1;
                    while (look < len && isSpaceChar(exprStr[look])) look++;
                    const curLower = normalizeCasicIdent(exprStr.slice(i, end));
                    if (exprStr[look] === '(' && (curLower === 'rand' || curLower === 'hrand')) {
                        end++;
                    }
                    break;
                }
            }

            const word = exprStr.slice(i, end);
            const lower = normalizeCasicIdent(word);
            if (word === '_') throw new Error('"_" 単体を変数名として使用することはできません');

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
    if (ctx.inlineParamMap && Object.prototype.hasOwnProperty.call(ctx.inlineParamMap, key)) {
        return ctx.inlineParamMap[key].code;
    }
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
    if (s.endsWith('[]') && isValidVarIdentifier(s.slice(0, -2))) return toJsArrName(s, ctx);
    if (s.endsWith('{}') && isValidVarIdentifier(s.slice(0, -2))) return toJsDictName(s, ctx);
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

function wrapBoolExpr(node) {
    if (!node) return 'false';
    if (node.boolCode) return node.boolCode;
    if (node.isBoolInt || node.isInt) return '(' + node.code + ' !== 0)';
    return '_rt.truthy(' + node.code + ')';
}

function transpileTokensToJsNode(tokens, ctx) {
    let pos = 0;
    const hasOpt = (typeof emitOptBinaryNumOp === 'function');

    function peek() { return pos < tokens.length ? tokens[pos] : null; }
    function peekOffset(offset) { return (pos + offset) < tokens.length ? tokens[pos + offset] : null; }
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

    function parseLogicalOr() {
        let left = parseLogicalXor();
        while (matchOp('||')) {
            const right = parseLogicalXor();
            const bc = '(' + wrapBoolExpr(left) + ' || ' + wrapBoolExpr(right) + ')';
            left = {
                code: '(' + bc + ' ? 1 : 0)',
                boolCode: bc,
                isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true, isInt: true, nonNeg: true
            };
        }
        return left;
    }

    function parseLogicalXor() {
        let left = parseLogicalAnd();
        while (matchOp('^^')) {
            const right = parseLogicalAnd();
            const bc = '(Boolean(' + wrapBoolExpr(left) + ') !== Boolean(' + wrapBoolExpr(right) + '))';
            left = {
                code: '(' + bc + ' ? 1 : 0)',
                boolCode: bc,
                isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true, isInt: true, nonNeg: true
            };
        }
        return left;
    }

    function parseLogicalAnd() {
        let left = parseEquality();
        while (matchOp('&&')) {
            const right = parseEquality();
            const bc = '(' + wrapBoolExpr(left) + ' && ' + wrapBoolExpr(right) + ')';
            left = {
                code: '(' + bc + ' ? 1 : 0)',
                boolCode: bc,
                isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true, isInt: true, nonNeg: true
            };
        }
        return left;
    }

    function parseEquality() {
        let left = parseRelational();
        while (true) {
            const t = peek();
            if (t && t.type === 'OP' && (t.value === '=' || t.value === '==' || t.value === '!=' || t.value === '<>')) {
                const op = consume().value;
                const right = parseRelational();
                if (hasOpt) {
                    left = emitOptEqOp(left, right, op);
                } else {
                    const lTrue = left.isTrueSpecial ? 'true' : 'false';
                    const rTrue = right.isTrueSpecial ? 'true' : 'false';
                    left = {
                        code: '_rt.eqOp(' + left.code + ', ' + right.code + ', ' + JSON.stringify(op) + ', ' + lTrue + ', ' + rTrue + ')',
                        isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true, isInt: true, nonNeg: true
                    };
                }
            } else {
                break;
            }
        }
        return left;
    }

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
            if (hasOpt) return emitOptRelOp(operands[0], operands[1], ops[0]);
            return {
                code: '_rt.relOp(' + operands[0].code + ', ' + operands[1].code + ', ' + JSON.stringify(ops[0]) + ')',
                isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true, isInt: true, nonNeg: true
            };
        }

        const allInt = operands.every(function(o) { return o.isInt; });
        let midPure = true;
        for (let i = 1; i < operands.length - 1; i++) {
            if (!operands[i].isSimplePure) { midPure = false; break; }
        }
        if (allInt && midPure) {
            const parts = [];
            for (let i = 0; i < ops.length; i++) {
                parts.push('(' + operands[i].code + ' ' + ops[i] + ' ' + operands[i + 1].code + ')');
            }
            const bc = '(' + parts.join(' && ') + ')';
            return {
                code: '(' + bc + ' ? 1 : 0)',
                boolCode: bc,
                isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true, isInt: true, nonNeg: true
            };
        }

        const opStrs = ops.map(function(o) { return JSON.stringify(o); }).join(', ');
        const valStrs = operands.map(function(o) { return o.code; }).join(', ');
        return {
            code: '_rt.relChain([' + valStrs + '], [' + opStrs + '])',
            isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true, isInt: true, nonNeg: true
        };
    }

    function parseShift() {
        let left = parseConcat();
        while (true) {
            const t = peek();
            if (t && t.type === 'OP' && (t.value === '<<' || t.value === '>>')) {
                const op = consume().value;
                const right = parseConcat();
                left = (typeof emitOptShiftOp === 'function')
                    ? emitOptShiftOp(left, right, op)
                    : {
                        code: '_rt.numOp(' + left.code + ', ' + right.code + ', ' + JSON.stringify(op) + ')',
                        isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true, isInt: false, nonNeg: false
                    };
            } else {
                break;
            }
        }
        return left;
    }

    function parseConcat() {
        let left = parseAdditive();
        while (matchOp('&')) {
            const right = parseAdditive();
            left = {
                code: '(_rt.disp(' + left.code + ') + _rt.disp(' + right.code + '))',
                isTrueSpecial: false, isBoolInt: false, isDirectVarVal: false, isInt: false, nonNeg: false
            };
        }
        return left;
    }

    function parseAdditive() {
        let left = parseMultiplicative();
        while (true) {
            const t = peek();
            if (t && t.type === 'OP' && (t.value === '+' || t.value === '-')) {
                const op = consume().value;
                const right = parseMultiplicative();
                left = hasOpt
                    ? emitOptBinaryNumOp(left, right, op)
                    : { code: '_rt.numOp(' + left.code + ', ' + right.code + ', ' + JSON.stringify(op) + ')', isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true };
            } else {
                break;
            }
        }
        return left;
    }

    function parseMultiplicative() {
        let left = parseExponentiation();
        while (true) {
            const t = peek();
            if (t && t.type === 'OP' && (t.value === '*' || t.value === '/' || t.value === '/.' || t.value === '%')) {
                const op = consume().value;
                const right = parseExponentiation();
                left = hasOpt
                    ? emitOptBinaryNumOp(left, right, op)
                    : { code: '_rt.numOp(' + left.code + ', ' + right.code + ', ' + JSON.stringify(op) + ')', isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true };
            } else {
                break;
            }
        }
        return left;
    }

    function parseExponentiation() {
        const left = parseBraceSlice();
        const t = peek();
        if (t && t.type === 'OP' && (t.value === '^' || t.value === '**')) {
            consume();
            const right = parseExponentiation();
            return {
                code: '_rt.numOp(' + left.code + ', ' + right.code + ', "^")',
                isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true, isInt: false, nonNeg: false
            };
        }
        return left;
    }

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

        if (!matchPunc('}')) throw new Error('文字列の範囲指定に対応する "}" がありません');

        return {
            code: '_rt.strSlice(' + targetNode.code + ', ' + startCode + ', ' + endCode + ', ' + (hasColon ? 'true' : 'false') + ')',
            isTrueSpecial: false, isBoolInt: false, isDirectVarVal: !hasColon
        };
    }

    function parseUnary() {
        const t = peek();
        if (t && t.type === 'OP' && (t.value === '-' || t.value === '~' || t.value === '!')) {
            const op = consume().value;
            const operand = parseUnary();
            if (op === '!') {
                const bc = '(!' + wrapBoolExpr(operand) + ')';
                return {
                    code: '(' + bc + ' ? 1 : 0)',
                    boolCode: bc,
                    isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true, isInt: true, nonNeg: true
                };
            }
            if (operand.isIntConst) {
                const negVal = -operand.intVal;
                return {
                    code: String(negVal),
                    isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
                    isInt: true, nonNeg: negVal >= 0, isPos: negVal >= 1, isIntConst: true, intVal: negVal, isSimplePure: true, isPureExpr: true
                };
            }
            if (operand.isInt) {
                return {
                    code: '(-(' + operand.code + '))',
                    isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
                    isInt: true, nonNeg: false, isPos: false, isPureExpr: Boolean(operand.isSimplePure || operand.isPureExpr)
                };
            }
            return {
                code: '_rt.numOp(0, ' + operand.code + ', "-")',
                isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true
            };
        }
        return parsePostfix();
    }

    function parsePostfix() {
        let node = parsePrimary();

        while (true) {
            if (matchPunc('[')) {
                if (node.identName && isKnownDictInCtx(node.identName, ctx)) {
                    const dictCode = toJsDictName(node.identName, ctx);
                    const keys = [parseLogicalOr().code];
                    while (matchPunc(',')) keys.push(parseLogicalOr().code);
                    if (!matchPunc(']')) throw new Error('辞書のキー指定に対応する "]" がありません');
                    node = {
                        code: '_rt.dictGet(' + dictCode + ', [' + keys.join(', ') + '])',
                        isTrueSpecial: false, isBoolInt: false, isDirectVarVal: false
                    };
                    continue;
                }

                const arrCode = node.identName ? toJsArrName(node.identName, ctx) : node.code;
                if (matchPunc(']')) {
                    node = {
                        code: '_rt.arrClone(' + arrCode + ')',
                        rawArrCode: arrCode,
                        isTrueSpecial: false, isBoolInt: false, isDirectVarVal: false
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
                            isTrueSpecial: false, isBoolInt: false, isDirectVarVal: false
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
                        isTrueSpecial: false, isBoolInt: false, isDirectVarVal: false
                    };
                    continue;
                }

                const indices = [firstExpr.code];
                if (matchPunc(';')) {
                    indices.push(parseLogicalOr().code);
                    while (matchPunc(';')) indices.push(parseLogicalOr().code);
                    indices.reverse();
                } else {
                    while (matchPunc(',')) indices.push(parseLogicalOr().code);
                }
                if (!matchPunc(']')) throw new Error('配列の要素指定に対応する "]" がありません');
                if (indices.length === 1) {
                    node = (typeof emitOpt1DArrayRead === 'function')
                        ? emitOpt1DArrayRead(arrCode, node.identName, firstExpr, ctx)
                        : { code: '_rt.a1(' + arrCode + ', ' + indices[0] + ')', isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true };
                } else {
                    node = {
                        code: '_rt.arrGet(' + arrCode + ', [' + indices.join(', ') + '])',
                        isTrueSpecial: false, isBoolInt: false, isDirectVarVal: false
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

    function parsePrimary() {
        const t = peek();
        if (!t) return { code: '""', isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true, isSimplePure: true, isPureExpr: true };

        if (matchPunc('(')) {
            if (matchPunc(')')) return { code: '""', isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true, isSimplePure: true, isPureExpr: true };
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
                isDirectVarVal: isDirect,
                isSimplePure: true,
                isPureExpr: true
            };
        }

        if (t.type === 'NUMBER') {
            consume();
            if (isCanonicalSafeIntLiteral(t.value)) {
                const numV = Number(t.value);
                return {
                    code: t.value,
                    isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true,
                    isInt: true, nonNeg: numV >= 0, isPos: numV >= 1, isIntConst: true, intVal: numV, isSimplePure: true, isPureExpr: true
                };
            }
            if (ctx && ctx.usedBuiltins && t.value.endsWith('q')) {
                ctx.usedBuiltins.add('quad');
            }
            return { code: JSON.stringify(t.value), isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true, isSimplePure: true, isPureExpr: true };
        }

        if (t.type === 'IDENT') {
            consume();
            const name = t.value;
            const key = normalizeCasicIdent(name);

            if (matchPunc('(')) {
                const argNodes = [];
                if (!matchPunc(')')) {
                    argNodes.push(parseLogicalOr());
                    while (matchPunc(',')) argNodes.push(parseLogicalOr());
                    if (!matchPunc(')')) throw new Error('関数呼び出しに対応する ")" がありません');
                }

                const normFn = normalizeFunctionName(key);
                if (ctx && ctx.usedBuiltins) ctx.usedBuiltins.add(normFn);

                if (normFn === 'var') {
                    ctx.usesDynamicVar = true;
                    const nameExpr = argNodes.length > 0 ? argNodes[0].code : '""';
                    return { code: '_rt.varGet(' + nameExpr + ')', isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true };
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
                        isTrueSpecial: false, isBoolInt: (normFn === 'changed'), isDirectVarVal: true,
                        isInt: (normFn === 'changed'), nonNeg: (normFn === 'changed')
                    };
                }

                // ユーザー定義関数呼び出し（短い純粋関数はインライン展開）
                if (!BUILTIN_FUNCTION_NAMES.has(normFn)) {
                    const resolvedKey = resolveTranspileUserFuncKey(key, ctx);
                    if (resolvedKey !== null) {
                        if (typeof tryInlineUserFuncExprCall === 'function') {
                            const inlined = tryInlineUserFuncExprCall(resolvedKey, argNodes, ctx);
                            if (inlined) return inlined;
                        }
                        recordEmittedFuncCall(resolvedKey, ctx);
                        const jsArgs = argNodes.map(function(a) {
                            if (a.rawArrCode) return a.rawArrCode;
                            return resolveIdentifierNodeAsCollectionOrVar(a, ctx);
                        });
                        const callExpr = toJsFuncName(resolvedKey) + '(' + jsArgs.join(', ') + ')';
                        const fm = (ctx.opt && ctx.opt.enabled && ctx.opt.funcMeta) ? ctx.opt.funcMeta[resolvedKey] : null;
                        const fnRetIsInt = Boolean(fm && fm.retType === 'INT');
                        const fnRetNonNeg = Boolean(fm && fm.retNonNeg);
                        return {
                            code: ctx.isAsyncMode ? ('(await ' + callExpr + ')') : callExpr,
                            isTrueSpecial: false, isBoolInt: false, isDirectVarVal: fnRetIsInt, isInt: fnRetIsInt, nonNeg: fnRetNonNeg
                        };
                    }
                }

                // ビット演算系組み込み関数（band, bor, bxor, bnot, bit, comb初期マスク）のインライン展開
                if (typeof emitOptBitwiseFunc === 'function') {
                    const bitInlined = emitOptBitwiseFunc(normFn, argNodes);
                    if (bitInlined) return bitInlined;
                }

                // 整数確定引数に対する頻出組み込み関数のインライン展開
                if (normFn === 'abs' && argNodes.length === 1 && argNodes[0].isInt) {
                    return {
                        code: 'Math.abs(' + argNodes[0].code + ')',
                        isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true, isInt: true, nonNeg: true,
                        isPureExpr: Boolean(argNodes[0].isSimplePure || argNodes[0].isPureExpr)
                    };
                }
                if ((normFn === 'min' || normFn === 'max') && argNodes.length >= 2 && argNodes.every(function(a) { return a.isInt; })) {
                    return {
                        code: 'Math.' + normFn + '(' + argNodes.map(function(a) { return a.code; }).join(', ') + ')',
                        isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true, isInt: true,
                        nonNeg: argNodes.every(function(a) { return a.nonNeg; }),
                        isPureExpr: argNodes.every(function(a) { return a.isSimplePure || a.isPureExpr; })
                    };
                }
                if (normFn === 'not' && argNodes.length === 1) {
                    const bc = '(!' + wrapBoolExpr(argNodes[0]) + ')';
                    return { code: '(' + bc + ' ? 1 : 0)', boolCode: bc, isTrueSpecial: false, isBoolInt: true, isDirectVarVal: true, isInt: true, nonNeg: true };
                }
                if (normFn === 'len' && argNodes.length === 1 && argNodes[0].rawArrCode) {
                    return { code: argNodes[0].rawArrCode + '.length', isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true, isInt: true, nonNeg: true, isPureExpr: true };
                }

                const jsArgs = argNodes.map(function(a, argIdx) {
                    if (a.rawArrCode) return a.rawArrCode;
                    if (a.identName) {
                        if (normFn === 'has' || normFn === 'keys' || normFn === 'json') return toJsDictName(a.identName, ctx);
                        if (normFn === 'g_hit' && argIdx === 0) return toJsDictName(a.identName, ctx);
                        return resolveIdentifierNodeAsCollectionOrVar(a, ctx);
                    }
                    return a.code;
                });

                const isBoolFn = (normFn === 'not' || normFn === 'has' || normFn === 'key' || normFn === 'key_down' || normFn === 'key_up' || normFn === 'g_hit' || (normFn === 'bit' && argNodes.length >= 2));
                const isIntFn = isBoolFn || normFn === 'len' || normFn === 'find' || normFn === 'bs' || normFn === 'ord' ||
                    (normFn === 'comb' && argNodes.length >= 2 && argNodes.every(function(a) { return a.isInt; })) ||
                    (normFn === 'next_comb' && argNodes.length >= 1 && argNodes[0].isInt) ||
                    (normFn === 'pow' && argNodes.length >= 3 && argNodes[0].isInt && argNodes[1].isInt && argNodes[2].isInt);
                const isDirectFn = isIntFn || normFn === 'bit' || normFn === 'comb' || normFn === 'next_comb' ||
                    normFn === 'quad' || normFn === 'log' || normFn === 'log2' || normFn === 'log10' || normFn === 'pow' ||
                    ['abs', 'sqrt', 'round', 'floor', 'ceil', 'trunc', 'fix', 'min', 'max', 'sum', 'gcd', 'lcm', 'base', 'clamp', 'dist', 'sin', 'cos', 'tan', 'dx', 'dy', 'atan2', 'angle', 'band', 'bor', 'bxor', 'bnot', 'big', 'num', 'time'].indexOf(normFn) !== -1;

                if (DIRECT_BUILTIN_FUNCS.has(normFn)) {
                    return {
                        code: '_rt.f_' + normFn + '(' + jsArgs.join(', ') + ')',
                        isTrueSpecial: false, isBoolInt: isBoolFn, isDirectVarVal: isDirectFn, isInt: isIntFn, nonNeg: isIntFn
                    };
                }

                return {
                    code: '_rt.fn(' + JSON.stringify(normFn) + ', [' + jsArgs.join(', ') + '])',
                    isTrueSpecial: false, isBoolInt: isBoolFn, isDirectVarVal: isDirectFn, isInt: isIntFn, nonNeg: isIntFn
                };
            }

            if (key === 'true') return { code: '1', isTrueSpecial: true, identName: 'true', isBoolInt: true, isDirectVarVal: true, isInt: true, nonNeg: true, isPos: true, isIntConst: true, intVal: 1, isSimplePure: true, isPureExpr: true };
            if (key === 'false') return { code: '0', isTrueSpecial: false, identName: 'false', isBoolInt: true, isDirectVarVal: true, isInt: true, nonNeg: true, isPos: false, isIntConst: true, intVal: 0, isSimplePure: true, isPureExpr: true };

            if (ctx.inlineParamMap && Object.prototype.hasOwnProperty.call(ctx.inlineParamMap, key)) {
                return Object.assign({ identName: name }, ctx.inlineParamMap[key]);
            }

            // 配列・辞書添字アクセス (a[...], d{}) の直前はスカラー変数として登録しない
            const nextTok = peek();
            if (nextTok && nextTok.type === 'PUNC') {
                if (nextTok.value === '[') {
                    return { code: '', isTrueSpecial: false, identName: name, isBoolInt: false, isDirectVarVal: false };
                }
                if (nextTok.value === '{') {
                    const next2 = peekOffset(1);
                    if (next2 && next2.type === 'PUNC' && next2.value === '}') {
                        return { code: '', isTrueSpecial: false, identName: name, isBoolInt: false, isDirectVarVal: false };
                    }
                }
            }

            if (ctx.needsGameRuntime && GAME_SYS_VARS.has(key) && !(ctx.inFunction && ctx.paramSet && ctx.paramSet.has(key))) {
                const backingVar = toJsVarName(key, ctx);
                return {
                    code: '_rt.getSysVar(' + JSON.stringify(key) + ', ' + backingVar + ')',
                    isTrueSpecial: false, identName: key, isBoolInt: false, isDirectVarVal: true
                };
            }

            const vIsInt = (typeof getOptVarType === 'function') && (getOptVarType(key, ctx) === 'INT');
            const vNonNeg = (typeof isOptVarNonNeg === 'function') && isOptVarNonNeg(key, ctx);
            const vIsPos = (typeof isOptVarPos === 'function') && isOptVarPos(key, ctx);
            return {
                code: toJsVarName(key, ctx),
                isTrueSpecial: false, identName: key, isBoolInt: false, isDirectVarVal: true,
                isInt: vIsInt, nonNeg: vNonNeg, isPos: vIsPos, isSimplePure: true, isPureExpr: true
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
    if (s === '') return { code: '""', isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true, isSimplePure: true, isPureExpr: true };
    const tokens = tokenizeExpressionForTranspile(s);
    if (tokens.length === 0) return { code: '""', isTrueSpecial: false, isBoolInt: false, isDirectVarVal: true, isSimplePure: true, isPureExpr: true };
    return transpileTokensToJsNode(tokens, ctx);
}

function transpileExpressionToJs(exprStr, ctx) {
    return transpileExpressionToJsNode(exprStr, ctx).code;
}

function transpileConditionToJs(exprStr, ctx, invert) {
    const node = transpileExpressionToJsNode(exprStr, ctx);
    if (node.boolCode) {
        return invert ? ('!' + node.boolCode) : node.boolCode;
    }
    if (node.isBoolInt || node.isInt) {
        return invert ? ('!(' + node.code + ')') : node.code;
    }
    return (invert ? '!_rt.truthy(' : '_rt.truthy(') + node.code + ')';
}

// ==========================================
// 3. 単一命令のトランスコンパイル
// ==========================================

function tryTranspileDynamicVarAssignment(trimmed, ctx) {
    if (!trimmed || trimmed.length < 5) return null;
    if (trimmed.slice(0, 3).toLowerCase() !== 'var') return null;

    const afterVar = trimmed.slice(3);
    if (afterVar.length === 0 || (!isSpaceChar(afterVar[0]) && afterVar[0] !== '(')) return null;

    const paren = extractParenHead(afterVar);
    if (!paren) return null;

    const op = matchAssignmentOp(paren.after);
    if (!op) return null;

    ctx.usesDynamicVar = true;
    const nameCode = transpileExpressionToJs(paren.inside, ctx);
    const rhsRaw = cleanText(paren.after.slice(op.length));
    const defaultRhs = (op === '+=' || op === '-=') ? '1' : (op === '=' || op === '&=' ? '""' : '0');
    const rhsCode = rhsRaw === '' ? defaultRhs : transpileExpressionToJs(rhsRaw, ctx);

    return '_rt.varSetOp(' + nameCode + ', ' + JSON.stringify(op) + ', ' + rhsCode + ');';
}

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
            const rhsNode = rhsRaw === '' ? { code: '""', isDirectVarVal: true } : transpileExpressionToJsNode(rhsRaw, ctx);
            if (rhsNode.isInt) return jsArr + '.push(' + rhsNode.code + ');';
            return '_rt.arrPush(' + jsArr + ', ' + rhsNode.code + ');';
        }
        throw new Error('配列全体に対する "' + op + '" 代入は定義されていません');
    }

    const parsedIndices = parseBracketIndexExprList(insideBracket);
    const indexNodes = parsedIndices.exprs.map(function(e) {
        return transpileExpressionToJsNode(e, ctx);
    });
    const defaultRhs = (op === '+=' || op === '-=') ? '1' : (op === '=' || op === '&=' ? '""' : '0');
    const rhsNode = rhsRaw === ''
        ? { code: defaultRhs, isInt: (defaultRhs === '1' || defaultRhs === '0'), isIntConst: (defaultRhs === '1' || defaultRhs === '0'), intVal: Number(defaultRhs), nonNeg: true, isDirectVarVal: true, isSimplePure: true, isPureExpr: true }
        : transpileExpressionToJsNode(rhsRaw, ctx);

    if (indexNodes.length === 1 && indexNodes[0].isInt && rhsNode.isDirectVarVal) {
        const arrInfo = (typeof getOptArrInfo === 'function') ? getOptArrInfo(targetName, ctx) : { is1D: false, elemType: 'ANY', elemNonNeg: false };
        if (arrInfo.is1D) {
            if (op === '=') {
                return '_rt.s1(' + jsArr + ', ' + indexNodes[0].code + ', ' + rhsNode.code + ');';
            }
            if (arrInfo.elemType === 'INT' && rhsNode.isInt && indexNodes[0].isSimplePure) {
                const elemExpr = '(' + jsArr + '[(' + indexNodes[0].code + ' - 1)] || 0)';
                if (op === '+=' || op === '-=' || op === '*=') {
                    return '_rt.s1(' + jsArr + ', ' + indexNodes[0].code + ', (' + elemExpr + ' ' + op[0] + ' ' + rhsNode.code + '));';
                }
                if (op === '/=') {
                    return '_rt.s1(' + jsArr + ', ' + indexNodes[0].code + ', Math.trunc(' + elemExpr + ' / ' + rhsNode.code + '));';
                }
                if (op === '%=') {
                    const modExpr = (typeof emitInlineModExpr === 'function')
                        ? emitInlineModExpr(elemExpr, arrInfo.elemNonNeg, rhsNode)
                        : ('(((' + elemExpr + ' % ' + rhsNode.code + ') + ' + rhsNode.code + ') % ' + rhsNode.code + ')');
                    return '_rt.s1(' + jsArr + ', ' + indexNodes[0].code + ', ' + modExpr + ');';
                }
            }
        }
    }

    return '_rt.arrSetOp(' + jsArr + ', [' + indexNodes.map(function(n) { return n.code; }).join(', ') + '], ' + JSON.stringify(op) + ', ' + rhsNode.code + ');';
}

function tryTranspileVariableAssignment(trimmed, ctx, indent) {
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
    if (key === 'true' || key === 'false') return indent + '/* Attempted assignment to ' + key + ' ignored */';

    const jsVar = toJsVarName(key, ctx);
    const isSysVar = ctx.needsGameRuntime && GAME_SYS_VARS.has(key) && !(ctx.inFunction && ctx.paramSet && ctx.paramSet.has(key));
    const curExpr = isSysVar ? ('_rt.getSysVar(' + JSON.stringify(key) + ', ' + jsVar + ')') : jsVar;
    const lhsIsInt = !isSysVar && (typeof getOptVarType === 'function') && (getOptVarType(key, ctx) === 'INT');

    // 右辺が next_comb(...) または短い末尾 return ユーザー関数の場合はブロック展開する
    if (op === '=' && !isSysVar && rhsRaw !== '') {
        const rhsIdentLen = (typeof readFunctionPathLength === 'function') ? readFunctionPathLength(rhsRaw) : 0;
        if (rhsIdentLen > 0) {
            const rhsFnKey = normalizeCasicIdent(rhsRaw.slice(0, rhsIdentLen));
            const rhsAfter = cleanText(rhsRaw.slice(rhsIdentLen));
            if (rhsAfter.startsWith('(')) {
                const paren = extractParenHead(rhsAfter);
                if (paren && paren.after === '') {
                    const normFnKey = normalizeFunctionName(rhsFnKey);
                    if (normFnKey === 'next_comb' && typeof tryInlineNextCombAssign === 'function') {
                        const rawArgs = paren.inside !== '' ? splitTopLevelComma(paren.inside) : [];
                        if (rawArgs.length === 1) {
                            const inlinedNc = tryInlineNextCombAssign(jsVar, rawArgs[0], indent, ctx);
                            if (inlinedNc !== null) return inlinedNc;
                        }
                    }
                    if (!COMMAND_KEYWORDS.has(rhsFnKey) && !BUILTIN_FUNCTION_NAMES.has(normFnKey) && typeof tryInlineTailReturnAssign === 'function') {
                        const resolvedKey = resolveTranspileUserFuncKey(rhsFnKey, ctx);
                        if (resolvedKey !== null) {
                            const rawArgs = paren.inside !== '' ? splitTopLevelComma(paren.inside) : [];
                            const inlinedBlock = tryInlineTailReturnAssign(jsVar, lhsIsInt, resolvedKey, rawArgs, indent, ctx);
                            if (inlinedBlock !== null) return inlinedBlock;
                        }
                    }
                }
            }
        }
    }

    let assignStmt = '';
    if (op === '=') {
        if (rhsRaw === '') {
            assignStmt = jsVar + ' = "";';
        } else {
            const rhsNode = transpileExpressionToJsNode(rhsRaw, ctx);
            if (lhsIsInt || rhsNode.isDirectVarVal) {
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
        const rhsNode = rhsRaw === ''
            ? { code: defaultRhs, isInt: true, isIntConst: true, intVal: Number(defaultRhs), nonNeg: true, isSimplePure: true, isPureExpr: true }
            : transpileExpressionToJsNode(rhsRaw, ctx);
        const baseOp = op.slice(0, -1);

        if (lhsIsInt && rhsNode.isInt) {
            if (op === '+=' || op === '-=' || op === '*=') {
                assignStmt = jsVar + ' ' + op + ' ' + rhsNode.code + ';';
            } else if (op === '/=') {
                assignStmt = jsVar + ' = Math.trunc(' + jsVar + ' / ' + rhsNode.code + ');';
            } else if (op === '%=') {
                const lhsNonNeg = (typeof isOptVarNonNeg === 'function') && isOptVarNonNeg(key, ctx);
                if (lhsNonNeg) {
                    assignStmt = jsVar + ' %= ' + rhsNode.code + ';';
                } else if (typeof emitInlineModExpr === 'function') {
                    assignStmt = jsVar + ' = ' + emitInlineModExpr(jsVar, false, rhsNode) + ';';
                } else {
                    assignStmt = jsVar + ' = (((' + jsVar + ' % ' + rhsNode.code + ') + ' + rhsNode.code + ') % ' + rhsNode.code + ');';
                }
            } else {
                assignStmt = jsVar + ' = _rt.numOp(' + curExpr + ', ' + rhsNode.code + ', ' + JSON.stringify(baseOp) + ');';
            }
        } else {
            assignStmt = jsVar + ' = _rt.numOp(' + curExpr + ', ' + rhsNode.code + ', ' + JSON.stringify(baseOp) + ');';
        }
    }

    if (isSysVar) {
        return indent + 'if (!_rt.isGameMode()) { ' + assignStmt + ' }';
    }
    return indent + assignStmt;
}

function transpileOptRangeSpec(specStr, ctx) {
    if (specStr === null || specStr === undefined || cleanText(specStr) === '') return 'null';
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
    if (!blk.jsLabel) blk.jsLabel = '_blk_' + (ctx.labelCounter++);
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

    const dynVarAssign = tryTranspileDynamicVarAssignment(trimmed, ctx);
    if (dynVarAssign !== null) return indent + dynVarAssign;

    const dictAssign = tryTranspileDictBraceAssignment(trimmed, ctx);
    if (dictAssign !== null) return indent + dictAssign;

    const bracketAssign = tryTranspileBracketAssignment(trimmed, ctx);
    if (bracketAssign !== null) return indent + bracketAssign;

    const varAssign = tryTranspileVariableAssignment(trimmed, ctx, indent);
    if (varAssign !== null) return varAssign;

    // ユーザー定義関数の単独呼び出し（短い手続き関数はインライン展開）
    const identEnd = (typeof readFunctionPathLength === 'function') ? readFunctionPathLength(trimmed) : 0;
    const firstWordKey = identEnd > 0 ? normalizeCasicIdent(trimmed.slice(0, identEnd)) : '';
    const restAfterIdent = identEnd > 0 ? cleanText(trimmed.slice(identEnd)) : '';
    if (firstWordKey !== '' && restAfterIdent.startsWith('(') && !COMMAND_KEYWORDS.has(firstWordKey)) {
        const resolvedKey = resolveTranspileUserFuncKey(firstWordKey, ctx);
        if (resolvedKey !== null) {
            const paren = extractParenHead(restAfterIdent);
            if (paren && paren.after === '' && typeof tryInlineUserFuncStmtCall === 'function') {
                const rawArgs = paren.inside !== '' ? splitTopLevelComma(paren.inside) : [];
                const inlinedStmt = tryInlineUserFuncStmtCall(resolvedKey, rawArgs, indent, ctx);
                if (inlinedStmt !== null) return inlinedStmt;
            }
            return indent + transpileExpressionToJs(trimmed, ctx) + ';';
        }
    }

    const cmdLen = readCommandWordLength(trimmed);
    if (cmdLen === 0) return indent + '/* 解釈できない命令: ' + trimmed + ' */';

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
            ? transpileExpressionToJs(parsed.optStr, ctx) : '1';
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
        let countNode;
        const loopId = ctx.loopCounter++;
        if (parts.length === 1) {
            countNode = transpileExpressionToJsNode(parts[0], ctx);
        } else {
            const jsLoopVar = toJsVarName(parts[0], ctx);
            countNode = transpileExpressionToJsNode(parts[1], ctx);
            varAssignLine = indent + '    ' + jsLoopVar + ' = _iter_' + loopId + ';\n';
        }
        const maxExpr = countNode.isInt ? countNode.code : ('_rt.forCount(' + countNode.code + ')');
        const inlineBlk = { type: 'for', jsLabel: null };
        ctx.inlineLoopStack.push(inlineBlk);
        const bodyCode = transpileInlineStatementsToJs(paren.after, lineIdx, indent + '    ', ctx);
        ctx.inlineLoopStack.pop();
        const labelPrefix = inlineBlk.jsLabel ? (inlineBlk.jsLabel + ': ') : '';
        return indent + labelPrefix + 'for (let _iter_' + loopId + ' = 1, _max_' + loopId + ' = ' + maxExpr + '; _iter_' + loopId + ' <= _max_' + loopId + '; _iter_' + loopId + '++) {\n' +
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
            if (exprStr !== '' && isIntString(exprStr)) count = Math.max(1, parseInt(exprStr, 10));
        }
        const label = resolveBreakOrContinueLabel(lineIdx, count, cmdLower, ctx);
        return indent + (label ? (cmdLower + ' ' + label + ';') : (cmdLower + ';'));
    }
    if (cmdLower === 'return') {
        const retCode = restTrimmed === '' ? '""' : transpileExpressionToJs(restTrimmed, ctx);
        return indent + 'return ' + retCode + ';';
    }
    if (cmdLower === 'exit') return indent + '_rt.exit();';

    if (cmdLower === 'out' || cmdLower === 'put') {
        const isNewline = (cmdLower === 'out');
        if (restTrimmed === '') return isNewline ? (indent + '_rt.out("", " ", true);') : '';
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
        let allArrs1DInt = (sepCode === 'null');

        for (let i = 0; i < rawTargets.length; i++) {
            const spec = parseArrayTargetSpec(rawTargets[i]);
            if (spec.hasExplicitBrackets) {
                const jsArr = toJsArrName(spec.name, ctx);
                const arrInfo = (typeof getOptArrInfo === 'function') ? getOptArrInfo(spec.name, ctx) : { is1D: false, elemType: 'ANY' };
                if (!arrInfo.is1D || arrInfo.elemType !== 'INT') allArrs1DInt = false;

                if (spec.bracketInside === null || spec.bracketInside === '') {
                    arrSpecs.push('[' + jsArr + ', Infinity]');
                } else {
                    const dimInfo = parseBracketIndexExprList(spec.bracketInside);
                    const dimExprs = dimInfo.exprs;
                    if (dimExprs.length === 1) {
                        const maxCode = dimExprs[0] !== ''
                            ? ('Math.max(0, _rt.toInt(' + transpileExpressionToJs(dimExprs[0], ctx) + '))')
                            : 'Infinity';
                        arrSpecs.push('[' + jsArr + ', ' + maxCode + ']');
                    } else {
                        allArrs1DInt = false;
                        const maxCode = dimExprs[0] === ''
                            ? 'Infinity'
                            : ('Math.max(0, _rt.toInt(' + transpileExpressionToJs(dimExprs[0], ctx) + '))');
                        const subDimCodes = [];
                        for (let d = 1; d < dimExprs.length; d++) {
                            if (dimExprs[d] === '') {
                                throw new Error('in命令の多次元指定では第2次元以降の長さを省略できません: ' + rawTargets[i]);
                            }
                            subDimCodes.push('Math.max(0, _rt.toInt(' + transpileExpressionToJs(dimExprs[d], ctx) + '))');
                        }
                        arrSpecs.push('[' + jsArr + ', ' + maxCode + ', [' + subDimCodes.join(', ') + ']]');
                    }
                }
            } else {
                const jsVar = toJsVarName(rawTargets[i], ctx);
                const vIsInt = (sepCode === 'null') && (typeof getOptVarType === 'function') && (getOptVarType(rawTargets[i], ctx) === 'INT');
                varLines.push(indent + jsVar + ' = ' + (vIsInt ? '_rt.inNum(null);' : ('_rt.inVar(' + sepCode + ');')));
            }
        }
        if (arrSpecs.length > 0) {
            const fnName = allArrs1DInt ? '_rt.inNumArrays' : '_rt.inArrays';
            return indent + fnName + '(' + sepCode + ', [' + arrSpecs.join(', ') + ']);';
        }
        return varLines.join('\n');
    }

    if (cmdLower === 'charin') {
        const parsed = parseCommandOptionAndTarget(rest);
        const jsVar = toJsVarName(parsed.targetStr, ctx);
        const nCode = (parsed.optStr !== null && cleanText(parsed.optStr) !== '') ? transpileExpressionToJs(parsed.optStr, ctx) : '1';
        return indent + jsVar + ' = _rt.charin(' + nCode + ');';
    }
    if (cmdLower === 'allin') return indent + toJsVarName(restTrimmed, ctx) + ' = _rt.allin();';
    if (cmdLower === 'resetin') return indent + '_rt.resetin();';
    if (cmdLower === 'filein') return indent + '_rt.filein(' + transpileExpressionToJs(restTrimmed, ctx) + ');';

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

        const nCode = (parsed.optStr !== null && cleanText(parsed.optStr) !== '') ? transpileExpressionToJs(parsed.optStr, ctx) : 'null';
        if (isArr) {
            const arrCodes = targetArgs.map(function(t) { return toJsArrName(t, ctx); });
            return indent + '_rt.cmdSortArrays(' + JSON.stringify(cmdLower) + ', ' + nCode + ', [' + arrCodes.join(', ') + ']);';
        }
        const jsVar = toJsVarName(firstTarget, ctx);
        return indent + jsVar + ' = _rt.cmdSortStr(' + jsVar + ', ' + nCode + ');';
    }

    if (cmdLower === 'push') {
        const parsed = parseCommandOptionAndTarget(rest);
        const args = splitCommandTargetArgs(parsed.targetStr);
        if (args.length === 0) return '';
        const firstRaw = cleanText(args[0]);

        if (firstRaw.endsWith('{}')) {
            const jsDict = toJsDictName(firstRaw, ctx);
            if (args.length === 3) return indent + '_rt.dictSetOp(' + jsDict + ', ' + transpileExpressionToJs(args[1], ctx) + ', "=", ' + transpileExpressionToJs(args[2], ctx) + ');';
            if (args.length === 2) {
                const secRaw = cleanText(args[1]);
                const secCode = secRaw.endsWith('{}') ? toJsDictName(secRaw, ctx) : ('_rt.toDict(' + transpileExpressionToJs(secRaw, ctx) + ')');
                return indent + '_rt.dictMerge(' + jsDict + ', ' + secCode + ');';
            }
        }

        const targetSpec = parseArrayTargetSpec(firstRaw);
        const jsArr = toJsArrName(targetSpec.name, ctx);

        if (args.length >= 2 && targetSpec.hasExplicitBrackets && targetSpec.bracketInside === '') {
            const secRaw = cleanText(args[1]);
            if (secRaw.endsWith('[]') || (secRaw.startsWith('[') && secRaw.endsWith(']'))) {
                const secCode = secRaw.endsWith('[]') ? toJsArrName(secRaw, ctx) : ('_rt.toArray(' + transpileExpressionToJs(secRaw, ctx) + ')');
                return indent + '_rt.arrConcat(' + jsArr + ', ' + secCode + ');';
            }
        }

        const valNode = args.length >= 2 ? transpileExpressionToJsNode(args[1], ctx) : { code: '""', isInt: false };
        let posCode = 'null';
        if (parsed.optStr !== null && cleanText(parsed.optStr) !== '') posCode = transpileExpressionToJs(parsed.optStr, ctx);
        else if (targetSpec.bracketInside !== null && targetSpec.bracketInside !== '') posCode = transpileExpressionToJs(targetSpec.bracketInside, ctx);
        if (posCode === 'null' && valNode.isInt) return indent + jsArr + '.push(' + valNode.code + ');';
        return indent + '_rt.cmdPush(' + jsArr + ', ' + posCode + ', ' + valNode.code + ');';
    }

    if (cmdLower === 'replace') {
        const parsed = parseCommandOptionAndTarget(rest);
        const args = splitCommandTargetArgs(parsed.targetStr);
        if (args.length < 2) return '';
        const targetSpec = parseArrayTargetSpec(args[0]);
        const rawRangeStr = (parsed.optStr !== null && cleanText(parsed.optStr) !== '') ? parsed.optStr : targetSpec.bracketInside;
        const rangeCode = transpileOptRangeSpec(rawRangeStr, ctx);

        if (args.length === 2) {
            return indent + '_rt.cmdReplaceArrAt(' + toJsArrName(targetSpec.name, ctx) + ', ' + rangeCode + ', ' + transpileExpressionToJs(args[1], ctx) + ');';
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
        return indent + '_rt.cmdReplaceArrRange(' + toJsArrName(targetSpec.name, ctx) + ', ' + rangeCode + ', ' + s1Code + ', ' + s2Code + ');';
    }

    if (cmdLower === 'del') {
        const parsed = parseCommandOptionAndTarget(rest);
        const args = splitCommandTargetArgs(parsed.targetStr);
        if (args.length === 0) return '';
        const firstRaw = cleanText(args[0]);

        if (firstRaw.endsWith('{}')) {
            const kCode = args.length >= 2 ? transpileExpressionToJs(args[1], ctx) : '""';
            return indent + 'delete ' + toJsDictName(firstRaw, ctx) + '[_rt.disp(' + kCode + ')];';
        }
        const targetSpec = parseArrayTargetSpec(firstRaw);
        const jsArr = toJsArrName(targetSpec.name, ctx);
        const rawRangeStr = (parsed.optStr !== null && cleanText(parsed.optStr) !== '') ? parsed.optStr : targetSpec.bracketInside;
        const rangeCode = transpileOptRangeSpec(rawRangeStr, ctx);
        if (args.length === 1) return indent + '_rt.cmdDelArrRange(' + jsArr + ', ' + rangeCode + ');';
        return indent + '_rt.cmdDelArrVal(' + jsArr + ', ' + rangeCode + ', ' + transpileExpressionToJs(args[1], ctx) + ');';
    }

    if (cmdLower === 'clear' || cmdLower === 'uniq') {
        if (cmdLower === 'clear' && restTrimmed.endsWith('{}')) return indent + toJsDictName(restTrimmed, ctx) + ' = {};';
        const jsArr = toJsArrName(parseArrayTargetSpec(restTrimmed).name, ctx);
        return cmdLower === 'clear' ? (indent + jsArr + '.length = 0;') : (indent + '_rt.cmdUniq(' + jsArr + ');');
    }
    if (cmdLower === 'rename') {
        const args = splitCommandTargetArgs(rest);
        if (args.length < 3) return '';
        const jsDict = toJsDictName(args[0], ctx);
        return indent + jsDict + ' = _rt.cmdRename(' + jsDict + ', ' + transpileExpressionToJs(args[1], ctx) + ', ' + transpileExpressionToJs(args[2], ctx) + ');';
    }
    if (cmdLower === 'watch') {
        const parsed = parseCommandOptionAndTarget(rest);
        const enableCode = (parsed.optStr !== null && cleanText(parsed.optStr) !== '') ? transpileConditionToJs(parsed.optStr, ctx, false) : 'true';
        const targets = splitCommandTargetArgs(parsed.targetStr);
        return targets.map(function(t) {
            const vKey = normalizeCasicIdent(t);
            return indent + '_rt.watch(' + enableCode + ', ' + JSON.stringify(vKey) + ', () => ' + toJsVarName(vKey, ctx) + ');';
        }).join('\n');
    }
    if (cmdLower === 'tick') return indent + (ctx.isAsyncMode ? 'await _rt.tick();' : '_rt.tick();');
    if (cmdLower === 'seed') return indent + '_rt.seed(' + (restTrimmed === '' ? 'null' : transpileExpressionToJs(restTrimmed, ctx)) + ');';
    if (cmdLower === 'save') {
        const args = splitCommandTargetArgs(rest);
        if (args.length === 0) return '';
        return indent + '_rt.save(' + transpileExpressionToJs(args[0], ctx) + ', ' + (args.length >= 2 ? transpileExpressionToJs(args[1], ctx) : '""') + ');';
    }
    if (cmdLower === 'js') return restTrimmed === '' ? '' : (indent + 'new Function(_rt.disp(' + transpileExpressionToJs(restTrimmed, ctx) + '))();');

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
// 4. ブロック・関数全体のトランスコンパイル & 3形式出力UI
// ==========================================

function transpileBlockRangeToJs(lines, startIdx, endIdx, cfStructure, indent, ctx, functionsOnly = false) {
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
            ctx.transpiledFunctions.push(transpileUserFunctionToJs(info, lines.slice(idx + 1, fnEnd + 1), cfStructure, ctx));
            idx = info.block.endLine + 1;
            continue;
        }
        if (functionsOnly) { idx++; continue; }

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
                const subBody = transpileBlockRangeToJs(lines, br.lineIdx + 1, nextBrLine, cfStructure, indent + '    ', ctx, false);
                if (subBody !== '') innerLines.push(subBody);
                const combinedBody = innerLines.join('\n');

                if (bIdx === 0) {
                    branchChunks.push('if (' + transpileConditionToJs(br.condExpr, ctx, false) + ') {\n' + combinedBody + '\n' + indent + '}');
                } else if (br.kind === 'elseif') {
                    branchChunks.push(' else if (' + transpileConditionToJs(br.condExpr, ctx, false) + ') {\n' + combinedBody + '\n' + indent + '}');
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
            const subBody = transpileBlockRangeToJs(lines, idx + 1, blk.endLine - 1, cfStructure, indent + '    ', ctx, false);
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
            let countNode;

            if (parts.length === 1) {
                countNode = transpileExpressionToJsNode(parts[0], ctx);
            } else {
                const jsLoopVar = toJsVarName(parts[0], ctx);
                countNode = transpileExpressionToJsNode(parts[1], ctx);
                varAssignLine = indent + '    ' + jsLoopVar + ' = _iter_' + loopId + ';\n';
            }

            const maxExpr = countNode.isInt ? countNode.code : ('_rt.forCount(' + countNode.code + ')');
            const subBody = transpileBlockRangeToJs(lines, idx + 1, blk.endLine - 1, cfStructure, indent + '    ', ctx, false);
            const labelPrefix = blk.jsLabel ? (blk.jsLabel + ': ') : '';
            if (blk.isUnclosed) {
                outLines.push(
                    indent + labelPrefix + 'for (let _iter_' + loopId + ' = 1; _iter_' + loopId + ' <= 1 && (' + maxExpr + ') >= 1; _iter_' + loopId + '++) {\n' +
                    varAssignLine + subBody + '\n' + indent + '}'
                );
            } else {
                outLines.push(
                    indent + labelPrefix + 'for (let _iter_' + loopId + ' = 1, _max_' + loopId + ' = ' + maxExpr + '; _iter_' + loopId + ' <= _max_' + loopId + '; _iter_' + loopId + '++) {\n' +
                    varAssignLine + subBody + '\n' + indent + '}'
                );
            }
            idx = blk.endLine + 1;
            continue;
        }

        if (info.kind === 'while_multi') {
            const blk = info.block;
            const condJs = transpileConditionToJs(info.condExpr, ctx, false);
            const subBody = transpileBlockRangeToJs(lines, idx + 1, blk.endLine - 1, cfStructure, indent + '    ', ctx, false);
            const labelPrefix = blk.jsLabel ? (blk.jsLabel + ': ') : '';
            if (blk.isUnclosed) {
                const onceId = ctx.loopCounter++;
                outLines.push(
                    indent + labelPrefix + 'for (let _once_' + onceId + ' = 0; _once_' + onceId + ' < 1 && (' + condJs + '); _once_' + onceId + '++) {\n' +
                    subBody + '\n' + indent + '}'
                );
            } else {
                outLines.push(indent + labelPrefix + 'while (' + condJs + ') {\n' + subBody + '\n' + indent + '}');
            }
            idx = blk.endLine + 1;
            continue;
        }

        if (info.kind === 'after_multi') {
            const blk = info.block;
            const parts = splitTopLevelComma(info.condExpr);
            const ticksCode = transpileExpressionToJs(parts[0] || '1', ctx);
            const nameCode = (parts.length >= 2 && cleanText(parts[1]) !== '') ? transpileExpressionToJs(parts[1], ctx) : '""';
            const subBody = transpileBlockRangeToJs(lines, idx + 1, blk.endLine - 1, cfStructure, indent + '    ', ctx, false);
            const asyncKw = ctx.isAsyncMode ? 'async ' : '';
            outLines.push(indent + '_rt.after(' + ticksCode + ', ' + nameCode + ', ' + asyncKw + '() => {\n' + subBody + '\n' + indent + '});');
            idx = blk.endLine + 1;
            continue;
        }

        if (info.kind === 'end') { idx++; continue; }

        const lineCode = transpileInlineStatementsToJs(lines[idx], idx, indent, ctx);
        if (lineCode !== '') outLines.push(lineCode);
        idx++;
    }

    return outLines.join('\n');
}

function buildVarRegistryObjectLiteral(varKeys, prefix) {
    const pairs = [];
    varKeys.forEach(function(k) {
        const jsId = prefix + k;
        pairs.push(JSON.stringify(k) + ': [() => ' + jsId + ', (_v) => { ' + jsId + ' = _v; }]');
    });
    return '{ ' + pairs.join(', ') + ' }';
}

function transpileUserFunctionToJs(funInfo, bodyLines, parentCf, parentCtx) {
    const fnKey = normalizeCasicIdent(funInfo.funcName || funInfo.funcNameLower);
    const ns = (funInfo.namespacePrefix !== undefined) ? funInfo.namespacePrefix : (parentCtx.currentNamespace || '');
    const fullKey = ns ? (ns + '.' + fnKey) : fnKey;
    const normParams = (funInfo.params || []).map(normalizeCasicIdent);
    const fm = (parentCtx.opt && parentCtx.opt.funcMeta) ? parentCtx.opt.funcMeta[fullKey] : null;

    const fnCtx = {
        inFunction: true,
        currentNamespace: ns,
        currentScopeId: 'fn:' + fullKey,
        trackScopes: true,
        varScopes: parentCtx.varScopes,
        arrScopes: parentCtx.arrScopes,
        dictScopes: parentCtx.dictScopes,
        emittedFuncCalls: parentCtx.emittedFuncCalls,
        isAsyncMode: parentCtx.isAsyncMode,
        needsGameRuntime: parentCtx.needsGameRuntime,
        usesDynamicVar: parentCtx.usesDynamicVar,
        usedBuiltins: parentCtx.usedBuiltins,
        opt: parentCtx.opt,
        fnMeta: fm,
        paramSet: new Set(normParams),
        localVars: new Set(normParams),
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
    const paramInitLines = [];
    for (let i = 0; i < normParams.length; i++) {
        const p = normParams[i];
        const pIsInt = Boolean(fm && parentCtx.opt && parentCtx.opt.enabled && !parentCtx.usesDynamicVar && fm.paramTypes[i] === 'INT');
        if (pIsInt) {
            paramInitLines.push('    if (_l_' + p + ' === undefined) _l_' + p + ' = 0;');
        } else {
            paramInitLines.push('    _l_' + p + ' = (_l_' + p + ' === undefined) ? "" : _rt.toVarStr(_l_' + p + ');');
        }
    }

    const bodyIndent = parentCtx.usesDynamicVar ? '        ' : '    ';
    let bodyCode = '';
    if (funInfo.kind === 'fun_single') {
        bodyCode = transpileInlineStatementsToJs(funInfo.inlineCode, 0, bodyIndent, fnCtx);
    } else {
        const fnCf = buildControlFlowStructure(bodyLines, 1, false, ns, '');
        fnCtx.cfStructure = fnCf;
        preScanSymbolsForTranspile(bodyLines, fnCf, fnCtx, false);
        bodyCode = transpileBlockRangeToJs(bodyLines, 0, bodyLines.length - 1, fnCf, bodyIndent, fnCtx, false);
    }

    if (fnCtx.needsGameRuntime) parentCtx.needsGameRuntime = true;
    if (fnCtx.usesDynamicVar) parentCtx.usesDynamicVar = true;
    parentCtx.loopCounter = fnCtx.loopCounter;
    parentCtx.labelCounter = fnCtx.labelCounter;

    const localDeclChunks = [];
    fnCtx.localVars.forEach(function(v) {
        if (!fnCtx.paramSet.has(v)) {
            const vIsInt = Boolean(fm && parentCtx.opt && parentCtx.opt.enabled && !parentCtx.usesDynamicVar && fm.localVars[v] && fm.localVars[v].type === 'INT');
            localDeclChunks.push('_l_' + v + ' = ' + (vIsInt ? '0' : '""'));
        }
    });
    fnCtx.localArrays.forEach(function(a) { localDeclChunks.push('_la_' + a + ' = []'); });
    fnCtx.localDicts.forEach(function(d) { localDeclChunks.push('_ld_' + d + ' = {}'); });

    const paramInitBlock = paramInitLines.length > 0 ? (paramInitLines.join('\n') + '\n') : '';
    const asyncPrefix = parentCtx.isAsyncMode ? 'async ' : '';
    const defaultRet = (fm && parentCtx.opt && parentCtx.opt.enabled && !parentCtx.usesDynamicVar && fm.retType === 'INT') ? '0' : '""';

    return {
        fullKey: fullKey,
        render: function(extraScopedVars) {
            const allLocalDecls = localDeclChunks.slice();
            if (Array.isArray(extraScopedVars)) {
                for (let i = 0; i < extraScopedVars.length; i++) {
                    const ev = extraScopedVars[i];
                    const initVal = (typeof getOptVarType === 'function' && getOptVarType(ev, parentCtx) === 'INT') ? '0' : '""';
                    allLocalDecls.push('_v_' + ev + ' = ' + initVal);
                }
            }
            const localDeclLine = allLocalDecls.length > 0 ? ('    let ' + allLocalDecls.join(', ') + ';\n') : '';

            if (parentCtx.usesDynamicVar) {
                const localReg = buildVarRegistryObjectLiteral(fnCtx.localVars, '_l_');
                return asyncPrefix + 'function ' + toJsFuncName(fullKey) + '(' + paramDecls.join(', ') + ') {\n' +
                       paramInitBlock + localDeclLine +
                       '    _rt.pushLocalScope(' + localReg + ');\n    try {\n' +
                       bodyCode + '\n        return "";\n    } finally {\n        _rt.popLocalScope();\n    }\n}';
            }

            return asyncPrefix + 'function ' + toJsFuncName(fullKey) + '(' + paramDecls.join(', ') + ') {\n' +
                   paramInitBlock + localDeclLine + bodyCode + '\n    return ' + defaultRet + ';\n}';
        }
    };
}

function buildCasicSourceCommentBlock(parsedFiles) {
    if (!parsedFiles || parsedFiles.length === 0) return '';
    const ordered = parsedFiles.slice().sort(function(a, b) {
        if (a.isEntry !== b.isEntry) return a.isEntry ? -1 : 1;
        return a.file.path.localeCompare(b.file.path, 'ja');
    });
    const out = [
        '// ==========================================',
        ordered.length === 1 ? ('// CASIC Source Code (' + ordered[0].file.path + ')') : '// CASIC Source Code',
        '// =========================================='
    ];
    for (let i = 0; i < ordered.length; i++) {
        const pf = ordered[i];
        if (ordered.length > 1) {
            if (i > 0) out.push('//');
            out.push('// --- ' + pf.file.path + ' ---');
        }
        for (let l = 0; l < pf.lines.length; l++) {
            const line = pf.lines[l];
            out.push(line === '' ? '//' : ('// ' + line));
        }
    }
    return out.join('\n');
}

function collectExportAssetsForTranspile(exportFormat) {
    const textsMap = {};
    const embeddedImages = {};
    const embeddedAudios = {};
    const fontFaces = [];
    const zipEntries = [];

    if (typeof casicFs === 'undefined') {
        return { textsMap, embeddedAssets: null, fontFaces, zipEntries };
    }

    const allNodes = casicFs.getAllAssetNodesForExport();
    let fontIdx = 1;

    for (let i = 0; i < allNodes.length; i++) {
        const node = allNodes[i];
        const lowerPath = node.path.toLowerCase();

        if (node.assetKind === 'text' || node.assetKind === 'casic') {
            textsMap[lowerPath] = String(node.content || '');
            if (exportFormat === 'zip' && node.assetKind === 'text') zipEntries.push({ path: node.path, data: String(node.content || '') });
        } else if (node.assetKind === 'image') {
            if (exportFormat === 'html' && node.dataUrl) embeddedImages[lowerPath] = node.dataUrl;
            if (exportFormat === 'zip' && node.bytes) zipEntries.push({ path: node.path, data: node.bytes });
        } else if (node.assetKind === 'audio') {
            if (exportFormat === 'html' && node.dataUrl) embeddedAudios[lowerPath] = node.dataUrl;
            if (exportFormat === 'zip' && node.bytes) zipEntries.push({ path: node.path, data: node.bytes });
        } else if (node.assetKind === 'font') {
            const familyName = 'CasicExportFont_' + (fontIdx++);
            const noExt = lowerPath.replace(/\.(ttf|otf|woff2|woff)$/i, '');
            const srcUrl = (exportFormat === 'html' && node.dataUrl) ? node.dataUrl : node.path;
            fontFaces.push({ family: familyName, key: lowerPath, noExtKey: noExt, srcUrl: srcUrl });
            if (exportFormat === 'zip' && node.bytes) zipEntries.push({ path: node.path, data: node.bytes });
        } else if (exportFormat === 'zip' && node.bytes) {
            zipEntries.push({ path: node.path, data: node.bytes });
        }
    }

    const embeddedFonts = {};
    for (let i = 0; i < fontFaces.length; i++) {
        embeddedFonts[fontFaces[i].key] = fontFaces[i].family;
        if (fontFaces[i].noExtKey) embeddedFonts[fontFaces[i].noExtKey] = fontFaces[i].family;
    }

    const embeddedAssets = (exportFormat === 'html')
        ? { images: embeddedImages, audios: embeddedAudios, fonts: embeddedFonts }
        : { images: {}, audios: {}, fonts: embeddedFonts };

    return { textsMap, embeddedAssets, fontFaces, zipEntries };
}

function buildDeclBlockLines(varKeys, arrKeys, dictKeys, ctx) {
    const lines = [];
    if (varKeys.length > 0) {
        const vList = varKeys.map(function(v) {
            const initVal = (typeof getOptVarType === 'function' && getOptVarType(v, ctx) === 'INT') ? '0' : '""';
            return '_v_' + v + ' = ' + initVal;
        });
        lines.push('let ' + vList.join(', ') + ';');
    }
    if (arrKeys.length > 0) {
        const aList = arrKeys.map(function(a) { return '_a_' + a + ' = []'; });
        lines.push('let ' + aList.join(', ') + ';');
    }
    if (dictKeys.length > 0) {
        const dList = dictKeys.map(function(d) { return '_d_' + d + ' = {}'; });
        lines.push('let ' + dList.join(', ') + ';');
    }
    return lines;
}

function transpileCasicToJs(includeRuntime, exportFormat, includeSourceComment) {
    const fmt = exportFormat || 'js';
    const inputEl = document.getElementById('input-data');

    let casicFiles = [];
    let entryFile = null;

    if (typeof casicFs !== 'undefined') {
        casicFiles = casicFs.getAllCasicFiles();
        entryFile = casicFs.getEntryCasicFile();
    } else {
        const codeEl = document.getElementById('code');
        const mainRaw = codeEl ? String(codeEl.value) : '';
        entryFile = { id: 'main', path: 'main.casic', namespacePrefix: '', content: mainRaw };
        casicFiles = [entryFile];
    }

    if (!entryFile) {
        entryFile = { id: 'empty', path: 'main.casic', namespacePrefix: '', content: '' };
        casicFiles = [entryFile];
    }

    const ctx = {
        inFunction: false,
        currentNamespace: entryFile.namespacePrefix || '',
        currentScopeId: '__main__',
        trackScopes: false,
        varScopes: Object.create(null),
        arrScopes: Object.create(null),
        dictScopes: Object.create(null),
        emittedFuncCalls: Object.create(null),
        isAsyncMode: false,
        needsGameRuntime: false,
        usesDynamicVar: false,
        usedBuiltins: new Set(),
        opt: null,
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

    const cfWarnings = [];
    const parsedFiles = casicFiles.map(function(f) {
        const lines = stripZeroWidthChars(f.content).split('\r\n').join('\n').split('\n');
        const cf = buildControlFlowStructure(lines, 1, false, f.namespacePrefix || '', f.path);
        if (cf.errors.length > 0) {
            for (let eIdx = 0; eIdx < cf.errors.length; eIdx++) cfWarnings.push(cf.errors[eIdx]);
        }
        return { file: f, isEntry: (f.id === entryFile.id), lines: lines, cf: cf };
    });

    for (let i = 0; i < parsedFiles.length; i++) {
        const pf = parsedFiles[i];
        ctx.currentNamespace = pf.file.namespacePrefix || '';
        ctx.cfStructure = pf.cf;
        preScanSymbolsForTranspile(pf.lines, pf.cf, ctx, !pf.isEntry);
    }

    // パス1.5: 楽観的固定点型推論＆インライン展開解析
    if (typeof analyzeProgramForOptimization === 'function') {
        ctx.opt = analyzeProgramForOptimization(parsedFiles, ctx);
    }

    ctx.trackScopes = true;

    // パス2: 非エントリーファイルの関数定義をトランスパイル
    for (let i = 0; i < parsedFiles.length; i++) {
        const pf = parsedFiles[i];
        if (pf.isEntry) continue;
        ctx.currentNamespace = pf.file.namespacePrefix || '';
        ctx.currentScopeId = '__main__';
        ctx.cfStructure = pf.cf;
        transpileBlockRangeToJs(pf.lines, 0, pf.lines.length - 1, pf.cf, '        ', ctx, true);
    }

    // パス3: エントリーファイルのメイン処理＆関数定義をトランスパイル
    const entryParsed = parsedFiles.find(p => p.isEntry) || parsedFiles[0];
    ctx.currentNamespace = entryParsed.file.namespacePrefix || '';
    ctx.currentScopeId = '__main__';
    ctx.cfStructure = entryParsed.cf;
    const mainBodyCode = transpileBlockRangeToJs(entryParsed.lines, 0, entryParsed.lines.length - 1, entryParsed.cf, '        ', ctx, false);

    // パス4: 到達可能な非インライン関数の決定と、変数の関数ローカル化振り分け
    const canLocalize = Boolean(!ctx.usesDynamicVar && ctx.opt && ctx.opt.enabled);
    const reachableFuncs = new Set();

    if (canLocalize) {
        const queue = ['__main__'];
        const visited = new Set(['__main__']);
        while (queue.length > 0) {
            const sc = queue.shift();
            const callees = ctx.emittedFuncCalls[sc];
            if (!callees) continue;
            callees.forEach(function(fk) {
                if (!reachableFuncs.has(fk)) {
                    reachableFuncs.add(fk);
                    const fSc = 'fn:' + fk;
                    if (!visited.has(fSc)) {
                        visited.add(fSc);
                        queue.push(fSc);
                    }
                }
            });
        }
    } else {
        for (let i = 0; i < ctx.transpiledFunctions.length; i++) {
            reachableFuncs.add(ctx.transpiledFunctions[i].fullKey);
        }
    }

    const activeScopes = new Set(['__main__']);
    reachableFuncs.forEach(function(fk) { activeScopes.add('fn:' + fk); });

    const topLevelVars = [], mainLocalVars = [];
    const funcLocalVarsMap = Object.create(null);
    const topLevelArrays = [], mainLocalArrays = [];
    const topLevelDicts = [], mainLocalDicts = [];

    ctx.globalVars.forEach(function(v) {
        if (!canLocalize) {
            topLevelVars.push(v);
            return;
        }
        const scSet = ctx.varScopes[v];
        const usedIn = scSet ? Array.from(scSet).filter(function(s) { return activeScopes.has(s); }) : [];
        if (usedIn.length === 0) return;
        if (usedIn.length === 1) {
            if (usedIn[0] === '__main__') {
                mainLocalVars.push(v);
                return;
            }
            if (usedIn[0].startsWith('fn:')) {
                const fk = usedIn[0].slice(3);
                const fm = ctx.opt.funcMeta[fk];
                if (fm && !fm.isRecursive && typeof isVarAlwaysDefBeforeUseInFunc === 'function' && isVarAlwaysDefBeforeUseInFunc(fm, v)) {
                    if (!funcLocalVarsMap[fk]) funcLocalVarsMap[fk] = [];
                    funcLocalVarsMap[fk].push(v);
                    return;
                }
            }
        }
        topLevelVars.push(v);
    });

    ctx.globalArrays.forEach(function(a) {
        if (!canLocalize) {
            topLevelArrays.push(a);
            return;
        }
        const scSet = ctx.arrScopes[a];
        const usedIn = scSet ? Array.from(scSet).filter(function(s) { return activeScopes.has(s); }) : [];
        if (usedIn.length === 0) return;
        if (usedIn.length === 1 && usedIn[0] === '__main__') {
            mainLocalArrays.push(a);
        } else {
            topLevelArrays.push(a);
        }
    });

    ctx.globalDicts.forEach(function(d) {
        if (!canLocalize) {
            topLevelDicts.push(d);
            return;
        }
        const scSet = ctx.dictScopes[d];
        const usedIn = scSet ? Array.from(scSet).filter(function(s) { return activeScopes.has(s); }) : [];
        if (usedIn.length === 0) return;
        if (usedIn.length === 1 && usedIn[0] === '__main__') {
            mainLocalDicts.push(d);
        } else {
            topLevelDicts.push(d);
        }
    });

    const topDeclLines = buildDeclBlockLines(topLevelVars, topLevelArrays, topLevelDicts, ctx);
    if (ctx.usesDynamicVar) {
        topDeclLines.push('_rt.regGlobalVars(' + buildVarRegistryObjectLiteral(ctx.globalVars, '_v_') + ');');
    }
    const mainDeclLines = buildDeclBlockLines(mainLocalVars, mainLocalArrays, mainLocalDicts, ctx);

    const renderedFuncs = [];
    for (let i = 0; i < ctx.transpiledFunctions.length; i++) {
        const entry = ctx.transpiledFunctions[i];
        if (!reachableFuncs.has(entry.fullKey)) continue;
        renderedFuncs.push(entry.render(funcLocalVarsMap[entry.fullKey] || []));
    }

    const isHtmlLike = (fmt === 'html' || fmt === 'zip');
    const shouldIncludeRt = includeRuntime || isHtmlLike;
    const shouldIncludeGame = ctx.needsGameRuntime || isHtmlLike;
    const exportBundle = collectExportAssetsForTranspile(fmt);
    const sections = [];

    if (includeSourceComment) {
        const srcBlock = buildCasicSourceCommentBlock(parsedFiles);
        if (srcBlock !== '') sections.push(srcBlock);
    }
    if (shouldIncludeRt) {
        const initIn = inputEl ? String(inputEl.value).split('\r\n').join('\n') : '';
        sections.push(buildStandaloneRuntimeJsCode(initIn, exportBundle.textsMap, shouldIncludeGame, ctx.usedBuiltins, {
            embeddedAssets: exportBundle.embeddedAssets,
            usesDynamicVar: ctx.usesDynamicVar
        }));
    }

    const modeComment = ctx.isAsyncMode ? 'Async Mode' : 'Sync Mode';
    const rtComment = shouldIncludeGame ? 'Full Game/Gfx Runtime' : 'Slim AtCoder Runtime';
    const optComment = (ctx.opt && ctx.opt.enabled) ? 'Typed-Opt ON' : 'Dynamic Safe';
    sections.push('// ==========================================');
    sections.push('// Transpiled CASIC Code [' + modeComment + ' / ' + rtComment + ' / ' + optComment + ' / Entry: ' + entryFile.path + ']');
    sections.push('// ==========================================');

    if (cfWarnings.length > 0) {
        sections.push(cfWarnings.map(function(w) { return '// [警告] ' + w; }).join('\n'));
    }
    if (topDeclLines.length > 0) sections.push(topDeclLines.join('\n'));
    if (renderedFuncs.length > 0) sections.push(renderedFuncs.join('\n\n'));

    const asyncKw = ctx.isAsyncMode ? 'async ' : '';
    const mainLines = [asyncKw + 'function _casic_main() {'];
    for (let i = 0; i < mainDeclLines.length; i++) {
        mainLines.push('    ' + mainDeclLines[i]);
    }
    mainLines.push(
        '    try {',
        mainBodyCode || '        // (コードなし)',
        '    } catch (_e) {',
        '        if (!_e || !_e.__casicExit) throw _e;',
        '    } finally {',
        '        _rt.flushOutput();',
        '    }',
        '}',
        '_casic_main();'
    );
    sections.push(mainLines.join('\n'));

    const rawJsCode = sections.join('\n\n');
    const finalHtmlOrJs = isHtmlLike ? buildStandaloneHtmlDocument(rawJsCode, exportBundle.fontFaces) : rawJsCode;
    const zipAllEntries = (fmt === 'zip') ? [{ path: 'index.html', data: finalHtmlOrJs }].concat(exportBundle.zipEntries) : [];

    return {
        code: finalHtmlOrJs,
        isAsyncMode: ctx.isAsyncMode,
        needsGameRuntime: shouldIncludeGame,
        usesDynamicVar: ctx.usesDynamicVar,
        format: fmt,
        zipEntries: zipAllEntries,
        warnings: cfWarnings
    };
}

let lastTranspileResult = null;

function refreshTranspiledJsUI() {
    const outEl = document.getElementById('js-transpile-output');
    const chkRtEl = document.getElementById('js-include-runtime');
    const chkRtWrap = document.getElementById('js-include-runtime-wrap');
    const chkSrcEl = document.getElementById('js-include-source');
    const dlBtn = document.getElementById('btn-download-transpiled');
    const statusEl = document.getElementById('js-transpile-status');
    if (!outEl) return;

    try {
        const fmt = currentTranspileFormat;
        if (chkRtEl) {
            if (fmt === 'html' || fmt === 'zip') {
                chkRtEl.checked = true;
                chkRtEl.disabled = true;
                if (chkRtWrap) chkRtWrap.style.opacity = '0.55';
            } else {
                chkRtEl.disabled = false;
                if (chkRtWrap) chkRtWrap.style.opacity = '1';
            }
        }
        if (dlBtn) {
            if (fmt === 'html') dlBtn.textContent = '💾 .html保存';
            else if (fmt === 'zip') dlBtn.textContent = '📦 .zip保存';
            else dlBtn.textContent = '💾 .js保存';
        }

        const includeRuntime = chkRtEl ? chkRtEl.checked : true;
        const includeSource = chkSrcEl ? chkSrcEl.checked : false;
        const res = transpileCasicToJs(includeRuntime, fmt, includeSource);
        lastTranspileResult = res;

        if (fmt === 'zip') {
            const fileListHeader =
                '<!-- ==========================================\n' +
                '  ZIPパッケージ内容 (' + res.zipEntries.length + ' ファイル):\n' +
                res.zipEntries.map(function(e) { return '   - ' + e.path; }).join('\n') + '\n' +
                '  ※ 右上の「📦 .zip保存」ボタンで一括ダウンロードできます\n' +
                '  以下は同梱される index.html のプレビューです\n' +
                '========================================== -->\n\n';
            outEl.value = fileListHeader + res.code;
        } else {
            outEl.value = res.code;
        }

        if (statusEl) {
            const hasWarn = res.warnings && res.warnings.length > 0;
            statusEl.style.color = hasWarn ? '#dcdcaa' : '#4ec9b0';
            const fmtBadge = fmt === 'zip'
                ? ('ZIP (' + res.zipEntries.length + 'ファイル)')
                : (fmt === 'html' ? 'HTML単体' : (res.needsGameRuntime ? 'フルJS' : '軽量JS'));
            const modeBadge = res.isAsyncMode ? '非同期(async)' : '同期(sync)';
            const warnNote = hasWarn ? (' / ⚠ ' + res.warnings.length + '件の未閉じ等あり') : '';
            statusEl.textContent = '✓ 変換完了 [' + fmtBadge + ' / ' + modeBadge + ' / ' + res.code.split('\n').length + '行' + warnNote + ']';
        }
    } catch (e) {
        lastTranspileResult = null;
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

    const textToCopy = (lastTranspileResult && lastTranspileResult.code) ? lastTranspileResult.code : outEl.value;
    if (typeof copyTextToClipboard === 'function') {
        copyTextToClipboard(textToCopy, window, function() {
            if (statusEl) {
                statusEl.style.color = '#4ec9b0';
                statusEl.textContent = '✓ クリップボードにコピーしました！';
            }
        });
    } else if (navigator.clipboard) {
        navigator.clipboard.writeText(textToCopy);
        if (statusEl) statusEl.textContent = '✓ クリップボードにコピーしました！';
    }
}

function downloadTranspiledJs() {
    if (!lastTranspileResult) refreshTranspiledJsUI();
    if (!lastTranspileResult) return;

    const fmt = lastTranspileResult.format;
    if (fmt === 'zip') {
        if (typeof casicZip !== 'undefined') {
            casicZip.downloadZip('casic-project.zip', lastTranspileResult.zipEntries);
        } else {
            alert('ZIP生成モジュール (casic-zip.js) が読み込まれていません。');
        }
        return;
    }

    const isHtml = (fmt === 'html');
    const mimeType = isHtml ? 'text/html;charset=utf-8' : 'text/javascript;charset=utf-8';
    const fileName = isHtml ? 'casic-app.html' : 'casic-program.js';

    const blob = new Blob([lastTranspileResult.code], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}