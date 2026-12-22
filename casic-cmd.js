// ==========================================
// 1. 命令引数解析ヘルパー
// ==========================================

function matchAssignmentOp(str) {
    for (const op of ASSIGN_OPS) {
        if (str.startsWith(op)) {
            if (op === '=' && str.startsWith('==')) continue;
            return op;
        }
    }
    return null;
}

function splitCommandTargetArgs(str) {
    const s = cleanText(str);
    if (s === '') return [];
    return splitTopLevelComma(s);
}

function readCommandWordLength(str) {
    if (!str || !isAsciiAlpha(str[0])) return 0;
    let i = 1;
    while (i < str.length && (isAsciiAlpha(str[i]) || str[i] === '_')) {
        i++;
    }
    return i;
}

function parseCommandOptionAndTarget(restRaw) {
    const trimmed = cleanText(restRaw);
    if (trimmed.startsWith('(')) {
        const paren = extractParenHead(trimmed);
        if (paren && paren.after !== '') {
            return { optStr: paren.inside, targetStr: paren.after };
        }
    }
    return { optStr: null, targetStr: trimmed };
}

function parseArrayTargetSpec(argStr) {
    const s = cleanText(argStr);
    const openIdx = s.indexOf('[');
    if (openIdx === -1) {
        return { name: s, hasExplicitBrackets: false, bracketInside: null };
    }
    const name = cleanText(s.slice(0, openIdx));
    const closeIdx = s.lastIndexOf(']');
    const inside = closeIdx > openIdx ? cleanText(s.slice(openIdx + 1, closeIdx)) : '';
    return {
        name: name,
        hasExplicitBrackets: true,
        bracketInside: inside
    };
}

function parseRangeOrIndexSpec(specStr, defaultN1, defaultN2) {
    if (specStr === null || specStr === undefined || cleanText(specStr) === '') {
        return { isSpecified: false, isRange: false, n: null, n1: defaultN1, n2: defaultN2 };
    }
    const s = cleanText(specStr);
    if (s.indexOf(':') !== -1) {
        const parts = s.split(':');
        const n1 = cleanText(parts[0]) !== '' ? Math.trunc(toCasicNum(evaluateExpression(parts[0]))) : defaultN1;
        const n2 = cleanText(parts[1]) !== '' ? Math.trunc(toCasicNum(evaluateExpression(parts[1]))) : defaultN2;
        return { isSpecified: true, isRange: true, n: n1, n1: n1, n2: n2 };
    }
    const commaParts = splitTopLevelComma(s);
    if (commaParts.length >= 2) {
        const n1 = cleanText(commaParts[0]) !== '' ? Math.trunc(toCasicNum(evaluateExpression(commaParts[0]))) : defaultN1;
        const n2 = cleanText(commaParts[1]) !== '' ? Math.trunc(toCasicNum(evaluateExpression(commaParts[1]))) : defaultN2;
        return { isSpecified: true, isRange: true, n: n1, n1: n1, n2: n2 };
    }
    const n = Math.trunc(toCasicNum(evaluateExpression(s)));
    return { isSpecified: true, isRange: false, n: n, n1: n, n2: n };
}

function ensureGameModeForAsync(cmdName, lineNum) {
    if (!state.isGameMode) {
        state.isGameMode = true;
        state.warnings.push('[Line ' + lineNum + '] [警告] game命令を宣言せずに非同期命令 (' + cmdName + ') が実行されたため、自動でgame命令を有効化しました');
    }
}

function pushMissingAssetWarning(kindLabel, rawName, lineNum) {
    const prefix = lineNum ? ('[Line ' + lineNum + '] ') : '';
    const msg = prefix + '[警告] ' + kindLabel + ' "' + rawName + '" が読み込まれていません。画像・音声・フォント・外部テキストは自動保存されないため、「保存」タブからプロジェクトファイル (.casicp) を再読み込みするかファイルをインポートしてください。';
    if (state.warnings.indexOf(msg) === -1) {
        state.warnings.push(msg);
    }
}

function isBuiltinFontName(rawFont) {
    const f = cleanText(rawFont || '').toLowerCase();
    return f === '' || f === 'sans-serif' || f === 'monospace' || f === 'serif' || f === 'cursive' ||
           f === 'pixel' || f === 'dotgothic16' || f === 'marugo' || f === 'zen maru gothic';
}

// ==========================================
// 2. 動的変数(var)・辞書・配列・変数の代入命令
// ==========================================

function tryExecuteDynamicVarAssignment(trimmed) {
    if (!trimmed || trimmed.length < 5) return null;
    if (trimmed.slice(0, 3).toLowerCase() !== 'var') return null;

    const afterVar = trimmed.slice(3);
    if (afterVar.length === 0 || (!isSpaceChar(afterVar[0]) && afterVar[0] !== '(')) return null;

    const paren = extractParenHead(afterVar);
    if (!paren) return null;

    const op = matchAssignmentOp(paren.after);
    if (!op) return null;

    const varKey = validateDynamicVarName(evaluateExpression(paren.inside));
    const rhsRaw = cleanText(paren.after.slice(op.length));
    const currentVal = getVarByKey(varKey);

    if (op === '=') {
        const val = rhsRaw === '' ? "" : evaluateExpression(rhsRaw);
        setVarByKey(varKey, val);
        return { executed: true };
    }
    if (op === '+=') {
        const rhsVal = rhsRaw === '' ? 1 : evaluateExpression(rhsRaw);
        setVarByKey(varKey, applyNumericBinaryOp(currentVal, rhsVal, '+'));
        return { executed: true };
    }
    if (op === '-=') {
        const rhsVal = rhsRaw === '' ? 1 : evaluateExpression(rhsRaw);
        setVarByKey(varKey, applyNumericBinaryOp(currentVal, rhsVal, '-'));
        return { executed: true };
    }
    if (op === '&=') {
        const rhsVal = rhsRaw === '' ? "" : evaluateExpression(rhsRaw);
        setVarByKey(varKey, toDisplayString(currentVal) + toDisplayString(rhsVal));
        return { executed: true };
    }
    if (op === '*=') {
        const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
        setVarByKey(varKey, applyNumericBinaryOp(currentVal, rhsVal, '*'));
        return { executed: true };
    }
    if (op === '/=') {
        const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
        setVarByKey(varKey, applyNumericBinaryOp(currentVal, rhsVal, '/'));
        return { executed: true };
    }
    if (op === '/.=') {
        const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
        setVarByKey(varKey, applyNumericBinaryOp(currentVal, rhsVal, '/.'));
        return { executed: true };
    }
    if (op === '%=') {
        const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
        setVarByKey(varKey, applyNumericBinaryOp(currentVal, rhsVal, '%'));
        return { executed: true };
    }
    return null;
}

function tryExecuteDictBraceAssignment(trimmed, lineNum) {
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

    if (op === '=') {
        if (rhsRaw === '') {
            setDict(dictName, {});
            return { executed: true };
        }
        const evaluated = evaluateExpression(rhsRaw);
        const parsed = parseCasicJsonToDict(evaluated);
        if (!parsed.valid) {
            state.warnings.push('[Line ' + lineNum + '] [警告] 辞書 "' + dictName + '{}" に無効なJSONが指定されたため、{}で初期化しました');
            setDict(dictName, {});
        } else {
            setDict(dictName, parsed.dict);
        }
        return { executed: true };
    }

    if (op === '+=') {
        if (!hasDict(dictName)) {
            throw new Error('辞書 "' + dictName + '{}" はまだ宣言されていません');
        }
        const currentDict = cloneDictDeep(getDict(dictName));
        if (rhsRaw === '') return { executed: true };

        let addDictObj = {};
        if (rhsRaw.endsWith('{}') && isValidVarIdentifier(rhsRaw.slice(0, -2))) {
            const d2Name = rhsRaw.slice(0, -2);
            if (!hasDict(d2Name)) {
                throw new Error('追加元の辞書 "' + d2Name + '{}" は宣言されていません');
            }
            addDictObj = getDict(d2Name);
        } else {
            const evaluated = evaluateExpression(rhsRaw);
            const parsed = parseCasicJsonToDict(evaluated);
            if (!parsed.valid) {
                throw new Error('辞書に追加するJSONが無効です: ' + rhsRaw);
            }
            addDictObj = parsed.dict;
        }

        const keys = Object.keys(addDictObj);
        for (let k = 0; k < keys.length; k++) {
            currentDict[keys[k]] = addDictObj[keys[k]];
        }
        setDict(dictName, currentDict);
        return { executed: true };
    }

    throw new Error('辞書 ' + dictName + '{} に対する "' + op + '" 代入は定義されていません');
}

