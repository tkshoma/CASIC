// ==========================================
// 制御構文・ブロック構造・関数定義パーサ (casic-flow.js)
// ==========================================

function parseFunHeader(restStr) {
    const s = cleanText(restStr);
    if (!s) {
        return { error: 'fun命令には関数名と引数括弧が必要です (例: fun f(x))' };
    }

    let i = 0;
    if (!isVarStartChar(s[0])) {
        return { error: 'fun命令の関数名が正しくありません: ' + s };
    }
    i++;
    while (i < s.length && isIdentPartChar(s[i])) i++;
    const funcName = s.slice(0, i);
    const funcNameKey = toCasicKey(funcName);

    if (!isValidVarIdentifier(funcName)) {
        return { error: '関数名 "' + funcName + '" は使用できません' };
    }
    if (BUILTIN_FUNCTION_NAMES.has(funcNameKey)) {
        return { error: '組み込み関数と同じ名前のユーザー定義関数は定義できません: ' + funcName + '()' };
    }
    if (COMMAND_KEYWORDS.has(funcNameKey)) {
        return { error: '予約された命令名と同じ関数名は定義できません: ' + funcName + '()' };
    }

    const afterName = cleanText(s.slice(i));
    if (!afterName.startsWith('(')) {
        return { error: 'fun命令の関数名の後に引数括弧 () が必要です: ' + s };
    }

    const paren = extractParenHead(afterName);
    if (!paren) {
        return { error: 'fun命令の引数括弧 () が閉じられていません' };
    }

    const params = [];
    if (paren.inside !== '') {
        const rawParams = splitTopLevelComma(paren.inside);
        for (let pIdx = 0; pIdx < rawParams.length; pIdx++) {
            const pName = cleanText(rawParams[pIdx]);
            if (!isValidVarIdentifier(pName)) {
                return { error: 'fun命令の引数名 "' + pName + '" は変数名として使用できません' };
            }
            params.push(toCasicKey(pName));
        }
    }

    return {
        error: null,
        funcName: funcName,
        funcNameLower: funcNameKey,
        params: params,
        inlineCode: paren.after
    };
}

function classifyControlLine(rawLine) {
    const uncommented = cleanText(stripLineComment(rawLine));
    if (uncommented === '') return { kind: 'normal' };

    const cmdLen = readCommandWordLength(uncommented);
    if (cmdLen === 0) return { kind: 'normal' };

    const rawKw = uncommented.slice(0, cmdLen).toLowerCase();
    const restRaw = uncommented.slice(cmdLen);
    const rest = cleanText(restRaw);

    if (matchAssignmentOp(rest) !== null || rest.startsWith('[') || rest.startsWith('{')) {
        return { kind: 'normal' };
    }

    if (rawKw === 'end' && rest === '') {
        return { kind: 'end', keyword: 'end' };
    }

    if (rawKw === 'fun' && (restRaw === '' || isSpaceChar(restRaw[0]))) {
        const parsed = parseFunHeader(rest);
        if (parsed.error) {
            return { kind: 'fun_error', keyword: 'fun', error: parsed.error };
        }
        if (parsed.inlineCode !== '') {
            return {
                kind: 'fun_single',
                keyword: 'fun',
                funcName: parsed.funcName,
                funcNameLower: parsed.funcNameLower,
                params: parsed.params,
                inlineCode: parsed.inlineCode
            };
        }
        return {
            kind: 'fun_multi',
            keyword: 'fun',
            funcName: parsed.funcName,
            funcNameLower: parsed.funcNameLower,
            params: parsed.params,
            inlineCode: ''
        };
    }

    if (rawKw === 'if' && (restRaw === '' || isSpaceChar(restRaw[0]) || restRaw[0] === '(')) {
        const paren = extractParenHead(rest);
        if (paren && paren.after === '') {
            return { kind: 'if_multi', keyword: 'if', condExpr: paren.inside, inlineCode: '' };
        }
        return { kind: 'normal' };
    }

    if (rawKw === 'elseif' && (restRaw === '' || isSpaceChar(restRaw[0]) || restRaw[0] === '(')) {
        const paren = extractParenHead(rest);
        if (paren) {
            return { kind: 'elseif', keyword: 'elseif', condExpr: paren.inside, inlineCode: paren.after };
        }
        return { kind: 'normal' };
    }

    if (rawKw === 'else' && (restRaw === '' || isSpaceChar(restRaw[0]) || restRaw[0] === '(')) {
        if (rest.startsWith('(')) {
            const paren = extractParenHead(rest);
            if (paren) {
                if (paren.after === '') {
                    return { kind: 'else_cond_multi', keyword: 'else', condExpr: paren.inside, inlineCode: '' };
                }
                return { kind: 'normal' };
            }
        }
        return { kind: 'else', keyword: 'else', condExpr: null, inlineCode: rest };
    }

    if (rawKw === 'for' && (restRaw === '' || isSpaceChar(restRaw[0]) || restRaw[0] === '(')) {
        const paren = extractParenHead(rest);
        if (paren && paren.after === '') {
            return { kind: 'for_multi', keyword: 'for', condExpr: paren.inside, inlineCode: '' };
        }
        return { kind: 'normal' };
    }

    if (rawKw === 'while' && (restRaw === '' || isSpaceChar(restRaw[0]) || restRaw[0] === '(')) {
        const paren = extractParenHead(rest);
        if (paren && paren.after === '') {
            return { kind: 'while_multi', keyword: 'while', condExpr: paren.inside, inlineCode: '' };
        }
        return { kind: 'normal' };
    }

    if (rawKw === 'after' && (restRaw === '' || isSpaceChar(restRaw[0]) || restRaw[0] === '(')) {
        const paren = extractParenHead(rest);
        if (paren && paren.after === '') {
            return { kind: 'after_multi', keyword: 'after', condExpr: paren.inside, inlineCode: '' };
        }
        return { kind: 'normal' };
    }

    return { kind: 'normal' };
}