function tryExecuteBracketAssignment(trimmed) {
    let i = 0;
    if (!isVarStartChar(trimmed[0])) return null;
    i++;
    while (i < trimmed.length && isIdentPartChar(trimmed[i])) i++;
    const targetName = trimmed.slice(0, i);

    while (i < trimmed.length && isSpaceChar(trimmed[i])) i++;
    if (trimmed[i] !== '[') return null;

    let depth = 0;
    let quoteChar = null;
    let closeBracketIdx = -1;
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
                if (depth === 0) {
                    closeBracketIdx = j;
                    break;
                }
            }
        }
    }
    if (closeBracketIdx === -1) return null;

    const insideBracket = cleanText(trimmed.slice(i + 1, closeBracketIdx));
    const afterBracket = cleanText(trimmed.slice(closeBracketIdx + 1));

    const op = matchAssignmentOp(afterBracket);
    if (!op) return null;

    const rhsRaw = cleanText(afterBracket.slice(op.length));

    if (hasDict(targetName)) {
        if (insideBracket === '') {
            throw new Error('名前 "' + targetName + '" は辞書として宣言されているため、配列 "' + targetName + '[]" としては使用できません');
        }
        const keyVal = toDisplayString(evaluateExpression(insideBracket));
        const dictObj = cloneDictDeep(getDict(targetName));
        const oldVal = Object.prototype.hasOwnProperty.call(dictObj, keyVal) ? dictObj[keyVal] : "";

        if (op === '=') {
            const val = rhsRaw === '' ? "" : evaluateExpression(rhsRaw);
            dictObj[keyVal] = Array.isArray(val) ? formatArrayAsCasicString(val) : toVarStorage(val);
        } else if (op === '+=') {
            const rhsVal = rhsRaw === '' ? 1 : evaluateExpression(rhsRaw);
            dictObj[keyVal] = applyNumericBinaryOp(oldVal, rhsVal, '+');
        } else if (op === '-=') {
            const rhsVal = rhsRaw === '' ? 1 : evaluateExpression(rhsRaw);
            dictObj[keyVal] = applyNumericBinaryOp(oldVal, rhsVal, '-');
        } else if (op === '&=') {
            const rhsVal = rhsRaw === '' ? "" : evaluateExpression(rhsRaw);
            dictObj[keyVal] = toDisplayString(oldVal) + toDisplayString(rhsVal);
        } else if (op === '*=') {
            const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
            dictObj[keyVal] = applyNumericBinaryOp(oldVal, rhsVal, '*');
        } else if (op === '/=') {
            const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
            dictObj[keyVal] = applyNumericBinaryOp(oldVal, rhsVal, '/');
        } else if (op === '/.=') {
            const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
            dictObj[keyVal] = applyNumericBinaryOp(oldVal, rhsVal, '/.');
        } else if (op === '%=') {
            const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
            dictObj[keyVal] = applyNumericBinaryOp(oldVal, rhsVal, '%');
        }
        setDict(targetName, dictObj);
        return { executed: true };
    }

    if (insideBracket === '') {
        if (op === '=') {
            if (rhsRaw === '') {
                setArray(targetName, []);
            } else {
                const evaluated = evaluateExpression(rhsRaw);
                setArray(targetName, coerceToArray(evaluated));
            }
            return { executed: true };
        }
        if (op === '+=') {
            const currentArr = cloneArrayDeep(getArray(targetName));
            const val = rhsRaw === '' ? "" : evaluateExpression(rhsRaw);
            currentArr.push(Array.isArray(val) ? cloneArrayDeep(val) : toVarStorage(val));
            setArray(targetName, currentArr);
            return { executed: true };
        }
        throw new Error('配列全体 a[] に対する "' + op + '" 代入は定義されていません');
    }

    // カンマ区切りまたはセミコロン区切り（逆順展開）の添字リストを解析
    const parsedIndices = parseBracketIndexExprList(insideBracket);
    const indexExprs = parsedIndices.exprs;
    const indices = indexExprs.map(function(expr) {
        const v = evaluateExpression(expr);
        const parsedNum = parseCasicNumber(v);
        if (!parsedNum.isValidNum) {
            throw new Error('辞書 "' + targetName + '{}" が未宣言であるか、配列の要素番号に数値以外が指定されています: ' + expr);
        }
        return Math.trunc(parsedNum.num);
    });

    for (let k = 0; k < indices.length; k++) {
        if (indices[k] < 1) {
            throw new Error('配列の要素番号には1以上の整数を指定してください (指定値: ' + indices[k] + ')');
        }
    }

    const rootArr = cloneArrayDeep(getArray(targetName));
    let cur = rootArr;

    for (let k = 0; k < indices.length - 1; k++) {
        const idx = indices[k];
        while (cur.length < idx) {
            cur.push("");
        }
        if (!Array.isArray(cur[idx - 1])) {
            if (cur[idx - 1] === "") {
                cur[idx - 1] = [];
            } else {
                cur[idx - 1] = [cur[idx - 1]];
            }
        }
        cur = cur[idx - 1];
    }

    const lastIdx = indices[indices.length - 1];
    while (cur.length < lastIdx) {
        cur.push("");
    }

    const oldVal = Array.isArray(cur[lastIdx - 1]) ? formatArrayAsCasicString(cur[lastIdx - 1]) : cur[lastIdx - 1];

    if (op === '=') {
        const val = rhsRaw === '' ? "" : evaluateExpression(rhsRaw);
        cur[lastIdx - 1] = Array.isArray(val) ? cloneArrayDeep(val) : toVarStorage(val);
    } else if (op === '+=') {
        const rhsVal = rhsRaw === '' ? 1 : evaluateExpression(rhsRaw);
        cur[lastIdx - 1] = applyNumericBinaryOp(oldVal, rhsVal, '+');
    } else if (op === '-=') {
        const rhsVal = rhsRaw === '' ? 1 : evaluateExpression(rhsRaw);
        cur[lastIdx - 1] = applyNumericBinaryOp(oldVal, rhsVal, '-');
    } else if (op === '&=') {
        const rhsVal = rhsRaw === '' ? "" : evaluateExpression(rhsRaw);
        cur[lastIdx - 1] = toDisplayString(oldVal) + toDisplayString(rhsVal);
    } else if (op === '*=') {
        const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
        cur[lastIdx - 1] = applyNumericBinaryOp(oldVal, rhsVal, '*');
    } else if (op === '/=') {
        const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
        cur[lastIdx - 1] = applyNumericBinaryOp(oldVal, rhsVal, '/');
    } else if (op === '/.=') {
        const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
        cur[lastIdx - 1] = applyNumericBinaryOp(oldVal, rhsVal, '/.');
    } else if (op === '%=') {
        const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
        cur[lastIdx - 1] = applyNumericBinaryOp(oldVal, rhsVal, '%');
    }

    setArray(targetName, rootArr);
    return { executed: true };
}

function tryExecuteVariableAssignment(trimmed) {
    let i = 0;
    if (!isVarStartChar(trimmed[0])) return null;
    i++;
    while (i < trimmed.length && isIdentPartChar(trimmed[i])) {
        i++;
    }

    const varName = trimmed.slice(0, i);
    if (!isValidVarIdentifier(varName)) return null;

    while (i < trimmed.length && isSpaceChar(trimmed[i])) {
        i++;
    }

    const rest = trimmed.slice(i);
    const op = matchAssignmentOp(rest);
    if (!op) return null;

    const rhsRaw = cleanText(rest.slice(op.length));
    const currentVal = getVar(varName);

    if (op === '=') {
        const val = rhsRaw === '' ? "" : evaluateExpression(rhsRaw);
        setVar(varName, val);
        return { executed: true };
    }

    if (op === '+=') {
        const rhsVal = rhsRaw === '' ? 1 : evaluateExpression(rhsRaw);
        const nextVal = applyNumericBinaryOp(currentVal, rhsVal, '+');
        setVar(varName, nextVal);
        return { executed: true };
    }

    if (op === '-=') {
        const rhsVal = rhsRaw === '' ? 1 : evaluateExpression(rhsRaw);
        const nextVal = applyNumericBinaryOp(currentVal, rhsVal, '-');
        setVar(varName, nextVal);
        return { executed: true };
    }

    if (op === '&=') {
        const rhsVal = rhsRaw === '' ? "" : evaluateExpression(rhsRaw);
        setVar(varName, toDisplayString(currentVal) + toDisplayString(rhsVal));
        return { executed: true };
    }

    if (op === '*=') {
        const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
        const nextVal = applyNumericBinaryOp(currentVal, rhsVal, '*');
        setVar(varName, nextVal);
        return { executed: true };
    }

    if (op === '/=') {
        const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
        const nextVal = applyNumericBinaryOp(currentVal, rhsVal, '/');
        setVar(varName, nextVal);
        return { executed: true };
    }

    if (op === '/.=') {
        const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
        const nextVal = applyNumericBinaryOp(currentVal, rhsVal, '/.');
        setVar(varName, nextVal);
        return { executed: true };
    }

    if (op === '%=') {
        const rhsVal = rhsRaw === '' ? 0 : evaluateExpression(rhsRaw);
        const nextVal = applyNumericBinaryOp(currentVal, rhsVal, '%');
        setVar(varName, nextVal);
        return { executed: true };
    }

    return null;
}

// ==========================================
// 3. 配列・変数・辞書の操作命令 (3章・4章・6章)
// ==========================================

function executeSortOrRevCommand(cmdLower, restRaw) {
    const parsed = parseCommandOptionAndTarget(restRaw);
    const targetArgs = splitCommandTargetArgs(parsed.targetStr);
    if (targetArgs.length === 0 || cleanText(targetArgs[0]) === '') {
        throw new Error(cmdLower + '命令の対象となる変数または配列を指定してください');
    }

    const firstTarget = cleanText(targetArgs[0]);

    if (cmdLower === 'rev') {
        const isArrayTarget = firstTarget.endsWith('[]') || (hasArray(firstTarget) && !Object.prototype.hasOwnProperty.call(state.vars, toCasicKey(firstTarget)));
        if (isArrayTarget) {
            const arr = cloneArrayDeep(getArray(firstTarget));
            arr.reverse();
            setArray(firstTarget, arr);
        } else {
            const str = toDisplayString(getVar(firstTarget));
            const reversed = (hasSurrogatePair(str) ? Array.from(str) : str.split('')).reverse().join('');
            setVar(firstTarget, reversed);
        }
        return;
    }

    let nLimit = Infinity;
    if (parsed.optStr !== null && parsed.optStr !== '') {
        nLimit = Math.max(0, Math.trunc(toCasicNum(evaluateExpression(parsed.optStr))));
    }

    if (targetArgs.length >= 2) {
        const primaryName = cleanText(targetArgs[0]);
        const primaryArr = cloneArrayDeep(getArray(primaryName));
        const count = Math.min(primaryArr.length, nLimit);

        const indices = [];
        for (let i = 0; i < count; i++) {
            indices.push(i);
        }

        const cmpFunc = (cmdLower === 'sort') ? compareCasicNumericSort : compareCasicDictSort;
        indices.sort(function(idxA, idxB) {
            return cmpFunc(primaryArr[idxA], primaryArr[idxB]);
        });

        for (let t = 0; t < targetArgs.length; t++) {
            const arrName = cleanText(targetArgs[t]);
            const origArr = cloneArrayDeep(getArray(arrName));
            const nextArr = origArr.slice();
            for (let i = 0; i < count; i++) {
                const srcIdx = indices[i];
                nextArr[i] = (srcIdx < origArr.length) ? origArr[srcIdx] : "";
            }
            setArray(arrName, nextArr);
        }
        return;
    }

    const isArrayTarget = firstTarget.endsWith('[]') || (hasArray(firstTarget) && !Object.prototype.hasOwnProperty.call(state.vars, toCasicKey(firstTarget)));

    if (isArrayTarget) {
        const arr = cloneArrayDeep(getArray(firstTarget));
        const count = Math.min(arr.length, nLimit);
        const head = arr.slice(0, count);
        const tail = arr.slice(count);
        if (cmdLower === 'sort') {
            head.sort(compareCasicNumericSort);
        } else {
            head.sort(compareCasicDictSort);
        }
        setArray(firstTarget, head.concat(tail));
    } else {
        const str = toDisplayString(getVar(firstTarget));
        const chars = hasSurrogatePair(str) ? Array.from(str) : str.split('');
        const count = Math.min(chars.length, nLimit);
        const head = chars.slice(0, count).sort();
        const tail = chars.slice(count);
        setVar(firstTarget, head.concat(tail).join(''));
    }
}

function executePushInsAddCommand(cmdLower, restRaw) {
    const parsed = parseCommandOptionAndTarget(restRaw);
    const args = splitCommandTargetArgs(parsed.targetStr);
    if (args.length === 0) {
        throw new Error(cmdLower + '命令の対象を指定してください');
    }

    const firstRaw = cleanText(args[0]);

    if (firstRaw.endsWith('{}')) {
        const dictName = firstRaw.slice(0, -2);
        if (!hasDict(dictName)) {
            throw new Error('辞書 "' + dictName + '{}" は宣言されていません');
        }
        const dictObj = cloneDictDeep(getDict(dictName));

        if (args.length === 3) {
            const kStr = toDisplayString(evaluateExpression(args[1]));
            const vVal = evaluateExpression(args[2]);
            dictObj[kStr] = Array.isArray(vVal) ? formatArrayAsCasicString(vVal) : toVarStorage(vVal);
            setDict(dictName, dictObj);
            return;
        }

        if (args.length === 2) {
            const secondRaw = cleanText(args[1]);
            let d2Obj = null;
            if (secondRaw.endsWith('{}')) {
                const d2Name = secondRaw.slice(0, -2);
                if (!hasDict(d2Name)) {
                    throw new Error('追加元の辞書 "' + d2Name + '{}" は宣言されていません');
                }
                d2Obj = getDict(d2Name);
            } else if (secondRaw.startsWith('{') && secondRaw.endsWith('}')) {
                const p = parseCasicJsonToDict(evaluateExpression(secondRaw));
                if (!p.valid) throw new Error('追加するJSONが無効です: ' + secondRaw);
                d2Obj = p.dict;
            } else {
                throw new Error(cmdLower + '命令で辞書同士を結合する場合、第2引数の辞書にも {} が必須です');
            }
            const keys = Object.keys(d2Obj);
            for (let i = 0; i < keys.length; i++) {
                dictObj[keys[i]] = d2Obj[keys[i]];
            }
            setDict(dictName, dictObj);
            return;
        }

        throw new Error('辞書に対する ' + cmdLower + ' 命令の引数の数が正しくありません');
    }

    const targetSpec = parseArrayTargetSpec(firstRaw);
    const arrName = targetSpec.name;

    if (args.length >= 2 && targetSpec.hasExplicitBrackets && targetSpec.bracketInside === '') {
        const secondRaw = cleanText(args[1]);
        if (secondRaw.endsWith('[]') || (secondRaw.startsWith('[') && secondRaw.endsWith(']'))) {
            const arrA = cloneArrayDeep(getArray(arrName));
            const arrB = secondRaw.endsWith('[]') ? getArray(secondRaw) : coerceToArray(evaluateExpression(secondRaw));
            setArray(arrName, arrA.concat(cloneArrayDeep(arrB)));
            return;
        }
    }

    const arr = cloneArrayDeep(getArray(arrName));
    const valToInsert = args.length >= 2 ? evaluateExpression(args[1]) : "";
    const formattedVal = Array.isArray(valToInsert) ? cloneArrayDeep(valToInsert) : toVarStorage(valToInsert);

    let nPos = arr.length + 1;
    if (parsed.optStr !== null && parsed.optStr !== '') {
        nPos = Math.trunc(toCasicNum(evaluateExpression(parsed.optStr)));
    } else if (targetSpec.bracketInside !== null && targetSpec.bracketInside !== '') {
        nPos = Math.trunc(toCasicNum(evaluateExpression(targetSpec.bracketInside)));
    }

    if (nPos < 1) {
        throw new Error(cmdLower + '命令の挿入位置には1以上の整数を指定してください');
    }

    if (nPos > arr.length + 1) {
        while (arr.length < nPos - 1) {
            arr.push("");
        }
        arr.push(formattedVal);
    } else {
        arr.splice(nPos - 1, 0, formattedVal);
    }

    setArray(arrName, arr);
}