function buildLabelMap(lines, startLineOffset) {
    return { labels: {}, errors: [] };
}

function buildControlFlowStructure(lines, startLineOffset = 1, registerFunctions = false, namespacePrefix = '', sourceFilePath = '') {
    const lineInfos = new Array(lines.length);
    const enclosingByLine = new Array(lines.length);
    const errors = [];
    const stack = [];
    const ns = namespacePrefix ? toCasicKey(namespacePrefix) : '';
    const fileLabel = sourceFilePath ? ('[' + sourceFilePath + ' Line ') : '[Line ';

    for (let idx = 0; idx < lines.length; idx++) {
        const lineNum = startLineOffset + idx;
        const info = classifyControlLine(lines[idx]);
        enclosingByLine[idx] = stack.slice();

        if (info.kind === 'fun_error') {
            errors.push(fileLabel + lineNum + '] ' + info.error);
            lineInfos[idx] = { kind: 'normal' };
            continue;
        }

        if (info.kind === 'fun_single') {
            const fullKey = ns ? (ns + '.' + info.funcNameLower) : info.funcNameLower;
            if (registerFunctions) {
                if (Object.prototype.hasOwnProperty.call(state.functions, fullKey)) {
                    const prev = state.functions[fullKey];
                    const prevLoc = prev.sourceFilePath ? (' (' + prev.sourceFilePath + ')') : '';
                    errors.push(fileLabel + lineNum + '] 同一フォルダ内で関数名 "' + info.funcName + '" が重複しています' + prevLoc);
                } else {
                    state.functions[fullKey] = {
                        name: info.funcName,
                        nameLower: info.funcNameLower,
                        fullKey: fullKey,
                        namespace: ns,
                        sourceFilePath: sourceFilePath || '',
                        params: info.params,
                        isSingleLine: true,
                        inlineCode: info.inlineCode,
                        bodyLines: [],
                        startLineOffset: lineNum
                    };
                }
            }
            lineInfos[idx] = Object.assign({}, info, { fullFuncKey: fullKey, namespacePrefix: ns });
            continue;
        }

        if (info.kind === 'fun_multi') {
            const fullKey = ns ? (ns + '.' + info.funcNameLower) : info.funcNameLower;
            const blk = {
                type: 'fun',
                startLine: idx,
                endLine: lines.length,
                isUnclosed: false,
                funcName: info.funcName,
                funcNameLower: info.funcNameLower,
                fullKey: fullKey,
                namespace: ns,
                params: info.params
            };
            stack.push(blk);
            lineInfos[idx] = Object.assign({}, info, { block: blk, fullFuncKey: fullKey, namespacePrefix: ns });
            continue;
        }

        if (info.kind === 'if_multi') {
            const blk = {
                type: 'if',
                startLine: idx,
                endLine: lines.length,
                isUnclosed: false,
                hasElse: false,
                branches: [{
                    kind: 'if',
                    lineIdx: idx,
                    condExpr: info.condExpr,
                    inlineCode: ''
                }]
            };
            stack.push(blk);
            lineInfos[idx] = Object.assign({}, info, { block: blk });
            continue;
        }

        if (info.kind === 'elseif') {
            const top = stack.length > 0 ? stack[stack.length - 1] : null;
            if (!top || top.type !== 'if' || top.hasElse) {
                errors.push(fileLabel + lineNum + '] 対応する if ブロックのない elseif です');
                lineInfos[idx] = { kind: 'normal' };
            } else {
                const branchIdx = top.branches.length;
                top.branches.push({
                    kind: 'elseif',
                    lineIdx: idx,
                    condExpr: info.condExpr,
                    inlineCode: info.inlineCode
                });
                lineInfos[idx] = Object.assign({}, info, { block: top, branchIndex: branchIdx });
            }
            continue;
        }

        if (info.kind === 'else') {
            const top = stack.length > 0 ? stack[stack.length - 1] : null;
            if (!top || top.type !== 'if' || top.hasElse) {
                errors.push(fileLabel + lineNum + '] 対応する if ブロックのない else です');
                lineInfos[idx] = { kind: 'normal' };
            } else {
                top.hasElse = true;
                const branchIdx = top.branches.length;
                top.branches.push({
                    kind: 'else',
                    lineIdx: idx,
                    condExpr: null,
                    inlineCode: info.inlineCode
                });
                lineInfos[idx] = Object.assign({}, info, { block: top, branchIndex: branchIdx });
            }
            continue;
        }

        if (info.kind === 'else_cond_multi' || info.kind === 'for_multi' || info.kind === 'while_multi' || info.kind === 'after_multi') {
            const bType = info.kind === 'else_cond_multi' ? 'else_cond' : info.keyword;
            const blk = {
                type: bType,
                startLine: idx,
                endLine: lines.length,
                isUnclosed: false
            };
            stack.push(blk);
            lineInfos[idx] = Object.assign({}, info, { block: blk });
            continue;
        }

        if (info.kind === 'end') {
            const top = stack.length > 0 ? stack.pop() : null;
            if (!top) {
                errors.push(fileLabel + lineNum + '] 対応する開始ブロックのない end です');
                lineInfos[idx] = { kind: 'end', block: null };
            } else {
                top.endLine = idx;
                top.isUnclosed = false;
                if (top.type === 'fun' && registerFunctions) {
                    if (Object.prototype.hasOwnProperty.call(state.functions, top.fullKey)) {
                        const prev = state.functions[top.fullKey];
                        const prevLoc = prev.sourceFilePath ? (' (' + prev.sourceFilePath + ')') : '';
                        errors.push(fileLabel + (startLineOffset + top.startLine) + '] 同一フォルダ内で関数名 "' + top.funcName + '" が重複しています' + prevLoc);
                    } else {
                        state.functions[top.fullKey] = {
                            name: top.funcName,
                            nameLower: top.funcNameLower,
                            fullKey: top.fullKey,
                            namespace: top.namespace,
                            sourceFilePath: sourceFilePath || '',
                            params: top.params,
                            isSingleLine: false,
                            inlineCode: '',
                            bodyLines: lines.slice(top.startLine + 1, idx),
                            startLineOffset: startLineOffset + top.startLine + 1
                        };
                    }
                }
                lineInfos[idx] = { kind: 'end', block: top };
            }
            continue;
        }

        lineInfos[idx] = { kind: 'normal' };
    }

    while (stack.length > 0) {
        const unclosed = stack.pop();
        unclosed.isUnclosed = true;
        unclosed.endLine = lines.length;
        errors.push(fileLabel + (startLineOffset + unclosed.startLine) + '] ' + unclosed.type + ' に対応する end がありません');

        if (unclosed.type === 'fun' && registerFunctions) {
            if (Object.prototype.hasOwnProperty.call(state.functions, unclosed.fullKey)) {
                const prev = state.functions[unclosed.fullKey];
                const prevLoc = prev.sourceFilePath ? (' (' + prev.sourceFilePath + ')') : '';
                errors.push(fileLabel + (startLineOffset + unclosed.startLine) + '] 同一フォルダ内で関数名 "' + unclosed.funcName + '" が重複しています' + prevLoc);
            } else {
                state.functions[unclosed.fullKey] = {
                    name: unclosed.funcName,
                    nameLower: unclosed.funcNameLower,
                    fullKey: unclosed.fullKey,
                    namespace: unclosed.namespace,
                    sourceFilePath: sourceFilePath || '',
                    params: unclosed.params,
                    isSingleLine: false,
                    inlineCode: '',
                    bodyLines: lines.slice(unclosed.startLine + 1, lines.length),
                    startLineOffset: startLineOffset + unclosed.startLine + 1
                };
            }
        }
    }

    return {
        lineInfos: lineInfos,
        enclosingByLine: enclosingByLine,
        errors: errors
    };
}

function parseForSpecAndEvaluateCount(insideStr, lineNum) {
    const parts = splitTopLevelComma(insideStr);
    if (parts.length === 0 || (parts.length === 1 && parts[0] === '')) {
        throw new Error('[Line ' + lineNum + '] for命令の繰り返し回数が指定されていません');
    }
    if (parts.length > 2) {
        throw new Error('[Line ' + lineNum + '] for命令の引数が多すぎます');
    }
    let varName = null;
    let countExpr = '';
    if (parts.length === 1) {
        countExpr = parts[0];
    } else {
        varName = parts[0];
        if (!isValidVarIdentifier(varName)) {
            throw new Error('[Line ' + lineNum + '] for命令のループ変数名 "' + varName + '" は変数名として使用できません');
        }
        countExpr = parts[1];
    }
    const countVal = evaluateExpression(countExpr);
    const count = typeof countVal === 'number' ? Math.round(countVal) : Math.round(toCasicNum(countVal));
    return { varName: varName, count: count };
}

function parseAfterSpecAndEvaluate(insideStr) {
    const parts = splitTopLevelComma(insideStr);
    const tickExpr = parts.length >= 1 && parts[0] !== '' ? parts[0] : '1';
    const nameExpr = parts.length >= 2 && parts[1] !== '' ? parts[1] : '""';
    const ticks = Math.max(1, Math.round(toCasicNum(evaluateExpression(tickExpr))));
    const name = toDisplayString(evaluateExpression(nameExpr));
    return { ticks: ticks, name: name };
}