function executeReplaceCommand(restRaw) {
    const parsed = parseCommandOptionAndTarget(restRaw);
    const args = splitCommandTargetArgs(parsed.targetStr);
    if (args.length < 2) {
        throw new Error('replace命令にはカンマ区切りで対象と置換値の指定が必要です');
    }

    const targetSpec = parseArrayTargetSpec(args[0]);
    const targetName = targetSpec.name;
    const rawRangeStr = (parsed.optStr !== null && parsed.optStr !== '') ? parsed.optStr : targetSpec.bracketInside;

    if (args.length === 2) {
        const arr = cloneArrayDeep(getArray(targetName));
        const rangeInfo = parseRangeOrIndexSpec(rawRangeStr, 1, arr.length);
        if (!rangeInfo.isSpecified || rangeInfo.n === null) {
            throw new Error('replace命令で対象引数が2つの場合は要素番号nの指定が必要です');
        }
        const nPos = rangeInfo.n;
        if (nPos < 1) throw new Error('replace命令の要素番号には1以上を指定してください');
        const newVal = evaluateExpression(args[1]);
        while (arr.length < nPos) {
            arr.push("");
        }
        arr[nPos - 1] = Array.isArray(newVal) ? cloneArrayDeep(newVal) : toVarStorage(newVal);
        setArray(targetName, arr);
        return;
    }

    const hasOptionRange = (rawRangeStr !== null && rawRangeStr !== undefined && cleanText(rawRangeStr) !== '');
    const isArrayMode = targetSpec.hasExplicitBrackets || hasOptionRange ||
        (hasArray(targetName) && !Object.prototype.hasOwnProperty.call(state.vars, toCasicKey(targetName)));

    const s1 = evaluateExpression(args[1]);
    const s2 = evaluateExpression(args[2]);

    if (!isArrayMode) {
        const currentStr = toDisplayString(getVar(targetName));
        const replacedStr = currentStr.split(toDisplayString(s1)).join(toDisplayString(s2));
        setVar(targetName, replacedStr);
        return;
    }

    const arr = cloneArrayDeep(getArray(targetName));
    const rangeInfo = parseRangeOrIndexSpec(rawRangeStr, 1, arr.length);
    const n1 = Math.max(1, rangeInfo.isRange ? rangeInfo.n1 : (rangeInfo.isSpecified ? rangeInfo.n : 1));
    const n2 = Math.min(arr.length, rangeInfo.isRange ? rangeInfo.n2 : (rangeInfo.isSpecified ? rangeInfo.n : arr.length));
    const formattedS2 = Array.isArray(s2) ? cloneArrayDeep(s2) : toVarStorage(s2);

    for (let idx = n1; idx <= n2; idx++) {
        if (areCasicValuesEqual(arr[idx - 1], s1)) {
            arr[idx - 1] = formattedS2;
        }
    }
    setArray(targetName, arr);
}

function executeWatchCommand(restRaw) {
    const parsed = parseCommandOptionAndTarget(restRaw);
    let enable = true;
    if (parsed.optStr !== null && cleanText(parsed.optStr) !== '') {
        enable = isCasicTruthy(evaluateExpression(parsed.optStr));
    }
    const targetArgs = splitCommandTargetArgs(parsed.targetStr);
    if (targetArgs.length === 0) {
        throw new Error('watch命令には追跡する変数を指定してください');
    }
    for (let i = 0; i < targetArgs.length; i++) {
        const vName = cleanText(targetArgs[i]);
        if (!isValidVarIdentifier(vName)) {
            throw new Error('watch命令の変数名が正しくありません: ' + vName);
        }
        const key = toCasicKey(vName);
        if (enable) {
            state.watchedVars[key] = { prevVal: getVar(key) };
        } else {
            delete state.watchedVars[key];
        }
    }
}

function executeCancelCommand(restRaw) {
    const trimmed = cleanText(restRaw);
    if (trimmed === '') {
        for (let i = 0; i < state.afterTasks.length; i++) {
            state.afterTasks[i].cancelled = true;
        }
        state.afterTasks = [];
        return;
    }
    const targetName = toDisplayString(evaluateExpression(trimmed));
    const nextTasks = [];
    for (let i = 0; i < state.afterTasks.length; i++) {
        if (state.afterTasks[i].name === targetName) {
            state.afterTasks[i].cancelled = true;
        } else {
            nextTasks.push(state.afterTasks[i]);
        }
    }
    state.afterTasks = nextTasks;
}

function executeDelCommand(restRaw) {
    const parsed = parseCommandOptionAndTarget(restRaw);
    const args = splitCommandTargetArgs(parsed.targetStr);
    if (args.length === 0) {
        throw new Error('del命令の対象を指定してください');
    }

    const firstRaw = cleanText(args[0]);

    if (firstRaw.endsWith('{}')) {
        if (args.length < 2) {
            throw new Error('辞書に対するdel命令では削除するキーを指定してください (例: del d{}, "key")');
        }
        const dictName = firstRaw.slice(0, -2);
        if (!hasDict(dictName)) {
            throw new Error('辞書 "' + dictName + '{}" は宣言されていません');
        }
        const dictObj = cloneDictDeep(getDict(dictName));
        const keyStr = toDisplayString(evaluateExpression(args[1]));
        delete dictObj[keyStr];
        setDict(dictName, dictObj);
        return;
    }

    const targetSpec = parseArrayTargetSpec(firstRaw);
    const arrName = targetSpec.name;
    const arr = cloneArrayDeep(getArray(arrName));
    if (arr.length === 0) return;

    const rawRangeStr = (parsed.optStr !== null && parsed.optStr !== '') ? parsed.optStr : targetSpec.bracketInside;

    if (args.length === 1) {
        const rangeInfo = parseRangeOrIndexSpec(rawRangeStr, arr.length, arr.length);
        if (!rangeInfo.isSpecified) {
            arr.pop();
            setArray(arrName, arr);
            return;
        }
        const n1 = Math.max(1, rangeInfo.n1);
        const n2 = Math.min(arr.length, rangeInfo.n2);
        if (n1 <= n2 && n1 <= arr.length) {
            arr.splice(n1 - 1, n2 - n1 + 1);
        }
        setArray(arrName, arr);
        return;
    }

    const rangeInfo = parseRangeOrIndexSpec(rawRangeStr, 1, arr.length);
    const n1 = Math.max(1, rangeInfo.isSpecified ? rangeInfo.n1 : 1);
    const n2 = Math.min(arr.length, rangeInfo.isSpecified ? rangeInfo.n2 : arr.length);
    const targetVal = evaluateExpression(args[1]);

    const nextArr = [];
    for (let i = 0; i < arr.length; i++) {
        const oneBased = i + 1;
        if (oneBased >= n1 && oneBased <= n2 && areCasicValuesEqual(arr[i], targetVal)) {
            continue;
        }
        nextArr.push(arr[i]);
    }
    setArray(arrName, nextArr);
}

function executeClearOrUniqCommand(cmdLower, restRaw) {
    const trimmed = cleanText(restRaw);
    if (cmdLower === 'clear' && trimmed.endsWith('{}')) {
        const dictName = trimmed.slice(0, -2);
        if (!hasDict(dictName)) {
            throw new Error('辞書 "' + dictName + '{}" は宣言されていません');
        }
        setDict(dictName, {});
        return;
    }

    const targetSpec = parseArrayTargetSpec(trimmed);
    const arrName = targetSpec.name;
    if (!arrName) {
        throw new Error(cmdLower + '命令の対象を指定してください');
    }
    if (cmdLower === 'clear') {
        setArray(arrName, []);
        return;
    }
    if (cmdLower === 'uniq') {
        const arr = getArray(arrName);
        setArray(arrName, deduplicateCasicArrayFast(arr));
    }
}