function resolveBreakTargetLine(lineIdx, count, cfStructure, totalLines) {
    const enclosing = (cfStructure && cfStructure.enclosingByLine[lineIdx]) ? cfStructure.enclosingByLine[lineIdx] : [];
    const breakables = enclosing.filter(function(b) {
        return b.type === 'if' || b.type === 'else_cond' || b.type === 'for' || b.type === 'while';
    });
    if (breakables.length === 0) return totalLines;

    const targetIdx = Math.max(0, breakables.length - Math.max(1, count));
    for (let i = breakables.length - 1; i >= targetIdx; i--) {
        if (breakables[i].type === 'for') {
            delete state.forStates[breakables[i].startLine];
        }
    }
    return breakables[targetIdx].endLine + 1;
}

function resolveContinueTargetLine(lineIdx, count, cfStructure, totalLines) {
    const enclosing = (cfStructure && cfStructure.enclosingByLine[lineIdx]) ? cfStructure.enclosingByLine[lineIdx] : [];
    const loops = enclosing.filter(function(b) {
        return b.type === 'for' || b.type === 'while';
    });
    if (loops.length === 0) return totalLines;

    const targetIdx = Math.max(0, loops.length - Math.max(1, count));
    for (let i = loops.length - 1; i > targetIdx; i--) {
        if (loops[i].type === 'for') {
            delete state.forStates[loops[i].startLine];
        }
    }
    return loops[targetIdx].endLine;
}