function executeRenameCommand(restRaw) {
    const args = splitCommandTargetArgs(restRaw);
    if (args.length < 3) {
        throw new Error('rename命令には rename d{}, s1, s2 の形式で3つの引数が必要です');
    }
    const firstRaw = cleanText(args[0]);
    if (!firstRaw.endsWith('{}')) {
        throw new Error('rename命令の第1引数には辞書 d{} を指定してください');
    }
    const dictName = firstRaw.slice(0, -2);
    if (!hasDict(dictName)) {
        throw new Error('辞書 "' + dictName + '{}" は宣言されていません');
    }
    const oldKey = toDisplayString(evaluateExpression(args[1]));
    const newKey = toDisplayString(evaluateExpression(args[2]));
    const oldDict = getDict(dictName);

    if (!Object.prototype.hasOwnProperty.call(oldDict, oldKey)) {
        return;
    }

    const nextDict = {};
    const keys = Object.keys(oldDict);
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        if (k === oldKey) {
            nextDict[newKey] = oldDict[k];
        } else {
            nextDict[k] = oldDict[k];
        }
    }
    setDict(dictName, nextDict);
}

function executeSeedCommand(restRaw) {
    const trimmed = cleanText(restRaw);
    if (trimmed === '') {
        state.rngSeed = null;
        return;
    }
    const val = evaluateExpression(trimmed);
    state.rngSeed = Math.trunc(toCasicNum(val)) | 0;
}

function executeJsCommand(restRaw) {
    const trimmed = cleanText(restRaw);
    if (trimmed === '') return;
    const jsCode = toDisplayString(evaluateExpression(trimmed));
    const fn = new Function(jsCode);
    fn();
}

function executeFetchCommand(restRaw, lineNum) {
    ensureGameModeForAsync('fetch', lineNum || 1);
    const parsed = parseCommandOptionAndTarget(restRaw);
    const args = splitCommandTargetArgs(parsed.targetStr);
    if (args.length < 2) throw new Error('fetch命令には代入先の変数とURLを指定してください');

    const varName = cleanText(args[0]);
    if (!isValidVarIdentifier(varName)) {
        throw new Error('fetch命令の代入先には有効な変数名を指定してください: ' + varName);
    }
    const urlStr = toDisplayString(evaluateExpression(args[1]));

    let isSync = true;
    if (parsed.optStr !== null && parsed.optStr !== '') {
        isSync = isCasicTruthy(evaluateExpression(parsed.optStr));
    }

    if (!isSync) {
        fetch(urlStr).then(function(res) {
            if (res.ok) return res.text();
            return "";
        }).then(function(text) {
            setVar(varName, text);
            if (typeof renderMemoryUI === 'function') renderMemoryUI();
        }).catch(function(e) {
            console.warn("Fetch (async) error:", e);
        });
        setVar(varName, "");
    } else {
        try {
            state.warnings.push('[警告] fetch命令(同期) が実行されました。通信中は画面がフリーズします。');
            const xhr = new XMLHttpRequest();
            xhr.open('GET', urlStr, false);
            xhr.send(null);
            if (xhr.status === 200) {
                setVar(varName, xhr.responseText);
            } else {
                setVar(varName, "");
            }
        } catch (e) {
            setVar(varName, "");
        }
    }
}

function executeSaveCommand(restRaw) {
    const args = splitCommandTargetArgs(restRaw);
    if (args.length < 1 || cleanText(args[0]) === '') {
        throw new Error('save命令には保存するキー名を指定してください');
    }
    const keyStr = toDisplayString(evaluateExpression(args[0]));
    const valStr = args.length >= 2 ? toDisplayString(evaluateExpression(args[1])) : "";
    state.saveStore[keyStr] = valStr;
}

function executeGameCommand(restRaw) {
    const trimmed = cleanText(restRaw);
    if (trimmed === '') {
        state.isGameMode = true;
    } else {
        state.isGameMode = isCasicTruthy(evaluateExpression(trimmed));
    }
}

// ==========================================
// 4. 入出力の命令（in / charin / allin / resetin / filein / out / put）
// ==========================================

function splitInTargetList(targetStr) {
    const s = cleanText(targetStr);
    if (s === '') return [];
    const items = [];
    let current = '';
    let bracketDepth = 0;
    let parenDepth = 0;
    let quoteChar = null;

    for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if ((ch === '"' || ch === "'") && s[i - 1] !== CHAR_BSLASH) {
            if (quoteChar === null) quoteChar = ch;
            else if (quoteChar === ch) quoteChar = null;
            current += ch;
            continue;
        }
        if (quoteChar === null) {
            if (ch === '[') bracketDepth++;
            else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
            else if (ch === '(') parenDepth++;
            else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);

            if (bracketDepth === 0 && parenDepth === 0 && (ch === ',' || isSpaceChar(ch))) {
                if (cleanText(current) !== '') {
                    items.push(cleanText(current));
                    current = '';
                }
                continue;
            }
        }
        current += ch;
    }
    if (cleanText(current) !== '') {
        items.push(cleanText(current));
    }
    return items;
}

function resolveInSeparatorOption(optStr) {
    if (optStr === null || optStr === undefined) return null;
    const s = cleanText(optStr);
    if (s === '') return null;
    if (s.length === 1 && isReservedSymbolChar(s[0])) {
        return s;
    }
    return toDisplayString(evaluateExpression(s));
}

function readNestedInputBlock(subDims, depth, customSep) {
    const len = subDims[depth];
    if (len <= 0) {
        return { value: [], eof: false, consumed: false };
    }
    if (depth === subDims.length - 1) {
        const arr = [];
        for (let i = 0; i < len; i++) {
            const tokRes = readNextInputToken(customSep, true);
            if (tokRes.eof) {
                return { value: arr.length > 0 ? arr : null, eof: true, consumed: arr.length > 0 };
            }
            arr.push(toVarStorage(String(tokRes.token)));
        }
        return { value: arr, eof: false, consumed: true };
    }

    const arr = [];
    let anyConsumed = false;
    for (let i = 0; i < len; i++) {
        const sub = readNestedInputBlock(subDims, depth + 1, customSep);
        if (sub.value !== null) arr.push(sub.value);
        if (sub.consumed) anyConsumed = true;
        if (sub.eof) {
            return { value: arr.length > 0 ? arr : null, eof: true, consumed: anyConsumed };
        }
    }
    return { value: arr, eof: false, consumed: anyConsumed };
}

function executeInCommand(restRaw) {
    const parsed = parseCommandOptionAndTarget(restRaw);
    const customSep = resolveInSeparatorOption(parsed.optStr);
    const rawTargets = splitInTargetList(parsed.targetStr);

    if (rawTargets.length === 0) {
        throw new Error('in命令の代入先となる変数または配列を指定してください');
    }

    const varTargets = [];
    const arrTargets = [];

    for (let i = 0; i < rawTargets.length; i++) {
        const t = rawTargets[i];
        const spec = parseArrayTargetSpec(t);
        if (spec.hasExplicitBrackets) {
            if (!isValidVarIdentifier(spec.name)) {
                throw new Error('in命令の配列名が正しくありません: ' + spec.name);
            }
            let maxCount = Infinity;
            let subDims = [];
            if (spec.bracketInside !== null && spec.bracketInside !== '') {
                const dimInfo = parseBracketIndexExprList(spec.bracketInside);
                const dimExprs = dimInfo.exprs;
                if (dimExprs.length === 1) {
                    if (dimExprs[0] !== '') {
                        maxCount = Math.max(0, Math.trunc(toCasicNum(evaluateExpression(dimExprs[0]))));
                    }
                } else if (dimExprs.length >= 2) {
                    if (dimExprs[0] === '') {
                        maxCount = Infinity;
                    } else {
                        maxCount = Math.max(0, Math.trunc(toCasicNum(evaluateExpression(dimExprs[0]))));
                    }
                    for (let d = 1; d < dimExprs.length; d++) {
                        if (dimExprs[d] === '') {
                            throw new Error('in命令の多次元指定では第2次元以降の長さを省略できません: ' + t);
                        }
                        subDims.push(Math.max(0, Math.trunc(toCasicNum(evaluateExpression(dimExprs[d])))));
                    }
                }
            }
            arrTargets.push({
                name: spec.name,
                key: stripArraySuffix(spec.name),
                maxCount: maxCount,
                subDims: subDims,
                addedCount: 0
            });
        } else {
            if (!isValidVarIdentifier(t)) {
                throw new Error('in命令の変数名が正しくありません: ' + t);
            }
            varTargets.push(t);
        }
    }

    if (varTargets.length > 0 && arrTargets.length > 0) {
        throw new Error('in命令では変数と配列を混ぜて指定することはできません');
    }

    if (varTargets.length > 0) {
        for (let i = 0; i < varTargets.length; i++) {
            const tokRes = readNextInputToken(customSep, true);
            setVar(varTargets[i], tokRes.eof ? "" : String(tokRes.token));
        }
        return;
    }

    const workingArrays = {};
    for (let i = 0; i < arrTargets.length; i++) {
        const key = arrTargets[i].key;
        if (!Object.prototype.hasOwnProperty.call(workingArrays, key)) {
            workingArrays[key] = cloneArrayDeep(getArray(arrTargets[i].name));
        }
    }

    while (true) {
        let anyRemainingSlot = false;
        for (let i = 0; i < arrTargets.length; i++) {
            if (arrTargets[i].addedCount < arrTargets[i].maxCount) {
                anyRemainingSlot = true;
                break;
            }
        }
        if (!anyRemainingSlot) break;

        let eofReached = false;
        let roundConsumed = false;
        let hasFiniteRemaining = false;

        for (let i = 0; i < arrTargets.length; i++) {
            const target = arrTargets[i];
            if (target.addedCount >= target.maxCount) continue;
            if (Number.isFinite(target.maxCount)) hasFiniteRemaining = true;

            if (target.subDims.length === 0) {
                const tokRes = readNextInputToken(customSep, true);
                if (tokRes.eof) {
                    eofReached = true;
                    break;
                }
                workingArrays[target.key].push(toVarStorage(String(tokRes.token)));
                target.addedCount++;
                roundConsumed = true;
            } else {
                const hasZeroDim = target.subDims.some(function(v) { return v <= 0; });
                if (hasZeroDim && !Number.isFinite(target.maxCount)) {
                    eofReached = true;
                    break;
                }
                const blockRes = readNestedInputBlock(target.subDims, 0, customSep);
                if (blockRes.value !== null) {
                    workingArrays[target.key].push(blockRes.value);
                    target.addedCount++;
                }
                if (blockRes.consumed) roundConsumed = true;
                if (blockRes.eof) {
                    eofReached = true;
                    break;
                }
            }
        }

        if (eofReached) break;
        if (!roundConsumed && !hasFiniteRemaining) break;
    }

    for (let i = 0; i < arrTargets.length; i++) {
        const name = arrTargets[i].name;
        const key = arrTargets[i].key;
        setArray(name, workingArrays[key]);
    }
}

function executeCharinCommand(restRaw) {
    const parsed = parseCommandOptionAndTarget(restRaw);
    const varName = cleanText(parsed.targetStr);
    if (!isValidVarIdentifier(varName)) {
        throw new Error('charin命令には有効な変数名を指定してください');
    }

    let nChars = 1;
    if (parsed.optStr !== null && parsed.optStr !== '') {
        const nVal = evaluateExpression(parsed.optStr);
        nChars = Math.max(0, Math.trunc(toCasicNum(nVal)));
    }

    const str = readInputChars(nChars, true);
    setVar(varName, str);
}

function executeAllinCommand(restRaw) {
    const varName = cleanText(restRaw);
    if (!isValidVarIdentifier(varName)) {
        throw new Error('allin命令には有効な変数名を指定してください');
    }
    const remaining = readRemainingInput();
    setVar(varName, remaining);
}

function executeResetinCommand(restRaw) {
    const trimmed = cleanText(restRaw);
    if (trimmed !== '') {
        throw new Error('resetin命令に引数は指定できません');
    }
    state.inputPtr = 0;
}

function executeFileinCommand(restRaw, lineNum) {
    const trimmed = cleanText(restRaw);
    if (trimmed === '') {
        throw new Error('filein命令にはファイル名を指定してください');
    }
    const filename = toDisplayString(evaluateExpression(trimmed));
    let found = false;
    let content = '';
    if (typeof casicFs !== 'undefined' && typeof casicFs.findNodeByPath === 'function') {
        const node = casicFs.findNodeByPath(filename, true);
        if (node && node.type === 'file' && (node.assetKind === 'casic' || node.assetKind === 'text')) {
            found = true;
            casicFs.saveActiveEditorContent();
            content = String(node.content || '');
        }
    } else if (typeof getImportedText === 'function') {
        content = getImportedText(filename);
        found = content !== '';
    }
    if (!found) {
        pushMissingAssetWarning('ファイル', filename, lineNum);
    }
    state.customInputText = stripZeroWidthChars(content).split('\r\n').join('\n');
    state.inputPtr = 0;
}

function flushFunctionOutput(baseOut) {
    if (state.funcOutputBuffer !== '') {
        const combined = state.funcOutputBuffer + (baseOut || '');
        state.funcOutputBuffer = '';
        return combined;
    }
    return baseOut || '';
}

function executeOutputCommand(cmdLower, restRaw) {
    const isNewline = (cmdLower === 'out' || cmdLower === 'print');
    const suffix = isNewline ? '\n' : '';
    const trimmed = cleanText(restRaw);

    if (trimmed === '') {
        return suffix;
    }

    let sep = ' ';
    let targetExpr = trimmed;

    if (trimmed.startsWith('(')) {
        const paren = extractParenHead(trimmed);
        if (paren) {
            const inside = paren.inside;
            const after = paren.after;

            if (after === '') {
                if (inside === '') return suffix;
                targetExpr = trimmed;
            } else {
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
                    if (inside === '') {
                        sep = ' ';
                    } else if (inside.length === 1 && isReservedSymbolChar(inside[0])) {
                        sep = inside;
                    } else {
                        sep = toDisplayString(evaluateExpression(inside));
                    }
                    targetExpr = after;
                }
            }
        }
    }

    const val = evaluateExpression(targetExpr);
    if (Array.isArray(val)) {
        return val.map(toDisplayString).join(sep) + suffix;
    } else if (isPlainDictObject(val)) {
        return formatDictAsJsonString(val) + suffix;
    } else {
        return toDisplayString(val) + suffix;
    }
}

// ==========================================
// 5. 描画・音声命令（g_*, a_*）の実行（ルート相対パス・hd オーバーレイ対応）
// ==========================================

const activeAudios = { _list: [] };

function executeGraphicsOrAudioCommand(cmdLower, restRaw, lineNum) {
    if (cmdLower.startsWith('g_') && typeof casicCanvas !== 'undefined') {
        casicCanvas.show();
    }

    const parsed = parseCommandOptionAndTarget(restRaw);
    const args = splitCommandTargetArgs(parsed.targetStr);
    const offCtx = typeof casicCanvas !== 'undefined' ? casicCanvas.getOffscreenCtx() : null;

    function getOptDict() {
        if (parsed.optStr) {
            const v = evaluateExpression(parsed.optStr);
            if (isPlainDictObject(v)) return v;
            return parseCasicJsonToDict(v).dict || {};
        }
        return {};
    }

    function num(expr, def) {
        if (expr === undefined || expr === null || cleanText(expr) === '') return def;
        return toCasicNum(evaluateExpression(expr));
    }

    function str(expr, def) {
        if (expr === undefined || expr === null || cleanText(expr) === '') return def;
        return toDisplayString(evaluateExpression(expr));
    }

    if (cmdLower === 'g_size') {
        if (typeof casicCanvas !== 'undefined') casicCanvas.setSize(num(args[0], 480), num(args[1], 360));
        return;
    }
    if (cmdLower === 'g_smooth') {
        if (typeof casicCanvas !== 'undefined') casicCanvas.setSmooth(isCasicTruthy(evaluateExpression(args[0] || "true")));
        return;
    }
    if (cmdLower === 'g_clear') {
        if (typeof casicCanvas !== 'undefined') casicCanvas.clear(str(args[0], "#ffffff"));
        return;
    }

    if (!offCtx && cmdLower.startsWith('g_')) return;

    if (cmdLower === 'g_line') {
        const optArgs = parsed.optStr ? splitTopLevelComma(parsed.optStr) : [];
        const w = num(optArgs[0], 1);
        const c = str(optArgs[1], "#000000");
        const b = isCasicTruthy(optArgs[2] ? evaluateExpression(optArgs[2]) : "0");

        let coords = [];
        if (args.length === 1) {
            const v = evaluateExpression(args[0]);
            if (Array.isArray(v)) {
                coords = coerceToArray(v).map(val => toCasicNum(val));
            } else {
                coords = [toCasicNum(v)];
            }
        } else {
            coords = args.map(a => num(a, 0));
        }
        coords = coords.flat(Infinity).map(Number);

        if (coords.length < 4) return;

        casicCanvas.drawSharp(1, function(targetCtx) {
            targetCtx.lineWidth = w;
            targetCtx.strokeStyle = c;
            targetCtx.lineCap = b ? 'round' : 'square';
            targetCtx.lineJoin = b ? 'round' : 'miter';
            targetCtx.beginPath();
            targetCtx.moveTo(casicCanvas.transformX(coords[0]), casicCanvas.transformY(coords[1]));
            for (let i = 2; i + 1 < coords.length; i += 2) {
                targetCtx.lineTo(casicCanvas.transformX(coords[i]), casicCanvas.transformY(coords[i + 1]));
            }
            targetCtx.stroke();
        });
        return;
    }

    if (cmdLower === 'g_poly') {
        const d = getOptDict();
        const color = d['color'] !== undefined ? String(d['color']) : '#000000';
        const r = Number(d['r']) || 0;
        const alpha = d['alpha'] !== undefined ? Number(d['alpha']) : 1;
        const fill = d['fill'] !== undefined ? isCasicTruthy(d['fill']) : true;
        const frame = Number(d['frame']) || 1;

        let coords = [];
        if (args.length === 1) {
            const v = evaluateExpression(args[0]);
            coords = coerceToArray(v).flat(Infinity).map(val => toCasicNum(val));
        } else {
            coords = args.map(a => num(a, 0)).flat(Infinity);
        }

        if (coords.length < 6) return;

        casicCanvas.drawSharp(alpha, function(targetCtx) {
            if (fill) {
                targetCtx.fillStyle = color;
            } else {
                targetCtx.strokeStyle = color;
                targetCtx.lineWidth = frame;
            }
            if (r > 0) {
                targetCtx.lineJoin = 'round';
            }

            targetCtx.beginPath();
            targetCtx.moveTo(casicCanvas.transformX(coords[0]), casicCanvas.transformY(coords[1]));
            for (let i = 2; i + 1 < coords.length; i += 2) {
                targetCtx.lineTo(casicCanvas.transformX(coords[i]), casicCanvas.transformY(coords[i + 1]));
            }
            targetCtx.closePath();

            if (fill) targetCtx.fill();
            else targetCtx.stroke();
        });
        return;
    }

    if (cmdLower === 'g_rect') {
        if (args.length >= 3) {
            const c = str(args[0], "#000000");
            const x1 = Math.trunc(num(args[1], 0));
            const y1 = Math.trunc(num(args[2], 0));
            const x2 = Math.trunc(num(args[3], x1));
            const y2 = Math.trunc(num(args[4], y1));

            const left = Math.min(x1, x2);
            const right = Math.max(x1, x2);
            const bottom = Math.min(y1, y2);
            const top = Math.max(y1, y2);

            const w = right - left + 1;
            const h = top - bottom + 1;

            offCtx.save();
            offCtx.globalAlpha = 1;
            offCtx.fillStyle = c;
            const htmlCanvasY = casicCanvas.getHeight() - 1 - top;
            offCtx.fillRect(left, htmlCanvasY, w, h);
            offCtx.restore();
            return;
        }

        let d = {};
        if (args.length === 1) {
            const v = evaluateExpression(args[0]);
            if (isPlainDictObject(v)) d = v;
        }
        if (Object.keys(d).length === 0) d = getOptDict();

        const x = Number(d['x']) || 0;
        const y = Number(d['y']) || 0;
        const w = Number(d['w']) || 1;
        const h = Number(d['h']) || 1;
        const rot = Number(d['rot']) || 0;
        const r = Number(d['r']) || 0;
        const alpha = d['alpha'] !== undefined ? Number(d['alpha']) : 1;
        const color = d['color'] !== undefined ? String(d['color']) : '#000000';
        const fill = d['fill'] !== undefined ? isCasicTruthy(d['fill']) : true;
        const frame = Number(d['frame']) || 1;

        casicCanvas.drawSharp(alpha, function(targetCtx) {
            targetCtx.translate(casicCanvas.transformX(x), casicCanvas.transformY(y));
            targetCtx.rotate(rot * Math.PI / 180);

            if (fill) targetCtx.fillStyle = color;
            else {
                targetCtx.strokeStyle = color;
                targetCtx.lineWidth = frame;
            }

            if (r > 0 && typeof targetCtx.roundRect === 'function') {
                targetCtx.beginPath();
                targetCtx.roundRect(-w / 2, -h / 2, w, h, r);
                if (fill) targetCtx.fill();
                else targetCtx.stroke();
            } else {
                if (fill) targetCtx.fillRect(-w / 2, -h / 2, w, h);
                else targetCtx.strokeRect(-w / 2, -h / 2, w, h);
            }
        });
        return;
    }

    if (cmdLower === 'g_circle') {
        let d = {};
        if (args.length >= 4) {
            d = {
                color: str(args[0], "#000000"),
                x: num(args[1], 0),
                y: num(args[2], 0),
                w: num(args[3], 0) * 2,
                h: num(args[3], 0) * 2,
                fill: 1
            };
        } else if (args.length === 3) {
            d = {
                color: "#000000",
                x: num(args[0], 0),
                y: num(args[1], 0),
                w: num(args[2], 0) * 2,
                h: num(args[2], 0) * 2,
                fill: 1
            };
        } else {
            if (args.length === 1) {
                const v = evaluateExpression(args[0]);
                if (isPlainDictObject(v)) d = v;
            }
            if (Object.keys(d).length === 0) d = getOptDict();
        }

        const x = Number(d['x']) || 0;
        const y = Number(d['y']) || 0;
        const w = Number(d['w']) || 1;
        const h = Number(d['h']) || 1;
        const alpha = d['alpha'] !== undefined ? Number(d['alpha']) : 1;
        const color = d['color'] !== undefined ? String(d['color']) : '#000000';
        const fill = d['fill'] !== undefined ? isCasicTruthy(d['fill']) : true;
        const frame = Number(d['frame']) || 1;
        const rot = Number(d['rot']) || 0;

        casicCanvas.drawSharp(alpha, function(targetCtx) {
            targetCtx.translate(casicCanvas.transformX(x), casicCanvas.transformY(y));
            targetCtx.rotate(rot * Math.PI / 180);

            targetCtx.beginPath();
            targetCtx.ellipse(0, 0, w / 2, h / 2, 0, 0, 2 * Math.PI);

            if (fill) {
                targetCtx.fillStyle = color;
                targetCtx.fill();
            } else {
                targetCtx.strokeStyle = color;
                targetCtx.lineWidth = frame;
                targetCtx.stroke();
            }
        });
        return;
    }

    if (cmdLower === 'g_image') {
        const d = getOptDict();
        const s = str(args[0], "");
        const imgAsset = typeof getImportedImage === 'function' ? getImportedImage(s) : null;
        if (!imgAsset || !imgAsset.img) {
            pushMissingAssetWarning('画像', s, lineNum);
            return;
        }

        const img = imgAsset.img;
        let clipX = 0, clipY = 0, clipW = img.width, clipH = img.height;
        if (d['clip'] && d['clip'] !== '' && d['clip'] !== '[]') {
            const clipArr = Array.isArray(d['clip']) ? d['clip'] : coerceToArray(evaluateExpression(String(d['clip'])));
            if (clipArr.length >= 4) {
                clipX = Number(clipArr[0]) || 0;
                clipY = Number(clipArr[1]) || 0;
                clipW = Number(clipArr[2]) || img.width;
                clipH = Number(clipArr[3]) || img.height;
                clipY = img.height - clipY - clipH;
            }
        }

        const w = d['w'] !== undefined && d['w'] !== '' ? Number(d['w']) : clipW;
        const h = d['h'] !== undefined && d['h'] !== '' ? Number(d['h']) : clipH;
        const x = Number(d['x']) || 0;
        const y = Number(d['y']) || 0;
        const cx = d['cx'] !== undefined && d['cx'] !== '' ? Number(d['cx']) : w / 2;
        const cy = d['cy'] !== undefined && d['cy'] !== '' ? Number(d['cy']) : h / 2;
        const rot = Number(d['rot']) || 0;
        const alpha = d['alpha'] !== undefined ? Number(d['alpha']) : 1;
        const flipx = isCasicTruthy(d['flipx']);
        const flipy = isCasicTruthy(d['flipy']);
        const hue = Number(d['hue']) || 0;
        const hd = isCasicTruthy(d['hd']);

        if (hd && typeof casicCanvas.addHdImageDraw === 'function') {
            casicCanvas.addHdImageDraw({
                img: img,
                clipX: clipX, clipY: clipY, clipW: clipW, clipH: clipH,
                x: x, y: y, w: w, h: h, cx: cx, cy: cy,
                rot: rot, alpha: alpha, flipx: flipx, flipy: flipy, hue: hue
            });
            return;
        }

        offCtx.save();
        offCtx.imageSmoothingEnabled = casicCanvas.isSmooth();
        offCtx.globalAlpha = alpha;
        if (hue !== 0) {
            offCtx.filter = `hue-rotate(${hue}deg)`;
        }

        offCtx.translate(casicCanvas.transformX(x), casicCanvas.transformY(y));
        offCtx.rotate(rot * Math.PI / 180);
        offCtx.scale(flipx ? -1 : 1, flipy ? -1 : 1);
        offCtx.drawImage(img, clipX, clipY, clipW, clipH, -cx, -(h - cy), w, h);

        offCtx.restore();
        return;
    }

    if (cmdLower === 'g_text') {
        const d = getOptDict();
        const text = str(args[0], "");
        const x = Number(d['x']) || 0;
        const y = Number(d['y']) || 0;
        const size = Number(d['size']) || 30;
        const rawFont = String(d['font'] || '');
        const font = typeof resolveCasicFontFamily === 'function' ? resolveCasicFontFamily(rawFont) : 'sans-serif';
        if (!isBuiltinFontName(rawFont) && font === rawFont && typeof casicFs !== 'undefined') {
            pushMissingAssetWarning('フォント', rawFont, lineNum);
        }
        const color = d['color'] !== undefined ? String(d['color']) : '#000000';
        const alpha = d['alpha'] !== undefined ? Number(d['alpha']) : 1;
        const rot = Number(d['rot']) || 0;

        const alignStr = String(d['align'] || 'left').toLowerCase();
        const valignStr = String(d['valign'] || 'up').toLowerCase();

        let hAlign = 'left';
        if (alignStr === 'middle' || alignStr === 'center') hAlign = 'center';
        if (alignStr === 'right') hAlign = 'right';

        let vAlign = 'top';
        if (valignStr === 'up') vAlign = 'top';
        if (valignStr === 'middle' || valignStr === 'center') vAlign = 'middle';
        if (valignStr === 'down') vAlign = 'bottom';

        casicCanvas.drawSharp(alpha, function(targetCtx) {
            targetCtx.font = `${size}px ${font}`;
            targetCtx.fillStyle = color;
            targetCtx.textAlign = hAlign;
            targetCtx.textBaseline = vAlign;

            targetCtx.translate(x, casicCanvas.getHeight() - y);
            targetCtx.rotate(rot * Math.PI / 180);

            const wLimit = d['w'] !== undefined && d['w'] !== '' && d['w'] !== '∞' ? Number(d['w']) : Infinity;
            const lineH = d['h'] !== undefined && d['h'] !== '' ? Number(d['h']) : size * 1.3;

            const lines = text.split('\n');
            const drawLines = [];
            for (let i = 0; i < lines.length; i++) {
                if (wLimit === Infinity) {
                    drawLines.push(lines[i]);
                } else {
                    let currentLine = '';
                    for (let j = 0; j < lines[i].length; j++) {
                        const testLine = currentLine + lines[i][j];
                        const metrics = targetCtx.measureText(testLine);
                        if (metrics.width > wLimit && j > 0) {
                            drawLines.push(currentLine);
                            currentLine = lines[i][j];
                        } else {
                            currentLine = testLine;
                        }
                    }
                    drawLines.push(currentLine);
                }
            }

            let currentY = 0;
            if (vAlign === 'middle') {
                currentY = -(drawLines.length - 1) * lineH / 2;
            } else if (vAlign === 'bottom') {
                currentY = -(drawLines.length - 1) * lineH;
            }

            for (let i = 0; i < drawLines.length; i++) {
                targetCtx.fillText(drawLines[i], 0, currentY);
                currentY += lineH;
            }
        });
        return;
    }

    if (cmdLower === 'a_play') {
        const d = getOptDict();
        const s1 = str(args[0], "");
        const s2 = args.length > 1 ? str(args[1], "") : "";

        const audioAsset = typeof getImportedAudio === 'function' ? getImportedAudio(s1) : null;
        if (!audioAsset || !audioAsset.url) {
            pushMissingAssetWarning('音声', s1, lineNum);
            return;
        }

        const vol = d['vol'] !== undefined ? Number(d['vol']) : 1;
        const loop = isCasicTruthy(d['loop']);
        const pitch = d['pitch'] !== undefined ? Number(d['pitch']) : 1;
        const startSec = Number(d['start']) || 0;
        const endSec = d['end'] !== undefined && d['end'] !== '' ? Number(d['end']) : null;

        const audio = new Audio(audioAsset.url);
        audio.volume = Math.max(0, Math.min(1, vol));
        audio.loop = loop;
        audio.playbackRate = Math.max(0.1, Math.min(16, pitch));
        audio.currentTime = startSec;

        if (endSec !== null) {
            audio.addEventListener('timeupdate', function handleTime() {
                if (audio.currentTime >= endSec) {
                    if (loop) {
                        audio.currentTime = startSec;
                    } else {
                        audio.pause();
                        audio.removeEventListener('timeupdate', handleTime);
                    }
                }
            });
        }

        audio.play().catch(e => console.warn("Audio play failed", e));
        if (!Array.isArray(activeAudios._list)) activeAudios._list = [];
        const normRaw = (typeof casicFs !== 'undefined' && casicFs.normalizeRelPath)
            ? casicFs.normalizeRelPath(s1).toLowerCase()
            : cleanText(s1).toLowerCase();
        activeAudios._list.push({
            audio: audio,
            file: (audioAsset.key || normRaw).toLowerCase(),
            rawFile: normRaw,
            tag: s2
        });
        return;
    }

    if (cmdLower === 'a_stop') {
        const s = cleanText(str(args[0], ""));
        if (!Array.isArray(activeAudios._list)) activeAudios._list = [];
        if (s === '') {
            for (let i = 0; i < activeAudios._list.length; i++) {
                activeAudios._list[i].audio.pause();
            }
            activeAudios._list = [];
        } else {
            const isExt = /\.(wav|mp3|ogg|m4a|aac|flac|opus|webm)$/i.test(s);
            const sNorm = (typeof casicFs !== 'undefined' && casicFs.normalizeRelPath)
                ? casicFs.normalizeRelPath(s).toLowerCase()
                : s.toLowerCase();
            activeAudios._list = activeAudios._list.filter(function(item) {
                const hit = isExt ? (item.file === sNorm || item.rawFile === sNorm) : (item.tag === s);
                if (hit) item.audio.pause();
                return !hit;
            });
        }
        return;
    }
}