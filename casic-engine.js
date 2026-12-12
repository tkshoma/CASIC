// ==========================================
// CASIC 高速実行エンジン — プリコンパイル & マルチファイル名前空間対応 (casic-engine.js)
// ==========================================

function getEntryExecutionTarget(preferActive) {
    if (typeof casicFs !== 'undefined') {
        const fileObj = preferActive ? casicFs.getActiveCasicFile() : casicFs.getEntryCasicFile();
        if (fileObj) {
            return {
                path: fileObj.path,
                namespace: fileObj.namespacePrefix || '',
                content: fileObj.content || ''
            };
        }
    }
    const codeEl = document.getElementById('code');
    return {
        path: 'main.casic',
        namespace: '',
        content: codeEl ? codeEl.value : ''
    };
}

function getMainCodeLinesArray(preferActive) {
    const target = getEntryExecutionTarget(preferActive);
    return stripZeroWidthChars(target.content).split('\r\n').join('\n').split('\n');
}

function sleepAsync(ms) {
    return new Promise(function(resolve) {
        setTimeout(resolve, ms);
    });
}

function checkAbort() {
    if (state.isAborting) {
        throw new Error('実行がユーザーによって強制停止されました');
    }
}

function pushDeferredErrors(errs) {
    if (!errs || errs.length === 0) return;
    if (!Array.isArray(state.deferredErrors)) state.deferredErrors = [];
    for (let i = 0; i < errs.length; i++) {
        state.deferredErrors.push(errs[i]);
    }
}

function drainDeferredErrors() {
    if (!Array.isArray(state.deferredErrors) || state.deferredErrors.length === 0) return [];
    const copy = state.deferredErrors.slice();
    state.deferredErrors = [];
    return copy;
}

function readFunctionPathLength(str) {
    if (!str || !isVarStartChar(str[0])) return 0;
    let i = 1;
    while (i < str.length && isIdentPartChar(str[i])) i++;
    while (i < str.length && str[i] === '.') {
        if (i + 1 < str.length && isVarStartChar(str[i + 1])) {
            let next = i + 2;
            while (next < str.length && isIdentPartChar(str[next])) next++;
            i = next;
        } else {
            break;
        }
    }
    return i;
}

// ==========================================
// 1. ステートメント & 行ブロックのプリコンパイラ
// ==========================================

function tryCompileDynamicVarAssignmentOp(trimmed, lineNum) {
    if (!trimmed || trimmed.length < 5) return null;
    if (trimmed.slice(0, 3).toLowerCase() !== 'var') return null;

    const afterVar = trimmed.slice(3);
    if (afterVar.length === 0 || (!isSpaceChar(afterVar[0]) && afterVar[0] !== '(')) return null;

    const paren = extractParenHead(afterVar);
    if (!paren) return null;

    const op = matchAssignmentOp(paren.after);
    if (!op) return null;

    const rhsRaw = cleanText(paren.after.slice(op.length));
    let defaultVal = "";
    if (op === '+=' || op === '-=') defaultVal = 1;
    else if (op !== '=' && op !== '&=') defaultVal = 0;

    const rhsAst = rhsRaw === ''
        ? { kind: 'LIT', value: defaultVal, isTrueSpecial: false }
        : compileExpressionToAst(rhsRaw);

    return {
        opType: 'VAR_DYN_ASSIGN',
        lineNum: lineNum,
        nameExpr: paren.inside,
        nameAst: compileExpressionToAst(paren.inside),
        assignOp: op,
        rhsRaw: rhsRaw,
        rhsAst: rhsAst,
        hasParen: (paren.inside.indexOf('(') !== -1 || rhsRaw.indexOf('(') !== -1),
        rawText: trimmed
    };
}

function tryCompileVariableAssignmentOp(trimmed, lineNum) {
    if (!trimmed || !isVarStartChar(trimmed[0])) return null;
    let i = 1;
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

    const varKey = toCasicKey(varName);
    const rhsRaw = cleanText(rest.slice(op.length));
    let rhsAst = null;
    let constNum = null;

    if (rhsRaw === '') {
        if (op === '+=' || op === '-=') {
            constNum = 1;
            rhsAst = { kind: 'LIT', value: 1, isTrueSpecial: false };
        } else if (op === '=' || op === '&=') {
            rhsAst = { kind: 'LIT', value: "", isTrueSpecial: false };
        } else {
            constNum = 0;
            rhsAst = { kind: 'LIT', value: 0, isTrueSpecial: false };
        }
    } else {
        rhsAst = compileExpressionToAst(rhsRaw);
        if (rhsAst.kind === 'LIT' && typeof rhsAst.value === 'number') {
            constNum = rhsAst.value;
        }
    }

    return {
        opType: 'VAR_ASSIGN',
        lineNum: lineNum,
        varKey: varKey,
        assignOp: op,
        rhsRaw: rhsRaw,
        rhsAst: rhsAst,
        constNum: constNum,
        hasParen: (rhsRaw.indexOf('(') !== -1),
        rawText: trimmed
    };
}

function tryCompileBracketAssignmentOp(trimmed, lineNum) {
    if (!trimmed || !isVarStartChar(trimmed[0])) return null;
    let i = 1;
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
    const targetKey = toCasicKey(targetName);

    let defaultVal = "";
    if (op === '+=' || op === '-=') defaultVal = 1;
    else if (op !== '=' && op !== '&=') defaultVal = 0;

    const rhsAst = rhsRaw === ''
        ? { kind: 'LIT', value: defaultVal, isTrueSpecial: false }
        : compileExpressionToAst(rhsRaw);

    if (insideBracket !== '') {
        const parsedIndices = parseBracketIndexExprList(insideBracket);
        const indexExprs = parsedIndices.exprs;
        if (indexExprs.length === 1 && !parsedIndices.isSemicolon) {
            return {
                opType: 'BRACKET_ASSIGN_1',
                lineNum: lineNum,
                targetName: targetName,
                targetKey: targetKey,
                assignOp: op,
                idxAst: compileExpressionToAst(indexExprs[0]),
                idxRaw: indexExprs[0],
                rhsAst: rhsAst,
                rhsRaw: rhsRaw,
                hasParen: (trimmed.indexOf('(') !== -1),
                rawText: trimmed
            };
        }
    }

    return {
        opType: 'BRACKET_ASSIGN_GEN',
        lineNum: lineNum,
        hasParen: (trimmed.indexOf('(') !== -1),
        rawText: trimmed
    };
}

function tryCompileDictBraceAssignmentOp(trimmed, lineNum) {
    if (!trimmed || !isVarStartChar(trimmed[0])) return null;
    let i = 1;
    while (i < trimmed.length && isIdentPartChar(trimmed[i])) i++;
    while (i < trimmed.length && isSpaceChar(trimmed[i])) i++;
    if (trimmed[i] !== '{' || trimmed[i + 1] !== '}') return null;

    const afterBrace = cleanText(trimmed.slice(i + 2));
    const op = matchAssignmentOp(afterBrace);
    if (!op) return null;

    return {
        opType: 'DICT_BRACE_ASSIGN',
        lineNum: lineNum,
        hasParen: (trimmed.indexOf('(') !== -1),
        rawText: trimmed
    };
}

function compileForHeaderSpec(insideStr, lineNum) {
    const parts = splitTopLevelComma(insideStr);
    if (parts.length === 0 || (parts.length === 1 && parts[0] === '')) {
        return { error: '[Line ' + lineNum + '] for命令の繰り返し回数が指定されていません' };
    }
    if (parts.length > 2) {
        return { error: '[Line ' + lineNum + '] for命令の引数が多すぎます' };
    }
    let varKey = null;
    let countExpr = '';
    if (parts.length === 1) {
        countExpr = parts[0];
    } else {
        const varName = parts[0];
        if (!isValidVarIdentifier(varName)) {
            return { error: '[Line ' + lineNum + '] for命令のループ変数名 "' + varName + '" は変数名として使用できません' };
        }
        varKey = toCasicKey(varName);
        countExpr = parts[1];
    }
    return {
        error: null,
        varKey: varKey,
        countExpr: countExpr,
        countAst: compileExpressionToAst(countExpr),
        hasParen: (countExpr.indexOf('(') !== -1)
    };
}

function compileSingleStatement(stmtRaw, lineNum) {
    const trimmed = cleanText(stmtRaw);
    if (trimmed === '') return null;

    const dynVarOp = tryCompileDynamicVarAssignmentOp(trimmed, lineNum);
    if (dynVarOp) return dynVarOp;

    const dictOp = tryCompileDictBraceAssignmentOp(trimmed, lineNum);
    if (dictOp) return dictOp;

    const bracketOp = tryCompileBracketAssignmentOp(trimmed, lineNum);
    if (bracketOp) return bracketOp;

    const varOp = tryCompileVariableAssignmentOp(trimmed, lineNum);
    if (varOp) return varOp;

    const identEnd = readFunctionPathLength(trimmed);
    const firstWordKey = identEnd > 0 ? toCasicKey(trimmed.slice(0, identEnd)) : '';
    const restAfterIdent = identEnd > 0 ? cleanText(trimmed.slice(identEnd)) : '';

    const cmdLen = readCommandWordLength(trimmed);
    const rawCmdLower = cmdLen > 0 ? trimmed.slice(0, cmdLen).toLowerCase() : '';
    const cmdLower = cmdLen > 0 ? normalizeCommandName(rawCmdLower) : '';
    const rest = cmdLen > 0 ? trimmed.slice(cmdLen) : '';
    const restTrimmed = cleanText(rest);

    if (cmdLower === 'for' && restTrimmed.startsWith('(')) {
        const paren = extractParenHead(restTrimmed);
        if (!paren) {
            return { opType: 'ERROR', lineNum: lineNum, message: '[Line ' + lineNum + '] for命令の括弧が正しくありません' };
        }
        if (paren.after === '') return null;
        const forSpec = compileForHeaderSpec(paren.inside, lineNum);
        if (forSpec.error) {
            return { opType: 'ERROR', lineNum: lineNum, message: forSpec.error };
        }
        return {
            opType: 'INLINE_FOR',
            lineNum: lineNum,
            varKey: forSpec.varKey,
            countExpr: forSpec.countExpr,
            countAst: forSpec.countAst,
            countHasParen: forSpec.hasParen,
            bodyOps: compileInlineStatements(paren.after, lineNum),
            rawText: trimmed
        };
    }

    if ((cmdLower === 'if' || cmdLower === 'else') && restTrimmed.startsWith('(')) {
        const paren = extractParenHead(restTrimmed);
        if (!paren) {
            return { opType: 'ERROR', lineNum: lineNum, message: '[Line ' + lineNum + '] ' + cmdLower + '命令の条件括弧が正しくありません' };
        }
        if (paren.after === '') return null;
        return {
            opType: 'INLINE_IF',
            lineNum: lineNum,
            invert: (cmdLower === 'else'),
            condExpr: paren.inside,
            condAst: compileExpressionToAst(paren.inside),
            condHasParen: (paren.inside.indexOf('(') !== -1),
            bodyOps: compileInlineStatements(paren.after, lineNum),
            rawText: trimmed
        };
    }

    if (cmdLower === 'while' && restTrimmed.startsWith('(')) {
        const paren = extractParenHead(restTrimmed);
        if (!paren) {
            return { opType: 'ERROR', lineNum: lineNum, message: '[Line ' + lineNum + '] while命令の括弧が正しくありません' };
        }
        if (paren.after === '') return null;
        return {
            opType: 'INLINE_WHILE',
            lineNum: lineNum,
            condExpr: paren.inside,
            condAst: compileExpressionToAst(paren.inside),
            condHasParen: (paren.inside.indexOf('(') !== -1),
            bodyOps: compileInlineStatements(paren.after, lineNum),
            rawText: trimmed
        };
    }

    if (cmdLower === 'break' || cmdLower === 'continue') {
        let countAst = null;
        let constCount = 1;
        let exprStr = '';
        if (restTrimmed !== '') {
            const paren = extractParenHead(restTrimmed);
            exprStr = paren ? paren.inside : restTrimmed;
            if (exprStr !== '') {
                countAst = compileExpressionToAst(exprStr);
                if (countAst.kind === 'LIT' && typeof countAst.value === 'number') {
                    constCount = Math.max(1, Math.round(countAst.value));
                    countAst = null;
                }
            }
        }
        return {
            opType: 'BREAK_CONT',
            lineNum: lineNum,
            mode: cmdLower,
            constCount: constCount,
            countAst: countAst,
            countExpr: exprStr,
            hasParen: (exprStr.indexOf('(') !== -1),
            rawText: trimmed
        };
    }

    if (cmdLower === 'return' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '(' || rest[0] === '"' || rest[0] === "'" || rest[0] === '/' || rest[0] === '[' || rest[0] === '{')) {
        const retAst = restTrimmed === ''
            ? { kind: 'LIT', value: "", isTrueSpecial: false }
            : compileExpressionToAst(restTrimmed);
        return {
            opType: 'RETURN',
            lineNum: lineNum,
            retExpr: restTrimmed,
            retAst: retAst,
            hasParen: (restTrimmed.indexOf('(') !== -1),
            rawText: trimmed
        };
    }

    if (cmdLower === 'exit' && (rest === '' || isSpaceChar(rest[0]))) {
        return {
            opType: 'EXIT',
            lineNum: lineNum,
            rawCmdLower: rawCmdLower,
            restTrimmed: restTrimmed,
            rawText: trimmed
        };
    }

    return {
        opType: 'GENERIC_CMD',
        lineNum: lineNum,
        firstWordKey: firstWordKey,
        restAfterIdent: restAfterIdent,
        cmdLen: cmdLen,
        rawCmdLower: rawCmdLower,
        cmdLower: cmdLower,
        rest: rest,
        restTrimmed: restTrimmed,
        hasParen: (trimmed.indexOf('(') !== -1),
        rawText: trimmed
    };
}

function compileInlineStatements(codeStr, lineNum) {
    const stmts = splitStatementsByColon(codeStr);
    const ops = [];
    for (let i = 0; i < stmts.length; i++) {
        const op = compileSingleStatement(stmts[i], lineNum);
        if (op !== null) ops.push(op);
    }
    return ops;
}

function compileProgramStructure(lines, startLineOffset, registerFunctions, namespacePrefix = '', sourceFilePath = '') {
    const labelScan = buildLabelMap(lines, startLineOffset);
    const cfStructure = buildControlFlowStructure(lines, startLineOffset, registerFunctions, namespacePrefix, sourceFilePath);
    const totalLines = lines.length;
    const compiledLines = new Array(totalLines);

    for (let lineIdx = 0; lineIdx < totalLines; lineIdx++) {
        const lineNum = startLineOffset + lineIdx;
        const info = cfStructure.lineInfos[lineIdx] || { kind: 'normal' };

        if (info.kind === 'fun_single' || info.kind === 'fun_multi') {
            compiledLines[lineIdx] = {
                kind: info.kind,
                lineNum: lineNum,
                jumpLine: info.kind === 'fun_multi' ? (info.block.endLine + 1) : (lineIdx + 1)
            };
            continue;
        }

        if (info.kind === 'after_multi') {
            compiledLines[lineIdx] = {
                kind: 'after_multi',
                lineNum: lineNum,
                condExpr: info.condExpr,
                hasParen: (info.condExpr.indexOf('(') !== -1),
                bodyLines: lines.slice(lineIdx + 1, info.block.endLine),
                bodyOffset: startLineOffset + lineIdx + 1,
                jumpLine: info.block.endLine + 1
            };
            continue;
        }

        if (info.kind === 'if_multi') {
            const blk = info.block;
            const compBranches = blk.branches.map(function(br, bIdx) {
                const isElse = (br.kind === 'else');
                const condExpr = isElse ? null : br.condExpr;
                return {
                    kind: br.kind,
                    lineIdx: br.lineIdx,
                    lineNum: startLineOffset + br.lineIdx,
                    condExpr: condExpr,
                    condAst: isElse ? null : compileExpressionToAst(condExpr),
                    hasParen: isElse ? false : (condExpr.indexOf('(') !== -1),
                    inlineOps: (br.inlineCode && br.inlineCode !== '')
                        ? compileInlineStatements(br.inlineCode, startLineOffset + br.lineIdx)
                        : null,
                    bodyStartLine: br.lineIdx + 1,
                    nextBranchLine: (bIdx + 1 < blk.branches.length) ? blk.branches[bIdx + 1].lineIdx : (blk.endLine + 1)
                };
            });
            blk._compiledBranches = compBranches;
            compiledLines[lineIdx] = {
                kind: 'if_multi',
                lineNum: lineNum,
                block: blk,
                compBranches: compBranches,
                endJumpLine: blk.endLine + 1
            };
            continue;
        }

        if (info.kind === 'elseif' || info.kind === 'else') {
            const blk = info.block;
            const compBranches = blk ? (blk._compiledBranches || null) : null;
            compiledLines[lineIdx] = {
                kind: info.kind,
                lineNum: lineNum,
                block: blk,
                branchIndex: info.branchIndex,
                compBranches: compBranches,
                endJumpLine: blk ? (blk.endLine + 1) : (lineIdx + 1)
            };
            continue;
        }

        if (info.kind === 'else_cond_multi') {
            compiledLines[lineIdx] = {
                kind: 'else_cond_multi',
                lineNum: lineNum,
                condExpr: info.condExpr,
                condAst: compileExpressionToAst(info.condExpr),
                hasParen: (info.condExpr.indexOf('(') !== -1),
                bodyStartLine: lineIdx + 1,
                endJumpLine: info.block.endLine + 1
            };
            continue;
        }

        if (info.kind === 'for_multi') {
            const forSpec = compileForHeaderSpec(info.condExpr, lineNum);
            compiledLines[lineIdx] = {
                kind: 'for_multi',
                lineNum: lineNum,
                forSpec: forSpec,
                condExpr: info.condExpr,
                bodyStartLine: lineIdx + 1,
                endJumpLine: info.block.endLine + 1
            };
            continue;
        }

        if (info.kind === 'while_multi') {
            compiledLines[lineIdx] = {
                kind: 'while_multi',
                lineNum: lineNum,
                condExpr: info.condExpr,
                condAst: compileExpressionToAst(info.condExpr),
                hasParen: (info.condExpr.indexOf('(') !== -1),
                bodyStartLine: lineIdx + 1,
                endJumpLine: info.block.endLine + 1
            };
            continue;
        }

        if (info.kind === 'end') {
            const blk = info.block;
            compiledLines[lineIdx] = {
                kind: 'end',
                lineNum: lineNum,
                block: blk,
                blockType: blk ? blk.type : null,
                startLine: blk ? blk.startLine : -1,
                nextLine: lineIdx + 1
            };
            continue;
        }

        compiledLines[lineIdx] = {
            kind: 'normal',
            lineNum: lineNum,
            stmtOps: compileInlineStatements(lines[lineIdx], lineNum),
            nextLine: lineIdx + 1
        };
    }

    return {
        lines: lines,
        startLineOffset: startLineOffset,
        namespacePrefix: namespacePrefix || '',
        sourceFilePath: sourceFilePath || '',
        labelScan: labelScan,
        cfStructure: cfStructure,
        compiledLines: compiledLines
    };
}

let cachedProgramKey = null;
let cachedCompiledProgram = null;

function getCompiledProgramForTarget(preferActive) {
    const target = getEntryExecutionTarget(preferActive);
    const cacheKey = target.path + '\0' + target.namespace + '\0' + target.content;
    if (cachedCompiledProgram && cachedProgramKey === cacheKey) {
        return cachedCompiledProgram;
    }
    const lines = stripZeroWidthChars(target.content).split('\r\n').join('\n').split('\n');
    cachedProgramKey = cacheKey;
    cachedCompiledProgram = compileProgramStructure(lines, 1, false, target.namespace, target.path);
    return cachedCompiledProgram;
}

// ==========================================
// 2. 遷移・tick・予約タスク処理
// ==========================================

function handleActionTransition(action, lineIdx, lineNum, lineOutput, errors, labelMap, cfStructure, totalLines) {
    if (action.type === 'stop') {
        return { output: lineOutput, errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: true };
    }
    if (action.type === 'return') {
        return { output: lineOutput, errors: errors, nextLineIdx: totalLines, nextEvalBranch: false, halted: true, stopped: false, returnValue: action.value };
    }
    if (action.type === 'fin') {
        return { output: lineOutput, errors: errors, nextLineIdx: totalLines, nextEvalBranch: false, halted: true, stopped: false };
    }
    if (action.type === 'break') {
        const targetLine = resolveBreakTargetLine(lineIdx, action.count, cfStructure, totalLines);
        return { output: lineOutput, errors: errors, nextLineIdx: targetLine, nextEvalBranch: false, halted: false, stopped: false };
    }
    if (action.type === 'continue') {
        const targetLine = resolveContinueTargetLine(lineIdx, action.count, cfStructure, totalLines);
        return { output: lineOutput, errors: errors, nextLineIdx: targetLine, nextEvalBranch: false, halted: false, stopped: false };
    }
    return { output: lineOutput, errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
}

function updateWatchedVarsOnTick() {
    const keys = Object.keys(state.watchedVars);
    for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        state.watchedVars[k].prevVal = getVarByKey(k);
    }
}

function collectDueAfterTasksOnTick() {
    const dueTasks = [];
    const remaining = [];
    const currentSnapshot = state.afterTasks.slice();
    state.afterTasks = [];

    for (let i = 0; i < currentSnapshot.length; i++) {
        const task = currentSnapshot[i];
        if (task.cancelled) continue;
        task.remainingTicks -= 1;
        if (task.remainingTicks <= 0) {
            dueTasks.push(task);
        } else {
            remaining.push(task);
        }
    }
    state.afterTasks = remaining;
    return dueTasks;
}

function executeDueAfterTasksSync(dueTasks) {
    let totalOut = '';
    for (let i = 0; i < dueTasks.length; i++) {
        const task = dueTasks[i];
        if (task.cancelled) continue;
        const savedNs = state.currentNamespace;
        if (typeof task.namespace === 'string') state.currentNamespace = task.namespace;
        try {
            if (task.isSingleLine) {
                if (!task._compiledOps) {
                    task._compiledOps = compileInlineStatements(task.inlineCode, task.startLineOffset);
                }
                const sub = executeCompiledOpsSync(task._compiledOps);
                totalOut += sub.output;
                if (sub.error) throw new Error(sub.error);
            } else {
                if (!task._compiledProg) {
                    task._compiledProg = compileProgramStructure(task.bodyLines, task.startLineOffset, false, task.namespace || '', '');
                }
                const prog = task._compiledProg;
                if (prog.cfStructure.errors.length > 0) pushDeferredErrors(prog.cfStructure.errors);

                let lineIdx = 0;
                let evalBranchFlag = false;
                let steps = 0;
                while (lineIdx >= 0 && lineIdx < prog.compiledLines.length) {
                    steps++;
                    if (!state.isGameMode && steps > 100000) throw new Error('after予約タスク内の実行ステップ数が上限を超えました');
                    const stepRes = executeCompiledLineSync(lineIdx, prog, evalBranchFlag);
                    totalOut += stepRes.output;
                    if (stepRes.errors && stepRes.errors.length > 0) throw new Error(stepRes.errors[0]);
                    if (stepRes.halted || stepRes.stopped) break;
                    lineIdx = stepRes.nextLineIdx;
                    evalBranchFlag = stepRes.nextEvalBranch;
                }
            }
        } finally {
            state.currentNamespace = savedNs;
        }
    }
    return totalOut;
}

async function executeDueAfterTasksAsync(dueTasks) {
    let totalOut = '';
    let sliceStart = performance.now();
    for (let i = 0; i < dueTasks.length; i++) {
        const task = dueTasks[i];
        if (task.cancelled) continue;
        const savedNs = state.currentNamespace;
        if (typeof task.namespace === 'string') state.currentNamespace = task.namespace;
        try {
            if (task.isSingleLine) {
                if (!task._compiledOps) {
                    task._compiledOps = compileInlineStatements(task.inlineCode, task.startLineOffset);
                }
                const sub = await executeCompiledOpsAsync(task._compiledOps);
                totalOut += sub.output;
                if (sub.error) throw new Error(sub.error);
            } else {
                if (!task._compiledProg) {
                    task._compiledProg = compileProgramStructure(task.bodyLines, task.startLineOffset, false, task.namespace || '', '');
                }
                const prog = task._compiledProg;
                if (prog.cfStructure.errors.length > 0) pushDeferredErrors(prog.cfStructure.errors);

                let lineIdx = 0;
                let evalBranchFlag = false;
                let steps = 0;
                while (lineIdx >= 0 && lineIdx < prog.compiledLines.length) {
                    checkAbort();
                    steps++;
                    if ((steps & 4095) === 0 && performance.now() - sliceStart > 25) {
                        await sleepAsync(0);
                        sliceStart = performance.now();
                    }
                    if (!state.isGameMode && steps > 100000) throw new Error('after予約タスク内の実行ステップ数が上限を超えました');
                    const stepRes = await executeCompiledLineAsync(lineIdx, prog, evalBranchFlag);
                    totalOut += stepRes.output;
                    if (stepRes.errors && stepRes.errors.length > 0) throw new Error(stepRes.errors[0]);
                    if (stepRes.halted || stepRes.stopped) break;
                    lineIdx = stepRes.nextLineIdx;
                    evalBranchFlag = stepRes.nextEvalBranch;
                }
            }
        } finally {
            state.currentNamespace = savedNs;
        }
    }
    return totalOut;
}

// ==========================================
// 3. プリコンパイル済みステートメントの高速実行（同期）
// ==========================================

function executeFastDynamicVarAssignOp(opObj) {
    const varKey = validateDynamicVarName(evaluateCompiledAst(opObj.nameAst));
    const op = opObj.assignOp;
    const rhsVal = evaluateCompiledAst(opObj.rhsAst);

    if (op === '=') {
        setVarByKey(varKey, rhsVal);
        return;
    }
    const cur = getVarByKey(varKey);
    if (op === '&=') {
        setVarByKey(varKey, toDisplayString(cur) + toDisplayString(rhsVal));
        return;
    }
    if (typeof cur === 'number' && typeof rhsVal === 'number' && (op === '+=' || op === '-=')) {
        const res = op === '+=' ? (cur + rhsVal) : (cur - rhsVal);
        if (Number.isSafeInteger(res)) {
            setVarByKey(varKey, res);
            return;
        }
    }
    setVarByKey(varKey, applyNumericBinaryOp(cur, rhsVal, op.slice(0, -1)));
}

function executeFastVarAssignOp(opObj) {
    const varKey = opObj.varKey;
    const op = opObj.assignOp;

    if (op === '+=' || op === '-=') {
        const cur = getVarByKey(varKey);
        if (typeof cur === 'number' && opObj.constNum !== null) {
            const res = op === '+=' ? (cur + opObj.constNum) : (cur - opObj.constNum);
            if (Number.isSafeInteger(res)) {
                setVarByKey(varKey, res);
                return;
            }
        }
        const rhsVal = opObj.constNum !== null ? opObj.constNum : evaluateCompiledAst(opObj.rhsAst);
        if (typeof cur === 'number' && typeof rhsVal === 'number') {
            const res = op === '+=' ? (cur + rhsVal) : (cur - rhsVal);
            if (Number.isSafeInteger(res)) {
                setVarByKey(varKey, res);
                return;
            }
        }
        setVarByKey(varKey, applyNumericBinaryOp(cur, rhsVal, op === '+=' ? '+' : '-'));
        return;
    }

    if (op === '=') {
        const val = evaluateCompiledAst(opObj.rhsAst);
        setVarByKey(varKey, val);
        return;
    }

    const cur = getVarByKey(varKey);
    const rhsVal = evaluateCompiledAst(opObj.rhsAst);

    if (op === '&=') {
        setVarByKey(varKey, toDisplayString(cur) + toDisplayString(rhsVal));
        return;
    }

    if (typeof cur === 'number' && typeof rhsVal === 'number') {
        if (op === '*=') {
            const res = cur * rhsVal;
            if (Number.isSafeInteger(res)) { setVarByKey(varKey, res); return; }
        } else if (op === '/=' && rhsVal !== 0) {
            setVarByKey(varKey, Math.trunc(cur / rhsVal));
            return;
        } else if (op === '%=' && rhsVal !== 0) {
            const absB = Math.abs(rhsVal);
            setVarByKey(varKey, ((cur % absB) + absB) % absB);
            return;
        }
    }

    const baseOp = op.slice(0, -1);
    setVarByKey(varKey, applyNumericBinaryOp(cur, rhsVal, baseOp));
}

function executeFastBracket1AssignOp(opObj) {
    const targetKey = opObj.targetKey;
    const op = opObj.assignOp;
    const idxVal = evaluateCompiledAst(opObj.idxAst);

    if (hasDictByKey(targetKey)) {
        const keyStr = toDisplayString(idxVal);
        const dictObj = getDictByKey(targetKey);
        const oldVal = Object.prototype.hasOwnProperty.call(dictObj, keyStr) ? dictObj[keyStr] : "";
        const rhsVal = evaluateCompiledAst(opObj.rhsAst);

        if (op === '=') {
            dictObj[keyStr] = Array.isArray(rhsVal) ? formatArrayAsCasicString(rhsVal) : toVarStorage(rhsVal);
        } else if (op === '&=') {
            dictObj[keyStr] = toDisplayString(oldVal) + toDisplayString(rhsVal);
        } else {
            dictObj[keyStr] = applyNumericBinaryOp(oldVal, rhsVal, op.slice(0, -1));
        }
        if (!targetKey.startsWith('_') || state.callStack.length === 0) {
            state.lastModified = { kind: 'dict', key: targetKey };
        }
        return;
    }

    let idx = 0;
    if (typeof idxVal === 'number' && Number.isFinite(idxVal)) {
        idx = Math.trunc(idxVal);
    } else {
        const parsedNum = parseCasicNumber(idxVal);
        if (!parsedNum.isValidNum) {
            throw new Error('辞書 "' + opObj.targetName + '{}" が未宣言であるか、配列の要素番号に数値以外が指定されています: ' + opObj.idxRaw);
        }
        idx = Math.trunc(parsedNum.num);
    }
    if (idx < 1) {
        throw new Error('配列の要素番号には1以上の整数を指定してください (指定値: ' + idx + ')');
    }

    const info = resolveArrayStoreByKey(targetKey);
    if (Object.prototype.hasOwnProperty.call(info.dictStore, targetKey)) {
        throw new Error('名前 "' + targetKey + '" は既に辞書として使用されているため、配列名と重複できません');
    }
    let arr = info.store[targetKey];
    if (!arr) {
        arr = [];
        info.store[targetKey] = arr;
    }
    while (arr.length < idx) {
        arr.push("");
    }

    const rhsVal = evaluateCompiledAst(opObj.rhsAst);
    if (op === '=') {
        arr[idx - 1] = Array.isArray(rhsVal) ? cloneArrayDeep(rhsVal) : toVarStorage(rhsVal);
    } else {
        const oldRaw = arr[idx - 1];
        const oldVal = Array.isArray(oldRaw) ? formatArrayAsCasicString(oldRaw) : oldRaw;
        if (op === '&=') {
            arr[idx - 1] = toDisplayString(oldVal) + toDisplayString(rhsVal);
        } else if (typeof oldVal === 'number' && typeof rhsVal === 'number' && (op === '+=' || op === '-=')) {
            const res = op === '+=' ? (oldVal + rhsVal) : (oldVal - rhsVal);
            arr[idx - 1] = Number.isSafeInteger(res) ? res : String(res);
        } else {
            arr[idx - 1] = applyNumericBinaryOp(oldVal, rhsVal, op.slice(0, -1));
        }
    }
    if (!info.isLocal) {
        state.lastModified = { kind: 'arr', key: targetKey };
    }
}

function executeCompiledOpSync(opObj) {
    if (!opObj) return { output: '', error: null, action: null };
    const lineNum = opObj.lineNum;

    state.totalSteps++;
    if (!state.isGameMode && state.totalSteps > 200000) {
        return { output: '', error: '[Line ' + lineNum + '] 実行ステップ数が上限を超えました', action: { type: 'fin' } };
    }

    try {
        switch (opObj.opType) {
            case 'VAR_DYN_ASSIGN':
                executeFastDynamicVarAssignOp(opObj);
                return { output: state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '', error: null, action: null };

            case 'VAR_ASSIGN':
                executeFastVarAssignOp(opObj);
                return { output: state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '', error: null, action: null };

            case 'BRACKET_ASSIGN_1':
                executeFastBracket1AssignOp(opObj);
                return { output: state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '', error: null, action: null };

            case 'BRACKET_ASSIGN_GEN':
                tryExecuteBracketAssignment(opObj.rawText);
                return { output: state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '', error: null, action: null };

            case 'DICT_BRACE_ASSIGN':
                tryExecuteDictBraceAssignment(opObj.rawText, lineNum);
                return { output: state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '', error: null, action: null };

            case 'INLINE_FOR': {
                const countVal = evaluateCompiledAst(opObj.countAst);
                const count = typeof countVal === 'number' ? Math.round(countVal) : Math.round(toCasicNum(countVal));
                let totalOut = state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '';
                const varKey = opObj.varKey;
                const bodyOps = opObj.bodyOps;

                for (let iter = 1; iter <= count; iter++) {
                    if (varKey !== null) setVarByKey(varKey, iter);
                    const subRes = executeCompiledOpsSync(bodyOps);
                    if (subRes.output !== '') totalOut += subRes.output;
                    if (subRes.error) return { output: totalOut, error: subRes.error, action: subRes.action };
                    if (subRes.action) {
                        if (subRes.action.type === 'break') {
                            if (subRes.action.count > 1) return { output: totalOut, error: null, action: { type: 'break', count: subRes.action.count - 1 } };
                            break;
                        }
                        if (subRes.action.type === 'continue') {
                            if (subRes.action.count > 1) return { output: totalOut, error: null, action: { type: 'continue', count: subRes.action.count - 1 } };
                            continue;
                        }
                        return { output: totalOut, error: null, action: subRes.action };
                    }
                }
                return { output: totalOut, error: null, action: null };
            }

            case 'INLINE_IF': {
                const condVal = evaluateCompiledAst(opObj.condAst);
                const preOut = state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '';
                const truth = isCasicTruthy(condVal);
                if (opObj.invert ? !truth : truth) {
                    const subRes = executeCompiledOpsSync(opObj.bodyOps);
                    return { output: preOut + subRes.output, error: subRes.error, action: subRes.action };
                }
                return { output: preOut, error: null, action: null };
            }

            case 'INLINE_WHILE': {
                let totalOut = '';
                let loopCounter = 0;
                const bodyOps = opObj.bodyOps;
                while (true) {
                    loopCounter++;
                    if (!state.isGameMode && loopCounter > 100000) {
                        return { output: totalOut, error: '[Line ' + lineNum + '] 無限ループの可能性があります', action: null };
                    }
                    const condVal = evaluateCompiledAst(opObj.condAst);
                    if (state.funcOutputBuffer !== '') totalOut += flushFunctionOutput('');
                    if (!isCasicTruthy(condVal)) break;
                    const subRes = executeCompiledOpsSync(bodyOps);
                    if (subRes.output !== '') totalOut += subRes.output;
                    if (subRes.error) return { output: totalOut, error: subRes.error, action: subRes.action };
                    if (subRes.action) {
                        if (subRes.action.type === 'break') {
                            if (subRes.action.count > 1) return { output: totalOut, error: null, action: { type: 'break', count: subRes.action.count - 1 } };
                            break;
                        }
                        if (subRes.action.type === 'continue') {
                            if (subRes.action.count > 1) return { output: totalOut, error: null, action: { type: 'continue', count: subRes.action.count - 1 } };
                            continue;
                        }
                        return { output: totalOut, error: null, action: subRes.action };
                    }
                }
                return { output: totalOut, error: null, action: null };
            }

            case 'BREAK_CONT': {
                const count = opObj.countAst
                    ? Math.max(1, Math.round(toCasicNum(evaluateCompiledAst(opObj.countAst))))
                    : opObj.constCount;
                return { output: state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '', error: null, action: { type: opObj.mode, count: count } };
            }

            case 'RETURN': {
                const retVal = evaluateCompiledAst(opObj.retAst);
                return { output: state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '', error: null, action: { type: 'return', value: retVal } };
            }

            case 'EXIT': {
                if (opObj.restTrimmed !== '') {
                    return { output: '', error: '[Line ' + lineNum + '] ' + opObj.rawCmdLower + '命令に引数は指定できません', action: null };
                }
                return { output: '', error: null, action: { type: 'fin' } };
            }

            case 'ERROR':
                return { output: '', error: opObj.message, action: null };

            default:
                return executeStatementSync(opObj.rawText, lineNum);
        }
    } catch (e) {
        return { output: flushFunctionOutput(''), error: '[Line ' + lineNum + '] 実行エラー: ' + e.message, action: null };
    }
}

function executeCompiledOpsSync(ops) {
    let out = '';
    for (let i = 0; i < ops.length; i++) {
        const res = executeCompiledOpSync(ops[i]);
        if (res.output !== '') out += res.output;
        if (res.error || res.action) return { output: out, error: res.error, action: res.action };
    }
    return { output: out, error: null, action: null };
}

function evaluateCompiledIfBranchSync(compBranches, startBranchIdx, endJumpLine) {
    for (let bIdx = startBranchIdx; bIdx < compBranches.length; bIdx++) {
        const br = compBranches[bIdx];
        const isTaken = (br.kind === 'else') ? true : isCasicTruthy(evaluateCompiledAst(br.condAst));
        const preOut = state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '';
        if (isTaken) {
            let inlineRes = { output: preOut, error: null, action: null };
            if (br.inlineOps && br.inlineOps.length > 0) {
                const sub = executeCompiledOpsSync(br.inlineOps);
                inlineRes = { output: preOut + sub.output, error: sub.error, action: sub.action };
            }
            return { taken: true, nextLineIdx: br.bodyStartLine, evaluateBranchOnNext: false, inlineRes: inlineRes };
        }
        if (bIdx + 1 < compBranches.length) {
            return { taken: false, nextLineIdx: br.nextBranchLine, evaluateBranchOnNext: true, inlineRes: { output: preOut, error: null, action: null } };
        }
        return { taken: false, nextLineIdx: endJumpLine, evaluateBranchOnNext: false, inlineRes: { output: preOut, error: null, action: null } };
    }
    return { taken: false, nextLineIdx: endJumpLine, evaluateBranchOnNext: false, inlineRes: { output: '', error: null, action: null } };
}

function executeCompiledLineSync(lineIdx, prog, evaluateBranchFlag) {
    const cLine = prog.compiledLines[lineIdx];
    const lineNum = cLine.lineNum;
    const totalLines = prog.compiledLines.length;
    let lineOutput = '';
    let errors = [];

    try {
        switch (cLine.kind) {
            case 'fun_single':
            case 'fun_multi':
                state.totalSteps++;
                return { output: '', errors: errors, nextLineIdx: cLine.jumpLine, nextEvalBranch: false, halted: false, stopped: false };

            case 'after_multi': {
                state.totalSteps++;
                const spec = parseAfterSpecAndEvaluate(cLine.condExpr);
                state.afterTasks.push({
                    remainingTicks: spec.ticks,
                    name: spec.name,
                    namespace: state.callStack.length > 0 ? state.callStack[state.callStack.length - 1].namespace : (state.currentNamespace || ''),
                    isSingleLine: false,
                    inlineCode: '',
                    bodyLines: cLine.bodyLines,
                    startLineOffset: cLine.bodyOffset,
                    cancelled: false
                });
                return { output: flushFunctionOutput(''), errors: errors, nextLineIdx: cLine.jumpLine, nextEvalBranch: false, halted: false, stopped: false };
            }

            case 'if_multi': {
                state.totalSteps++;
                const dec = evaluateCompiledIfBranchSync(cLine.compBranches, 0, cLine.endJumpLine);
                lineOutput += dec.inlineRes.output;
                if (dec.inlineRes.error) errors.push(dec.inlineRes.error);
                if (dec.inlineRes.action) return handleActionTransition(dec.inlineRes.action, lineIdx, lineNum, lineOutput, errors, prog.labelScan.labels, prog.cfStructure, totalLines);
                return { output: lineOutput, errors: errors, nextLineIdx: dec.nextLineIdx, nextEvalBranch: dec.evaluateBranchOnNext, halted: false, stopped: false };
            }

            case 'elseif':
            case 'else': {
                state.totalSteps++;
                if (!cLine.block || !cLine.compBranches || !evaluateBranchFlag) {
                    return { output: '', errors: errors, nextLineIdx: cLine.endJumpLine, nextEvalBranch: false, halted: false, stopped: false };
                }
                const dec = evaluateCompiledIfBranchSync(cLine.compBranches, cLine.branchIndex, cLine.endJumpLine);
                lineOutput += dec.inlineRes.output;
                if (dec.inlineRes.error) errors.push(dec.inlineRes.error);
                if (dec.inlineRes.action) return handleActionTransition(dec.inlineRes.action, lineIdx, lineNum, lineOutput, errors, prog.labelScan.labels, prog.cfStructure, totalLines);
                return { output: lineOutput, errors: errors, nextLineIdx: dec.nextLineIdx, nextEvalBranch: dec.evaluateBranchOnNext, halted: false, stopped: false };
            }

            case 'else_cond_multi': {
                state.totalSteps++;
                const condVal = evaluateCompiledAst(cLine.condAst);
                if (state.funcOutputBuffer !== '') lineOutput += flushFunctionOutput('');
                if (isCasicTruthy(condVal)) {
                    return { output: lineOutput, errors: errors, nextLineIdx: cLine.endJumpLine, nextEvalBranch: false, halted: false, stopped: false };
                }
                return { output: lineOutput, errors: errors, nextLineIdx: cLine.bodyStartLine, nextEvalBranch: false, halted: false, stopped: false };
            }

            case 'for_multi': {
                state.totalSteps++;
                const fSpec = cLine.forSpec;
                if (fSpec.error) throw new Error(fSpec.error);
                const countVal = evaluateCompiledAst(fSpec.countAst);
                const count = typeof countVal === 'number' ? Math.round(countVal) : Math.round(toCasicNum(countVal));
                if (state.funcOutputBuffer !== '') lineOutput += flushFunctionOutput('');
                if (count <= 0) {
                    delete state.forStates[lineIdx];
                    return { output: lineOutput, errors: errors, nextLineIdx: cLine.endJumpLine, nextEvalBranch: false, halted: false, stopped: false };
                }
                state.forStates[lineIdx] = { current: 1, max: count, varKey: fSpec.varKey };
                if (fSpec.varKey !== null) setVarByKey(fSpec.varKey, 1);
                return { output: lineOutput, errors: errors, nextLineIdx: cLine.bodyStartLine, nextEvalBranch: false, halted: false, stopped: false };
            }

            case 'while_multi': {
                state.totalSteps++;
                const condVal = evaluateCompiledAst(cLine.condAst);
                if (state.funcOutputBuffer !== '') lineOutput += flushFunctionOutput('');
                if (!isCasicTruthy(condVal)) {
                    return { output: lineOutput, errors: errors, nextLineIdx: cLine.endJumpLine, nextEvalBranch: false, halted: false, stopped: false };
                }
                return { output: lineOutput, errors: errors, nextLineIdx: cLine.bodyStartLine, nextEvalBranch: false, halted: false, stopped: false };
            }

            case 'end': {
                state.totalSteps++;
                const bType = cLine.blockType;
                if (bType === 'for') {
                    const fState = state.forStates[cLine.startLine];
                    if (fState && fState.current < fState.max) {
                        fState.current += 1;
                        if (fState.varKey !== null) setVarByKey(fState.varKey, fState.current);
                        return { output: '', errors: errors, nextLineIdx: cLine.startLine + 1, nextEvalBranch: false, halted: false, stopped: false };
                    }
                    delete state.forStates[cLine.startLine];
                    return { output: '', errors: errors, nextLineIdx: cLine.nextLine, nextEvalBranch: false, halted: false, stopped: false };
                }
                if (bType === 'while') {
                    return { output: '', errors: errors, nextLineIdx: cLine.startLine, nextEvalBranch: false, halted: false, stopped: false };
                }
                return { output: '', errors: errors, nextLineIdx: cLine.nextLine, nextEvalBranch: false, halted: false, stopped: false };
            }

            default: {
                const ops = cLine.stmtOps;
                for (let sIdx = 0; sIdx < ops.length; sIdx++) {
                    const res = executeCompiledOpSync(ops[sIdx]);
                    if (res.output !== '') lineOutput += res.output;
                    if (res.error) errors.push(res.error);
                    if (res.action) return handleActionTransition(res.action, lineIdx, lineNum, lineOutput, errors, prog.labelScan.labels, prog.cfStructure, totalLines);
                }
                return { output: lineOutput, errors: errors, nextLineIdx: cLine.nextLine, nextEvalBranch: false, halted: false, stopped: false };
            }
        }
    } catch (e) {
        errors.push('[Line ' + lineNum + '] 実行エラー: ' + e.message);
        return { output: flushFunctionOutput(lineOutput), errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
    }
}

// ==========================================
// 4. 汎用ステートメント実行（同期・互換フォールバック）
// ==========================================

function executeStatementSync(stmtRaw, lineNum) {
    const trimmed = cleanText(stmtRaw);
    if (trimmed === '') return { output: '', error: null, action: null };

    try {
        const dynVarRes = tryExecuteDynamicVarAssignment(trimmed);
        if (dynVarRes && dynVarRes.executed) return { output: flushFunctionOutput(''), error: null, action: null };

        const dictAssignRes = tryExecuteDictBraceAssignment(trimmed, lineNum);
        if (dictAssignRes && dictAssignRes.executed) return { output: flushFunctionOutput(''), error: null, action: null };

        const bracketAssignRes = tryExecuteBracketAssignment(trimmed);
        if (bracketAssignRes && bracketAssignRes.executed) return { output: flushFunctionOutput(''), error: null, action: null };

        const varAssignRes = tryExecuteVariableAssignment(trimmed);
        if (varAssignRes && varAssignRes.executed) return { output: flushFunctionOutput(''), error: null, action: null };

        const identEnd = readFunctionPathLength(trimmed);
        const firstWordKey = identEnd > 0 ? toCasicKey(trimmed.slice(0, identEnd)) : '';
        const restAfterIdent = identEnd > 0 ? cleanText(trimmed.slice(identEnd)) : '';

        if (firstWordKey !== '' && restAfterIdent.startsWith('(') && !COMMAND_KEYWORDS.has(firstWordKey) && resolveUserFunction(firstWordKey)) {
            evaluateExpression(trimmed);
            return { output: flushFunctionOutput(''), error: null, action: null };
        }

        const cmdLen = readCommandWordLength(trimmed);
        if (cmdLen === 0) return { output: flushFunctionOutput(''), error: '[Line ' + lineNum + '] 解釈できない命令です: ' + trimmed, action: null };

        const rawCmdLower = trimmed.slice(0, cmdLen).toLowerCase();
        const cmdLower = normalizeCommandName(rawCmdLower);
        const rest = trimmed.slice(cmdLen);
        const restTrimmed = cleanText(rest);

        if (['g_size', 'g_smooth', 'g_clear', 'g_line', 'g_poly', 'g_rect', 'g_circle', 'g_image', 'g_text', 'a_play', 'a_stop'].indexOf(cmdLower) !== -1) {
            if (typeof executeGraphicsOrAudioCommand === 'function') {
                executeGraphicsOrAudioCommand(cmdLower, rest, lineNum);
            }
            return { output: flushFunctionOutput(''), error: null, action: null };
        }

        if (cmdLower === 'game' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '(')) {
            executeGameCommand(rest);
            return { output: flushFunctionOutput(''), error: null, action: null };
        }
        if (cmdLower === 'save' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '"' || rest[0] === "'" || rest[0] === '/' || rest[0] === '(')) {
            executeSaveCommand(rest);
            return { output: flushFunctionOutput(''), error: null, action: null };
        }
        if (cmdLower === 'watch' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '(')) {
            executeWatchCommand(rest);
            return { output: flushFunctionOutput(''), error: null, action: null };
        }
        if (cmdLower === 'cancel' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '"' || rest[0] === "'" || rest[0] === '/' || rest[0] === '(')) {
            executeCancelCommand(rest);
            return { output: flushFunctionOutput(''), error: null, action: null };
        }
        if (cmdLower === 'tick' && (rest === '' || isSpaceChar(rest[0]))) {
            if (restTrimmed !== '') return { output: '', error: 'tick命令に引数は指定できません', action: null };
            state.lastTickTime = performance.now();
            resetKeyTickState();
            updateWatchedVarsOnTick();
            const dueTasks = collectDueAfterTasksOnTick();
            const afterOut = executeDueAfterTasksSync(dueTasks);
            return { output: flushFunctionOutput(afterOut), error: null, action: null };
        }
        if (cmdLower === 'frame' && (rest === '' || isSpaceChar(rest[0]))) {
            if (restTrimmed !== '') return { output: '', error: 'frame命令に引数は指定できません', action: null };
            ensureGameModeForAsync('frame', lineNum);
            state.lastFrameTime = performance.now();
            if (typeof casicCanvas !== 'undefined') casicCanvas.flush();
            return { output: flushFunctionOutput(''), error: null, action: null };
        }
        if (cmdLower === 'fetch') {
            executeFetchCommand(rest, lineNum);
            return { output: flushFunctionOutput(''), error: null, action: null };
        }

        if (cmdLower === 'stop' && restTrimmed === '') {
            ensureGameModeForAsync('stop', lineNum);
            return { output: flushFunctionOutput(''), error: null, action: { type: 'stop' } };
        }
        if (cmdLower === 'js') { executeJsCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }

        if (cmdLower === 'wait' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '(')) {
            ensureGameModeForAsync('wait', lineNum);
            return { output: flushFunctionOutput(''), error: null, action: null };
        }
        if (cmdLower === 'return' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '(' || rest[0] === '"' || rest[0] === "'" || rest[0] === '/' || rest[0] === '[' || rest[0] === '{')) {
            const retVal = restTrimmed === '' ? "" : evaluateExpression(restTrimmed);
            return { output: flushFunctionOutput(''), error: null, action: { type: 'return', value: retVal } };
        }

        if (cmdLower === 'fun' && (rest === '' || isSpaceChar(rest[0]))) {
            const parsedFun = parseFunHeader(restTrimmed);
            if (parsedFun.error) return { output: '', error: '[Line ' + lineNum + '] ' + parsedFun.error, action: null };
            if (parsedFun.inlineCode !== '') {
                const ns = state.currentNamespace || '';
                const fullKey = ns ? (ns + '.' + parsedFun.funcNameLower) : parsedFun.funcNameLower;
                state.functions[fullKey] = {
                    name: parsedFun.funcName,
                    nameLower: parsedFun.funcNameLower,
                    fullKey: fullKey,
                    namespace: ns,
                    params: parsedFun.params,
                    isSingleLine: true,
                    inlineCode: parsedFun.inlineCode,
                    bodyLines: [],
                    startLineOffset: lineNum
                };
            }
            return { output: '', error: null, action: null };
        }

        if (cmdLower === 'after') {
            const paren = extractParenHead(restTrimmed);
            if (!paren) return { output: '', error: '[Line ' + lineNum + '] after命令の括弧が正しくありません', action: null };
            if (paren.after === '') return { output: '', error: null, action: null };
            const spec = parseAfterSpecAndEvaluate(paren.inside);
            state.afterTasks.push({
                remainingTicks: spec.ticks,
                name: spec.name,
                namespace: state.callStack.length > 0 ? state.callStack[state.callStack.length - 1].namespace : (state.currentNamespace || ''),
                isSingleLine: true,
                inlineCode: paren.after,
                bodyLines: [],
                startLineOffset: lineNum,
                cancelled: false
            });
            return { output: flushFunctionOutput(''), error: null, action: null };
        }

        if (cmdLower === 'in') { executeInCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'charin') { executeCharinCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'allin') { executeAllinCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'resetin') { executeResetinCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'filein') { executeFileinCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }

        if (cmdLower === 'out' || cmdLower === 'put') {
            const outStr = executeOutputCommand(cmdLower, rest);
            return { output: flushFunctionOutput(outStr), error: null, action: null };
        }

        if (cmdLower === 'sort' || cmdLower === 'dsort' || cmdLower === 'rev') { executeSortOrRevCommand(cmdLower, rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'push') { executePushInsAddCommand(rawCmdLower, rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'replace') { executeReplaceCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'del') { executeDelCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'clear' || cmdLower === 'uniq') { executeClearOrUniqCommand(cmdLower, rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'rename') { executeRenameCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'seed') { executeSeedCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }

        if (cmdLower === 'exit') {
            if (restTrimmed !== '') return { output: '', error: '[Line ' + lineNum + '] ' + rawCmdLower + '命令に引数は指定できません', action: null };
            return { output: '', error: null, action: { type: 'fin' } };
        }

        return { output: flushFunctionOutput(''), error: '[Line ' + lineNum + '] 未実装または不明な命令です: ' + trimmed, action: null };
    } catch (e) {
        return { output: flushFunctionOutput(''), error: '[Line ' + lineNum + '] 実行エラー: ' + e.message, action: null };
    }
}

// ==========================================
// 5. ユーザー定義関数（プリコンパイルキャッシュ＆名前空間フレーム付き）
// ==========================================

function ensureUserFunctionCompiled(funcDef) {
    if (funcDef._compiled) return funcDef._compiled;
    const normParams = (funcDef.params || []).map(toCasicKey);
    const paramSet = new Set(normParams);

    if (funcDef.isSingleLine) {
        funcDef._compiled = {
            normParams: normParams,
            paramSet: paramSet,
            inlineOps: compileInlineStatements(funcDef.inlineCode, funcDef.startLineOffset),
            prog: null
        };
    } else {
        const prog = compileProgramStructure(funcDef.bodyLines, funcDef.startLineOffset, false, funcDef.namespace || '', funcDef.sourceFilePath || '');
        funcDef._compiled = {
            normParams: normParams,
            paramSet: paramSet,
            inlineOps: null,
            prog: prog
        };
    }
    return funcDef._compiled;
}

function invokeUserDefinedFunction(funcDef, argResults) {
    if (state.callStack.length >= 200) {
        throw new Error('関数呼び出しのネストが深すぎます（無限再帰の可能性があります）: ' + funcDef.name + '()');
    }
    const comp = ensureUserFunctionCompiled(funcDef);
    const frame = {
        funcName: funcDef.name,
        namespace: funcDef.namespace || '',
        locals: {},
        localArrays: {},
        localDicts: {},
        paramSet: comp.paramSet,
        forStates: {}
    };

    for (let i = 0; i < comp.normParams.length; i++) {
        const pKey = comp.normParams[i];
        const argVal = (i < argResults.length) ? argResults[i].value : "";
        frame.locals[pKey] = toVarStorage(argVal);
    }

    const savedForStates = state.forStates;
    state.callStack.push(frame);
    state.forStates = frame.forStates;

    try {
        if (funcDef.isSingleLine) {
            const res = executeCompiledOpsSync(comp.inlineOps);
            if (res.output) state.funcOutputBuffer += res.output;
            if (res.error) throw new Error(res.error);
            if (res.action && res.action.type === 'return') return res.action.value;
            return "";
        }

        const prog = comp.prog;
        if (prog.labelScan.errors.length > 0) throw new Error(prog.labelScan.errors[0]);
        if (prog.cfStructure.errors.length > 0) pushDeferredErrors(prog.cfStructure.errors);

        let lineIdx = 0;
        let evalBranchFlag = false;
        const MAX_FUNC_STEPS = 100000;
        let steps = 0;
        const totalLines = prog.compiledLines.length;

        while (lineIdx >= 0 && lineIdx < totalLines) {
            steps++;
            if (!state.isGameMode && steps > MAX_FUNC_STEPS) {
                throw new Error('関数 "' + funcDef.name + '" 内の実行ステップ数が上限を超えました');
            }

            const stepRes = executeCompiledLineSync(lineIdx, prog, evalBranchFlag);
            if (stepRes.output) state.funcOutputBuffer += stepRes.output;
            if (stepRes.errors && stepRes.errors.length > 0) {
                throw new Error(stepRes.errors[0]);
            }
            if (Object.prototype.hasOwnProperty.call(stepRes, 'returnValue')) {
                return stepRes.returnValue;
            }
            if (stepRes.halted || stepRes.stopped) {
                break;
            }

            lineIdx = stepRes.nextLineIdx;
            evalBranchFlag = stepRes.nextEvalBranch;
        }

        return "";
    } finally {
        state.callStack.pop();
        state.forStates = savedForStates;
    }
}

// ==========================================
// 6. [非同期 & 時間スライス同期ファストパス] 実行エンジン
// ==========================================

let asyncTempVarCounter = 1;
let currentSliceStartTime = 0;

async function invokeUserDefinedFunctionAsync(funcDef, argResults) {
    if (state.callStack.length >= 200) {
        throw new Error('関数呼び出しのネストが深すぎます（無限再帰の可能性があります）: ' + funcDef.name + '()');
    }
    const comp = ensureUserFunctionCompiled(funcDef);
    const frame = {
        funcName: funcDef.name,
        namespace: funcDef.namespace || '',
        locals: {},
        localArrays: {},
        localDicts: {},
        paramSet: comp.paramSet,
        forStates: {}
    };

    for (let i = 0; i < comp.normParams.length; i++) {
        const pKey = comp.normParams[i];
        const argVal = (i < argResults.length) ? argResults[i].value : "";
        frame.locals[pKey] = toVarStorage(argVal);
    }

    const savedForStates = state.forStates;
    state.callStack.push(frame);
    state.forStates = frame.forStates;

    try {
        if (funcDef.isSingleLine) {
            const res = await executeCompiledOpsAsync(comp.inlineOps);
            if (res.output) state.funcOutputBuffer += res.output;
            if (res.error) throw new Error(res.error);
            if (res.action && res.action.type === 'return') return res.action.value;
            return "";
        }

        const prog = comp.prog;
        if (prog.labelScan.errors.length > 0) throw new Error(prog.labelScan.errors[0]);
        if (prog.cfStructure.errors.length > 0) pushDeferredErrors(prog.cfStructure.errors);

        let lineIdx = 0;
        let evalBranchFlag = false;
        const MAX_FUNC_STEPS = 100000;
        let steps = 0;
        const totalLines = prog.compiledLines.length;

        while (lineIdx >= 0 && lineIdx < totalLines) {
            checkAbort();
            steps++;
            if ((steps & 4095) === 0 && performance.now() - currentSliceStartTime > 25) {
                await sleepAsync(0);
                currentSliceStartTime = performance.now();
            }
            if (!state.isGameMode && steps > MAX_FUNC_STEPS) {
                throw new Error('関数 "' + funcDef.name + '" 内の実行ステップ数が上限を超えました');
            }

            const stepRes = await executeCompiledLineAsync(lineIdx, prog, evalBranchFlag);
            if (stepRes.output) state.funcOutputBuffer += stepRes.output;
            if (stepRes.errors && stepRes.errors.length > 0) {
                throw new Error(stepRes.errors[0]);
            }
            if (Object.prototype.hasOwnProperty.call(stepRes, 'returnValue')) {
                return stepRes.returnValue;
            }
            if (stepRes.halted || stepRes.stopped) {
                break;
            }

            lineIdx = stepRes.nextLineIdx;
            evalBranchFlag = stepRes.nextEvalBranch;
        }

        return "";
    } finally {
        state.callStack.pop();
        state.forStates = savedForStates;
    }
}

function findFirstUserFuncCallSpan(str) {
    let quoteChar = null;
    const len = str.length;
    let i = 0;

    while (i < len) {
        const ch = str[i];
        if (ch === '"' || ch === "'") {
            if (quoteChar === null) quoteChar = ch;
            else if (quoteChar === ch) quoteChar = null;
            i++;
            continue;
        }
        if (quoteChar === null) {
            if (ch === '/' && isSlashStringStartInLine(str, i)) {
                if (str[i + 1] !== '=' && str[i + 1] !== '.') {
                    i = findSlashStringEnd(str, i);
                    continue;
                }
            }
            if (isVarStartChar(ch)) {
                const pathLen = readFunctionPathLength(str.slice(i));
                const end = i + pathLen;
                const word = str.slice(i, end);
                const key = toCasicKey(word);

                let look = end;
                while (look < len && isSpaceChar(str[look])) look++;

                if (str[look] === '(' && !COMMAND_KEYWORDS.has(key) && !BUILTIN_FUNCTION_NAMES.has(key)) {
                    const resolvedFn = resolveUserFunction(key);
                    if (resolvedFn) {
                        const paren = extractParenHead(str.slice(look));
                        if (paren) {
                            const closeIdx = str.length - paren.after.length;
                            return {
                                start: i,
                                end: closeIdx,
                                funcDef: resolvedFn,
                                insideArgs: paren.inside
                            };
                        }
                    }
                }
                i = end;
                continue;
            }
        }
        i++;
    }
    return null;
}

async function preResolveUserFunctionsInTextAsync(rawText) {
    if (!state.isGameMode || !rawText || rawText.indexOf('(') === -1 || Object.keys(state.functions).length === 0) {
        return { text: rawText, tempKeys: [] };
    }
    let current = rawText;
    const tempKeys = [];
    let guard = 0;

    while (guard < 100) {
        const match = findFirstUserFuncCallSpan(current);
        if (!match) break;
        guard++;

        const rawArgs = match.insideArgs !== '' ? splitTopLevelComma(match.insideArgs) : [];
        const argResults = [];
        for (let aIdx = 0; aIdx < rawArgs.length; aIdx++) {
            const subResolved = await preResolveUserFunctionsInTextAsync(rawArgs[aIdx]);
            for (let k = 0; k < subResolved.tempKeys.length; k++) {
                tempKeys.push(subResolved.tempKeys[k]);
            }
            const val = evaluateExpression(subResolved.text);
            argResults.push({ value: val });
        }

        const retVal = await invokeUserDefinedFunctionAsync(match.funcDef, argResults);
        const tempVarName = '__async_fn_' + (asyncTempVarCounter++);
        state.asyncTempVars[tempVarName] = toVarStorage(retVal);
        state.hasAsyncTempVars = true;
        tempKeys.push(tempVarName);

        current = current.slice(0, match.start) + tempVarName + current.slice(match.end);
    }

    return { text: current, tempKeys: tempKeys };
}

function cleanupAsyncTempKeys(tempKeys) {
    if (!tempKeys || tempKeys.length === 0) return;
    for (let i = 0; i < tempKeys.length; i++) {
        delete state.asyncTempVars[tempKeys[i]];
    }
    state.hasAsyncTempVars = Object.keys(state.asyncTempVars).length > 0;
}

async function executeCompiledOpAsync(opObj) {
    if (!opObj) return { output: '', error: null, action: null };
    const lineNum = opObj.lineNum;

    state.totalSteps++;
    if (!state.isGameMode && state.totalSteps > 200000) {
        return {
            output: '',
            error: '[Line ' + lineNum + '] 実行ステップ数が上限を超えたため強制終了しました（無限ループの可能性があります）',
            action: { type: 'fin' }
        };
    }

    try {
        const mayNeedAsyncFuncResolve = state.isGameMode && opObj.hasParen && Object.keys(state.functions).length > 0;

        if (!mayNeedAsyncFuncResolve) {
            if (opObj.opType === 'VAR_DYN_ASSIGN') {
                executeFastDynamicVarAssignOp(opObj);
                return { output: state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '', error: null, action: null };
            }
            if (opObj.opType === 'VAR_ASSIGN') {
                executeFastVarAssignOp(opObj);
                return { output: state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '', error: null, action: null };
            }
            if (opObj.opType === 'BRACKET_ASSIGN_1') {
                executeFastBracket1AssignOp(opObj);
                return { output: state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '', error: null, action: null };
            }
            if (opObj.opType === 'BRACKET_ASSIGN_GEN') {
                tryExecuteBracketAssignment(opObj.rawText);
                return { output: state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '', error: null, action: null };
            }
            if (opObj.opType === 'DICT_BRACE_ASSIGN') {
                tryExecuteDictBraceAssignment(opObj.rawText, lineNum);
                return { output: state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '', error: null, action: null };
            }
            if (opObj.opType === 'BREAK_CONT' || opObj.opType === 'RETURN' || opObj.opType === 'EXIT' || opObj.opType === 'ERROR') {
                return executeCompiledOpSync(opObj);
            }
        }

        if (opObj.opType === 'INLINE_FOR') {
            let count = 0;
            if (state.isGameMode && opObj.countHasParen && Object.keys(state.functions).length > 0) {
                const cRes = await preResolveUserFunctionsInTextAsync(opObj.countExpr);
                try {
                    count = Math.round(toCasicNum(evaluateExpression(cRes.text)));
                } finally {
                    cleanupAsyncTempKeys(cRes.tempKeys);
                }
            } else {
                const countVal = evaluateCompiledAst(opObj.countAst);
                count = typeof countVal === 'number' ? Math.round(countVal) : Math.round(toCasicNum(countVal));
            }

            let totalOut = state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '';
            const varKey = opObj.varKey;
            const bodyOps = opObj.bodyOps;

            for (let iter = 1; iter <= count; iter++) {
                if (varKey !== null) setVarByKey(varKey, iter);
                if ((iter & 4095) === 0) {
                    checkAbort();
                    if (performance.now() - currentSliceStartTime > 25) {
                        await sleepAsync(0);
                        currentSliceStartTime = performance.now();
                    }
                }
                const subRes = await executeCompiledOpsAsync(bodyOps);
                if (subRes.output !== '') totalOut += subRes.output;
                if (subRes.error) return { output: totalOut, error: subRes.error, action: subRes.action };
                if (subRes.action) {
                    if (subRes.action.type === 'break') {
                        if (subRes.action.count > 1) return { output: totalOut, error: null, action: { type: 'break', count: subRes.action.count - 1 } };
                        break;
                    }
                    if (subRes.action.type === 'continue') {
                        if (subRes.action.count > 1) return { output: totalOut, error: null, action: { type: 'continue', count: subRes.action.count - 1 } };
                        continue;
                    }
                    return { output: totalOut, error: null, action: subRes.action };
                }
            }
            return { output: totalOut, error: null, action: null };
        }

        if (opObj.opType === 'INLINE_IF') {
            let condVal = 0;
            if (state.isGameMode && opObj.condHasParen && Object.keys(state.functions).length > 0) {
                const cRes = await preResolveUserFunctionsInTextAsync(opObj.condExpr);
                try {
                    condVal = evaluateExpression(cRes.text);
                } finally {
                    cleanupAsyncTempKeys(cRes.tempKeys);
                }
            } else {
                condVal = evaluateCompiledAst(opObj.condAst);
            }
            const preOut = state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '';
            const truth = isCasicTruthy(condVal);
            if (opObj.invert ? !truth : truth) {
                const subRes = await executeCompiledOpsAsync(opObj.bodyOps);
                return { output: preOut + subRes.output, error: subRes.error, action: subRes.action };
            }
            return { output: preOut, error: null, action: null };
        }

        if (opObj.opType === 'INLINE_WHILE') {
            let totalOut = '';
            let loopCounter = 0;
            const bodyOps = opObj.bodyOps;
            while (true) {
                loopCounter++;
                if (!state.isGameMode && loopCounter > 100000) {
                    return { output: totalOut, error: '[Line ' + lineNum + '] 無限ループの可能性があります', action: null };
                }
                if ((loopCounter & 4095) === 0) {
                    checkAbort();
                    if (performance.now() - currentSliceStartTime > 25) {
                        await sleepAsync(0);
                        currentSliceStartTime = performance.now();
                    }
                }
                let condVal = 0;
                if (state.isGameMode && opObj.condHasParen && Object.keys(state.functions).length > 0) {
                    const cRes = await preResolveUserFunctionsInTextAsync(opObj.condExpr);
                    try {
                        condVal = evaluateExpression(cRes.text);
                    } finally {
                        cleanupAsyncTempKeys(cRes.tempKeys);
                    }
                } else {
                    condVal = evaluateCompiledAst(opObj.condAst);
                }
                if (state.funcOutputBuffer !== '') totalOut += flushFunctionOutput('');
                if (!isCasicTruthy(condVal)) break;

                const subRes = await executeCompiledOpsAsync(bodyOps);
                if (subRes.output !== '') totalOut += subRes.output;
                if (subRes.error) return { output: totalOut, error: subRes.error, action: subRes.action };
                if (subRes.action) {
                    if (subRes.action.type === 'break') {
                        if (subRes.action.count > 1) return { output: totalOut, error: null, action: { type: 'break', count: subRes.action.count - 1 } };
                        break;
                    }
                    if (subRes.action.type === 'continue') {
                        if (subRes.action.count > 1) return { output: totalOut, error: null, action: { type: 'continue', count: subRes.action.count - 1 } };
                        continue;
                    }
                    return { output: totalOut, error: null, action: subRes.action };
                }
            }
            return { output: totalOut, error: null, action: null };
        }

        return await executeStatementAsync(opObj.rawText, lineNum);
    } catch (e) {
        return { output: flushFunctionOutput(''), error: '[Line ' + lineNum + '] 実行エラー: ' + e.message, action: null };
    }
}

async function executeCompiledOpsAsync(ops) {
    let out = '';
    for (let i = 0; i < ops.length; i++) {
        const res = await executeCompiledOpAsync(ops[i]);
        if (res.output !== '') out += res.output;
        if (res.error || res.action) return { output: out, error: res.error, action: res.action };
    }
    return { output: out, error: null, action: null };
}

async function executeStatementAsync(stmtRaw, lineNum) {
    const rawTrimmed = cleanText(stmtRaw);
    if (rawTrimmed === '') return { output: '', error: null, action: null };

    let resolvedInfo = { text: rawTrimmed, tempKeys: [] };

    try {
        const preCmdLen = readCommandWordLength(rawTrimmed);
        const preCmdLower = preCmdLen > 0 ? normalizeCommandName(rawTrimmed.slice(0, preCmdLen).toLowerCase()) : '';
        if (state.isGameMode && rawTrimmed.indexOf('(') !== -1 && Object.keys(state.functions).length > 0) {
            if (preCmdLower !== 'fun' && preCmdLower !== 'after' && preCmdLower !== 'if' && preCmdLower !== 'elseif' && preCmdLower !== 'else' && preCmdLower !== 'for' && preCmdLower !== 'while') {
                resolvedInfo = await preResolveUserFunctionsInTextAsync(rawTrimmed);
            }
        }
        const trimmed = cleanText(resolvedInfo.text);

        if (/^__async_fn_\d+$/.test(trimmed)) {
            return { output: flushFunctionOutput(''), error: null, action: null };
        }

        const dynVarRes = tryExecuteDynamicVarAssignment(trimmed);
        if (dynVarRes && dynVarRes.executed) {
            return { output: flushFunctionOutput(''), error: null, action: null };
        }

        const dictAssignRes = tryExecuteDictBraceAssignment(trimmed, lineNum);
        if (dictAssignRes && dictAssignRes.executed) {
            return { output: flushFunctionOutput(''), error: null, action: null };
        }

        const bracketAssignRes = tryExecuteBracketAssignment(trimmed);
        if (bracketAssignRes && bracketAssignRes.executed) {
            return { output: flushFunctionOutput(''), error: null, action: null };
        }

        const varAssignRes = tryExecuteVariableAssignment(trimmed);
        if (varAssignRes && varAssignRes.executed) {
            return { output: flushFunctionOutput(''), error: null, action: null };
        }

        const identEnd = readFunctionPathLength(trimmed);
        const firstWordKey = identEnd > 0 ? toCasicKey(trimmed.slice(0, identEnd)) : '';
        const restAfterIdent = identEnd > 0 ? cleanText(trimmed.slice(identEnd)) : '';

        if (firstWordKey !== '' && restAfterIdent.startsWith('(') && !COMMAND_KEYWORDS.has(firstWordKey)) {
            const resolvedFn = resolveUserFunction(firstWordKey);
            if (resolvedFn) {
                const paren = extractParenHead(restAfterIdent);
                if (paren && paren.after === '') {
                    const rawArgs = paren.inside !== '' ? splitTopLevelComma(paren.inside) : [];
                    const argResults = rawArgs.map(function(a) { return { value: evaluateExpression(a) }; });
                    await invokeUserDefinedFunctionAsync(resolvedFn, argResults);
                } else {
                    evaluateExpression(trimmed);
                }
                return { output: flushFunctionOutput(''), error: null, action: null };
            }
        }

        const cmdLen = readCommandWordLength(trimmed);
        if (cmdLen === 0) {
            return {
                output: flushFunctionOutput(''),
                error: '[Line ' + lineNum + '] 解釈できない命令です: ' + trimmed,
                action: null
            };
        }

        const rawCmdLower = trimmed.slice(0, cmdLen).toLowerCase();
        const cmdLower = normalizeCommandName(rawCmdLower);
        const rest = trimmed.slice(cmdLen);
        const restTrimmed = cleanText(rest);

        checkAbort();

        if (['g_size', 'g_smooth', 'g_clear', 'g_line', 'g_poly', 'g_rect', 'g_circle', 'g_image', 'g_text', 'a_play', 'a_stop'].indexOf(cmdLower) !== -1) {
            if (typeof executeGraphicsOrAudioCommand === 'function') {
                executeGraphicsOrAudioCommand(cmdLower, rest, lineNum);
            }
            return { output: flushFunctionOutput(''), error: null, action: null };
        }

        if (cmdLower === 'game' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '(')) {
            executeGameCommand(rest);
            return { output: flushFunctionOutput(''), error: null, action: null };
        }
        if (cmdLower === 'save' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '"' || rest[0] === "'" || rest[0] === '/' || rest[0] === '(')) {
            executeSaveCommand(rest);
            return { output: flushFunctionOutput(''), error: null, action: null };
        }
        if (cmdLower === 'watch' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '(')) {
            executeWatchCommand(rest);
            return { output: flushFunctionOutput(''), error: null, action: null };
        }
        if (cmdLower === 'cancel' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '"' || rest[0] === "'" || rest[0] === '/' || rest[0] === '(')) {
            executeCancelCommand(rest);
            return { output: flushFunctionOutput(''), error: null, action: null };
        }
        if (cmdLower === 'tick' && (rest === '' || isSpaceChar(rest[0]))) {
            if (restTrimmed !== '') return { output: '', error: 'tick命令に引数は指定できません', action: null };
            state.lastTickTime = performance.now();
            resetKeyTickState();
            updateWatchedVarsOnTick();
            const dueTasks = collectDueAfterTasksOnTick();
            if (dueTasks.length > 0) {
                const afterOut = await executeDueAfterTasksAsync(dueTasks);
                if (afterOut) state.outputBuffer += afterOut;
            }
            return { output: flushFunctionOutput(''), error: null, action: null };
        }
        if (cmdLower === 'frame' && (rest === '' || isSpaceChar(rest[0]))) {
            if (restTrimmed !== '') return { output: '', error: 'frame命令に引数は指定できません', action: null };
            ensureGameModeForAsync('frame', lineNum);
            state.lastFrameTime = performance.now();
            if (typeof casicCanvas !== 'undefined') casicCanvas.flush();
            if (!state.isStepMode) {
                await sleepAsync(0);
                currentSliceStartTime = performance.now();
            }
            return { output: flushFunctionOutput(''), error: null, action: null };
        }
        if (cmdLower === 'fetch') {
            executeFetchCommand(rest, lineNum);
            return { output: flushFunctionOutput(''), error: null, action: null };
        }

        if (cmdLower === 'cont' && (rest === '' || isSpaceChar(rest[0]))) {
            return await executeCmdlineContAsync(restTrimmed);
        }
        if (cmdLower === 'run' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === ':')) {
            return await executeCmdlineRunAsync(restTrimmed);
        }
        if (cmdLower === 'goto' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '(')) {
            const lines = getMainCodeLinesArray(true);
            let n = 1;
            if (restTrimmed !== '') {
                const val = evaluateExpression(restTrimmed);
                n = Math.trunc(toCasicNum(val));
            }
            if (n < 1) n = 1;
            state.pc = Math.min(Math.max(0, n - 1), Math.max(0, lines.length - 1));
            state.stepEvaluateBranch = false;
            state.isStopped = false;
            state.runEndLineIdx = lines.length - 1;
            return { output: '', error: null, action: null };
        }
        if (cmdLower === 'step' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '(')) {
            return await executeCmdlineStepAsync(restTrimmed);
        }
        if (cmdLower === 'reset' && (rest === '' || isSpaceChar(rest[0]))) {
            if (restTrimmed !== '') {
                return { output: '', error: 'reset命令に引数は指定できません', action: null };
            }
            if (typeof resetEngine === 'function') {
                resetEngine();
            }
            return { output: '', error: null, action: null };
        }

        if (cmdLower === 'stop' && restTrimmed === '') {
            ensureGameModeForAsync('stop', lineNum);
            return {
                output: flushFunctionOutput(''),
                error: null,
                action: { type: 'stop' }
            };
        }
        if (cmdLower === 'js' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '"' || rest[0] === "'" || rest[0] === '/' || rest[0] === '(')) {
            executeJsCommand(rest);
            return { output: flushFunctionOutput(''), error: null, action: null };
        }
        if (cmdLower === 'wait' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '(')) {
            ensureGameModeForAsync('wait', lineNum);
            let ms = 1000;
            if (restTrimmed !== '') {
                const val = evaluateExpression(restTrimmed);
                ms = Math.max(0, Math.trunc(toCasicNum(val)));
            }
            if (!state.isStepMode) {
                if (typeof casicCanvas !== 'undefined') casicCanvas.flush();
                if (typeof renderMainOutputBox === 'function') renderMainOutputBox();
                if (typeof renderMemoryUI === 'function') renderMemoryUI();
                if (typeof syncPopupOutput === 'function') syncPopupOutput();
                await sleepAsync(ms);
                currentSliceStartTime = performance.now();
            }
            return { output: flushFunctionOutput(''), error: null, action: null };
        }
        if (cmdLower === 'return' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '(' || rest[0] === '"' || rest[0] === "'" || rest[0] === '/' || rest[0] === '[' || rest[0] === '{')) {
            const retVal = restTrimmed === '' ? "" : evaluateExpression(restTrimmed);
            return {
                output: flushFunctionOutput(''),
                error: null,
                action: { type: 'return', value: retVal }
            };
        }

        if (cmdLower === 'fun' && (rest === '' || isSpaceChar(rest[0]))) {
            const parsedFun = parseFunHeader(restTrimmed);
            if (parsedFun.error) {
                return { output: '', error: '[Line ' + lineNum + '] ' + parsedFun.error, action: null };
            }
            if (parsedFun.inlineCode !== '') {
                const ns = state.currentNamespace || '';
                const fullKey = ns ? (ns + '.' + parsedFun.funcNameLower) : parsedFun.funcNameLower;
                state.functions[fullKey] = {
                    name: parsedFun.funcName,
                    nameLower: parsedFun.funcNameLower,
                    fullKey: fullKey,
                    namespace: ns,
                    params: parsedFun.params,
                    isSingleLine: true,
                    inlineCode: parsedFun.inlineCode,
                    bodyLines: [],
                    startLineOffset: lineNum
                };
            }
            return { output: '', error: null, action: null };
        }

        if (cmdLower === 'after') {
            const paren = extractParenHead(restTrimmed);
            if (!paren) return { output: '', error: '[Line ' + lineNum + '] after命令の括弧が正しくありません', action: null };
            if (paren.after === '') return { output: '', error: null, action: null };
            const spec = parseAfterSpecAndEvaluate(paren.inside);
            state.afterTasks.push({
                remainingTicks: spec.ticks,
                name: spec.name,
                namespace: state.callStack.length > 0 ? state.callStack[state.callStack.length - 1].namespace : (state.currentNamespace || ''),
                isSingleLine: true,
                inlineCode: paren.after,
                bodyLines: [],
                startLineOffset: lineNum,
                cancelled: false
            });
            return { output: flushFunctionOutput(''), error: null, action: null };
        }

        if (cmdLower === 'in') { executeInCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'charin') { executeCharinCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'allin') { executeAllinCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'resetin') { executeResetinCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'filein') { executeFileinCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }

        if (cmdLower === 'out' || cmdLower === 'put') {
            const outStr = executeOutputCommand(cmdLower, rest);
            return { output: flushFunctionOutput(outStr), error: null, action: null };
        }

        if (cmdLower === 'sort' || cmdLower === 'dsort' || cmdLower === 'rev') { executeSortOrRevCommand(cmdLower, rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'push') { executePushInsAddCommand(rawCmdLower, rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'replace') { executeReplaceCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'del') { executeDelCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'clear' || cmdLower === 'uniq') { executeClearOrUniqCommand(cmdLower, rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'rename') { executeRenameCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'seed') { executeSeedCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }

        if (cmdLower === 'exit') {
            if (restTrimmed !== '') {
                return {
                    output: '',
                    error: '[Line ' + lineNum + '] ' + rawCmdLower + '命令に引数は指定できません',
                    action: null
                };
            }
            return { output: '', error: null, action: { type: 'fin' } };
        }

        const singleOp = compileSingleStatement(trimmed, lineNum);
        if (singleOp && singleOp.opType !== 'GENERIC_CMD') {
            return await executeCompiledOpAsync(singleOp);
        }

        return {
            output: flushFunctionOutput(''),
            error: '[Line ' + lineNum + '] 未実装または不明な命令です: ' + trimmed,
            action: null
        };
    } catch (e) {
        return { output: flushFunctionOutput(''), error: '[Line ' + lineNum + '] 実行エラー: ' + e.message, action: null };
    } finally {
        cleanupAsyncTempKeys(resolvedInfo.tempKeys);
    }
}

async function evaluateCompiledIfBranchAsync(compBranches, startBranchIdx, endJumpLine) {
    for (let bIdx = startBranchIdx; bIdx < compBranches.length; bIdx++) {
        const br = compBranches[bIdx];
        let isTaken = true;
        if (br.kind !== 'else') {
            if (state.isGameMode && br.hasParen && Object.keys(state.functions).length > 0) {
                const condResolved = await preResolveUserFunctionsInTextAsync(br.condExpr);
                try {
                    isTaken = isCasicTruthy(evaluateExpression(condResolved.text));
                } finally {
                    cleanupAsyncTempKeys(condResolved.tempKeys);
                }
            } else {
                isTaken = isCasicTruthy(evaluateCompiledAst(br.condAst));
            }
        }
        const preOut = state.funcOutputBuffer !== '' ? flushFunctionOutput('') : '';
        if (isTaken) {
            let inlineRes = { output: preOut, error: null, action: null };
            if (br.inlineOps && br.inlineOps.length > 0) {
                const sub = await executeCompiledOpsAsync(br.inlineOps);
                inlineRes = { output: preOut + sub.output, error: sub.error, action: sub.action };
            }
            return {
                taken: true,
                nextLineIdx: br.bodyStartLine,
                evaluateBranchOnNext: false,
                inlineRes: inlineRes
            };
        }
        if (bIdx + 1 < compBranches.length) {
            return {
                taken: false,
                nextLineIdx: br.nextBranchLine,
                evaluateBranchOnNext: true,
                inlineRes: { output: preOut, error: null, action: null }
            };
        }
        return {
            taken: false,
            nextLineIdx: endJumpLine,
            evaluateBranchOnNext: false,
            inlineRes: { output: preOut, error: null, action: null }
        };
    }
    return {
        taken: false,
        nextLineIdx: endJumpLine,
        evaluateBranchOnNext: false,
        inlineRes: { output: '', error: null, action: null }
    };
}

async function executeCompiledLineAsync(lineIdx, prog, evaluateBranchFlag) {
    const cLine = prog.compiledLines[lineIdx];
    const lineNum = cLine.lineNum;
    const totalLines = prog.compiledLines.length;
    let lineOutput = '';
    let errors = [];

    try {
        switch (cLine.kind) {
            case 'fun_single':
            case 'fun_multi':
                state.totalSteps++;
                return { output: '', errors: errors, nextLineIdx: cLine.jumpLine, nextEvalBranch: false, halted: false, stopped: false };

            case 'after_multi': {
                state.totalSteps++;
                let spec = null;
                if (state.isGameMode && cLine.hasParen && Object.keys(state.functions).length > 0) {
                    const specResolved = await preResolveUserFunctionsInTextAsync(cLine.condExpr);
                    try {
                        spec = parseAfterSpecAndEvaluate(specResolved.text);
                    } finally {
                        cleanupAsyncTempKeys(specResolved.tempKeys);
                    }
                } else {
                    spec = parseAfterSpecAndEvaluate(cLine.condExpr);
                }
                state.afterTasks.push({
                    remainingTicks: spec.ticks,
                    name: spec.name,
                    namespace: state.callStack.length > 0 ? state.callStack[state.callStack.length - 1].namespace : (state.currentNamespace || ''),
                    isSingleLine: false,
                    inlineCode: '',
                    bodyLines: cLine.bodyLines,
                    startLineOffset: cLine.bodyOffset,
                    cancelled: false
                });
                return { output: flushFunctionOutput(''), errors: errors, nextLineIdx: cLine.jumpLine, nextEvalBranch: false, halted: false, stopped: false };
            }

            case 'if_multi': {
                state.totalSteps++;
                const dec = await evaluateCompiledIfBranchAsync(cLine.compBranches, 0, cLine.endJumpLine);
                lineOutput += dec.inlineRes.output;
                if (dec.inlineRes.error) errors.push(dec.inlineRes.error);
                if (dec.inlineRes.action) {
                    return handleActionTransition(dec.inlineRes.action, lineIdx, lineNum, lineOutput, errors, prog.labelScan.labels, prog.cfStructure, totalLines);
                }
                return { output: lineOutput, errors: errors, nextLineIdx: dec.nextLineIdx, nextEvalBranch: dec.evaluateBranchOnNext, halted: false, stopped: false };
            }

            case 'elseif':
            case 'else': {
                state.totalSteps++;
                if (!cLine.block || !cLine.compBranches || !evaluateBranchFlag) {
                    return { output: '', errors: errors, nextLineIdx: cLine.endJumpLine, nextEvalBranch: false, halted: false, stopped: false };
                }
                const dec = await evaluateCompiledIfBranchAsync(cLine.compBranches, cLine.branchIndex, cLine.endJumpLine);
                lineOutput += dec.inlineRes.output;
                if (dec.inlineRes.error) errors.push(dec.inlineRes.error);
                if (dec.inlineRes.action) {
                    return handleActionTransition(dec.inlineRes.action, lineIdx, lineNum, lineOutput, errors, prog.labelScan.labels, prog.cfStructure, totalLines);
                }
                return { output: lineOutput, errors: errors, nextLineIdx: dec.nextLineIdx, nextEvalBranch: dec.evaluateBranchOnNext, halted: false, stopped: false };
            }

            case 'else_cond_multi': {
                state.totalSteps++;
                let condVal = 0;
                if (state.isGameMode && cLine.hasParen && Object.keys(state.functions).length > 0) {
                    const condResolved = await preResolveUserFunctionsInTextAsync(cLine.condExpr);
                    try {
                        condVal = evaluateExpression(condResolved.text);
                    } finally {
                        cleanupAsyncTempKeys(condResolved.tempKeys);
                    }
                } else {
                    condVal = evaluateCompiledAst(cLine.condAst);
                }
                if (state.funcOutputBuffer !== '') lineOutput += flushFunctionOutput('');
                if (isCasicTruthy(condVal)) {
                    return { output: lineOutput, errors: errors, nextLineIdx: cLine.endJumpLine, nextEvalBranch: false, halted: false, stopped: false };
                }
                return { output: lineOutput, errors: errors, nextLineIdx: cLine.bodyStartLine, nextEvalBranch: false, halted: false, stopped: false };
            }

            case 'for_multi': {
                state.totalSteps++;
                const fSpec = cLine.forSpec;
                if (fSpec.error) throw new Error(fSpec.error);
                let count = 0;
                if (state.isGameMode && fSpec.hasParen && Object.keys(state.functions).length > 0) {
                    const countResolved = await preResolveUserFunctionsInTextAsync(fSpec.countExpr);
                    try {
                        count = Math.round(toCasicNum(evaluateExpression(countResolved.text)));
                    } finally {
                        cleanupAsyncTempKeys(countResolved.tempKeys);
                    }
                } else {
                    const countVal = evaluateCompiledAst(fSpec.countAst);
                    count = typeof countVal === 'number' ? Math.round(countVal) : Math.round(toCasicNum(countVal));
                }
                if (state.funcOutputBuffer !== '') lineOutput += flushFunctionOutput('');
                if (count <= 0) {
                    delete state.forStates[lineIdx];
                    return { output: lineOutput, errors: errors, nextLineIdx: cLine.endJumpLine, nextEvalBranch: false, halted: false, stopped: false };
                }
                state.forStates[lineIdx] = { current: 1, max: count, varKey: fSpec.varKey };
                if (fSpec.varKey !== null) setVarByKey(fSpec.varKey, 1);
                return { output: lineOutput, errors: errors, nextLineIdx: cLine.bodyStartLine, nextEvalBranch: false, halted: false, stopped: false };
            }

            case 'while_multi': {
                state.totalSteps++;
                let condVal = 0;
                if (state.isGameMode && cLine.hasParen && Object.keys(state.functions).length > 0) {
                    const condResolved = await preResolveUserFunctionsInTextAsync(cLine.condExpr);
                    try {
                        condVal = evaluateExpression(condResolved.text);
                    } finally {
                        cleanupAsyncTempKeys(condResolved.tempKeys);
                    }
                } else {
                    condVal = evaluateCompiledAst(cLine.condAst);
                }
                if (state.funcOutputBuffer !== '') lineOutput += flushFunctionOutput('');
                if (!isCasicTruthy(condVal)) {
                    return { output: lineOutput, errors: errors, nextLineIdx: cLine.endJumpLine, nextEvalBranch: false, halted: false, stopped: false };
                }
                return { output: lineOutput, errors: errors, nextLineIdx: cLine.bodyStartLine, nextEvalBranch: false, halted: false, stopped: false };
            }

            case 'end': {
                state.totalSteps++;
                const bType = cLine.blockType;
                if (bType === 'for') {
                    const fState = state.forStates[cLine.startLine];
                    if (fState && fState.current < fState.max) {
                        fState.current += 1;
                        if (fState.varKey !== null) setVarByKey(fState.varKey, fState.current);
                        return { output: '', errors: errors, nextLineIdx: cLine.startLine + 1, nextEvalBranch: false, halted: false, stopped: false };
                    }
                    delete state.forStates[cLine.startLine];
                    return { output: '', errors: errors, nextLineIdx: cLine.nextLine, nextEvalBranch: false, halted: false, stopped: false };
                }
                if (bType === 'while') {
                    return { output: '', errors: errors, nextLineIdx: cLine.startLine, nextEvalBranch: false, halted: false, stopped: false };
                }
                return { output: '', errors: errors, nextLineIdx: cLine.nextLine, nextEvalBranch: false, halted: false, stopped: false };
            }

            default: {
                const ops = cLine.stmtOps;
                for (let sIdx = 0; sIdx < ops.length; sIdx++) {
                    const res = await executeCompiledOpAsync(ops[sIdx]);
                    if (res.output !== '') lineOutput += res.output;
                    if (res.error) errors.push(res.error);
                    if (res.action) {
                        return handleActionTransition(res.action, lineIdx, lineNum, lineOutput, errors, prog.labelScan.labels, prog.cfStructure, totalLines);
                    }
                }
                return { output: lineOutput, errors: errors, nextLineIdx: cLine.nextLine, nextEvalBranch: false, halted: false, stopped: false };
            }
        }
    } catch (e) {
        errors.push('[Line ' + lineNum + '] 実行エラー: ' + e.message);
        return { output: flushFunctionOutput(lineOutput), errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
    }
}

async function executeLineWithControlFlowAsync(lineIdx, lines, startLineOffset, labelMap, cfStructure, evaluateBranchFlag, namespacePrefix = '') {
    currentSliceStartTime = performance.now();
    const savedNs = state.currentNamespace;
    state.currentNamespace = namespacePrefix || '';
    try {
        const prog = compileProgramStructure(lines, startLineOffset, false, namespacePrefix || '', '');
        return await executeCompiledLineAsync(lineIdx, prog, evaluateBranchFlag);
    } finally {
        state.currentNamespace = savedNs;
    }
}

async function runMainCodeSessionAsync(options) {
    const opts = options || {};
    const preferActive = Boolean(opts.preferActive);
    const prog = getCompiledProgramForTarget(preferActive);
    const totalLines = prog.compiledLines.length;
    let totalOutput = '';
    let allErrors = prog.labelScan.errors.concat(prog.cfStructure.errors);

    const savedNs = state.currentNamespace;
    state.currentNamespace = prog.namespacePrefix || '';

    try {
        if (typeof opts.startLineIdx === 'number') {
            state.pc = Math.max(0, opts.startLineIdx);
            state.stepEvaluateBranch = false;
            state.isStopped = false;
        }

        const endLineIdx = (typeof opts.endLineIdx === 'number')
            ? opts.endLineIdx
            : (typeof state.runEndLineIdx === 'number' ? state.runEndLineIdx : (totalLines - 1));
        state.runEndLineIdx = endLineIdx;

        const maxSteps = (typeof opts.maxSteps === 'number') ? opts.maxSteps : 100000;
        let stepsExecuted = 0;
        currentSliceStartTime = performance.now();

        while (state.pc >= 0 && state.pc <= endLineIdx && state.pc < totalLines && ((state.isGameMode && !state.isStepMode) || stepsExecuted < maxSteps)) {
            checkAbort();
            stepsExecuted++;

            if ((stepsExecuted & 4095) === 0 && performance.now() - currentSliceStartTime > 25) {
                if (totalOutput !== '') {
                    state.outputBuffer += totalOutput;
                    totalOutput = '';
                    if (typeof renderMainOutputBox === 'function') renderMainOutputBox();
                    if (typeof syncPopupOutput === 'function') syncPopupOutput();
                }
                await sleepAsync(0);
                currentSliceStartTime = performance.now();
            }

            const currentIdx = state.pc;
            const stepRes = await executeCompiledLineAsync(currentIdx, prog, state.stepEvaluateBranch);

            if (stepRes.output !== '') totalOutput += stepRes.output;
            if (stepRes.errors && stepRes.errors.length > 0) {
                allErrors = allErrors.concat(stepRes.errors);
            }

            state.pc = stepRes.nextLineIdx;
            state.stepEvaluateBranch = stepRes.nextEvalBranch;

            if (stepRes.stopped) {
                state.isStopped = true;
                state.warnings.push('[Line ' + (currentIdx + 1) + '] stop命令により一時停止しました (続行するには cont を実行)');
                break;
            }

            if (stepRes.halted) {
                state.isStopped = false;
                state.pc = 0;
                state.stepEvaluateBranch = false;
                break;
            }
        }

        if (!state.isGameMode && stepsExecuted >= 100000 && maxSteps >= 100000 && state.pc <= endLineIdx && state.pc < totalLines && !state.isStopped) {
            allErrors.push('[Line ' + (state.pc + 1) + '] 実行ステップ数が上限(100000回)を超えたため停止しました（無限ループの可能性があります）');
        }

        allErrors = allErrors.concat(drainDeferredErrors());
        return { output: totalOutput, errors: allErrors };
    } finally {
        state.currentNamespace = savedNs;
    }
}

async function executeCmdlineGoto(restTrimmed) {
    const lines = getMainCodeLinesArray(true);
    let n = 1;
    if (restTrimmed !== '') {
        const val = evaluateExpression(restTrimmed);
        n = Math.trunc(toCasicNum(val));
    }
    if (n < 1) n = 1;
    state.pc = Math.min(Math.max(0, n - 1), Math.max(0, lines.length - 1));
    state.stepEvaluateBranch = false;
    state.isStopped = false;
    state.runEndLineIdx = lines.length - 1;
    return { output: '', error: null, action: null };
}

async function executeCmdlineStepAsync(restTrimmed) {
    const lines = getMainCodeLinesArray(true);
    let n = 1;
    if (restTrimmed !== '') {
        const val = evaluateExpression(restTrimmed);
        n = Math.max(0, Math.trunc(toCasicNum(val)));
    }
    if (n === 0) return { output: '', error: null, action: null };
    if (state.pc < 0 || state.pc >= lines.length) {
        state.pc = 0;
        state.stepEvaluateBranch = false;
    }
    state.isStepMode = true;
    const res = await runMainCodeSessionAsync({
        preferActive: true,
        endLineIdx: lines.length - 1,
        maxSteps: n
    });
    return {
        output: res.output,
        error: res.errors.length > 0 ? res.errors.join('\n') : null,
        action: null
    };
}

async function executeCmdlineContAsync(restTrimmed) {
    if (restTrimmed !== '') {
        return { output: '', error: 'cont命令に引数は指定できません', action: null };
    }
    const lines = getMainCodeLinesArray(false);
    if (state.pc < 0 || state.pc >= lines.length) {
        return { output: '', error: null, action: null };
    }
    state.isStopped = false;
    state.isStepMode = false;
    const endIdx = (typeof state.runEndLineIdx === 'number') ? state.runEndLineIdx : (lines.length - 1);
    const res = await runMainCodeSessionAsync({
        preferActive: false,
        endLineIdx: endIdx,
        maxSteps: 100000
    });
    return {
        output: res.output,
        error: res.errors.length > 0 ? res.errors.join('\n') : null,
        action: null
    };
}

async function executeCmdlineRunAsync(restTrimmed) {
    const lines = getMainCodeLinesArray(true);
    let n1 = 1;
    let n2 = lines.length;

    if (restTrimmed !== '') {
        if (restTrimmed.indexOf(':') !== -1) {
            const parts = restTrimmed.split(':');
            if (cleanText(parts[0]) !== '') {
                n1 = Math.trunc(toCasicNum(evaluateExpression(parts[0])));
            }
            if (cleanText(parts[1]) !== '') {
                n2 = Math.trunc(toCasicNum(evaluateExpression(parts[1])));
            }
        } else {
            n1 = Math.trunc(toCasicNum(evaluateExpression(restTrimmed)));
            n2 = n1;
        }
    }

    n1 = Math.max(1, n1);
    n2 = Math.min(lines.length, n2);
    if (n1 > n2 || n1 > lines.length) {
        return { output: '', error: null, action: null };
    }

    state.isStepMode = false;
    const res = await runMainCodeSessionAsync({
        preferActive: true,
        startLineIdx: n1 - 1,
        endLineIdx: n2 - 1,
        maxSteps: 100000
    });
    return {
        output: res.output,
        error: res.errors.length > 0 ? res.errors.join('\n') : null,
        action: null
    };
}

async function executeCasicCodeAsync(rawCode, startLineOffset = 1, isSubOrCmd = false) {
    const normalized = stripZeroWidthChars(rawCode).split('\r\n').join('\n');
    const lines = normalized.split('\n');

    if (!isSubOrCmd) {
        state.warnings = [];
        const mainRes = await runMainCodeSessionAsync({
            preferActive: false,
            startLineIdx: 0,
            endLineIdx: lines.length - 1,
            maxSteps: 100000
        });
        return {
            output: mainRes.output,
            errors: mainRes.errors,
            warnings: state.warnings.slice()
        };
    }

    state.warnings = [];
    let totalOutput = '';
    const activeTarget = getEntryExecutionTarget(true);
    const savedNs = state.currentNamespace;
    state.currentNamespace = activeTarget.namespace || '';

    try {
        const prog = compileProgramStructure(lines, startLineOffset, true, state.currentNamespace, '');
        let allErrors = prog.labelScan.errors.concat(prog.cfStructure.errors);

        const MAX_LINE_TRANSITIONS = 100000;
        let transitions = 0;
        let lineIdx = 0;
        let evalBranchFlag = false;
        const totalLines = prog.compiledLines.length;
        currentSliceStartTime = performance.now();

        while (lineIdx >= 0 && lineIdx < totalLines) {
            checkAbort();
            transitions++;

            if ((transitions & 4095) === 0 && performance.now() - currentSliceStartTime > 25) {
                if (totalOutput !== '') {
                    state.outputBuffer += totalOutput;
                    totalOutput = '';
                    if (typeof renderMainOutputBox === 'function') renderMainOutputBox();
                    if (typeof syncPopupOutput === 'function') syncPopupOutput();
                }
                await sleepAsync(0);
                currentSliceStartTime = performance.now();
            }

            if (!state.isGameMode && transitions > MAX_LINE_TRANSITIONS) {
                const lineNum = startLineOffset + lineIdx;
                allErrors.push('[Line ' + lineNum + '] 実行ステップ数が上限(' + MAX_LINE_TRANSITIONS + '回)を超えたため停止しました（無限ループの可能性があります）');
                break;
            }

            const stepRes = await executeCompiledLineAsync(lineIdx, prog, evalBranchFlag);

            if (stepRes.output !== '') totalOutput += stepRes.output;
            if (stepRes.errors.length > 0) {
                allErrors = allErrors.concat(stepRes.errors);
            }
            if (stepRes.halted || stepRes.stopped) break;

            lineIdx = stepRes.nextLineIdx;
            evalBranchFlag = stepRes.nextEvalBranch;
        }

        allErrors = allErrors.concat(drainDeferredErrors());
        return { output: totalOutput, errors: allErrors, warnings: state.warnings.slice() };
    } finally {
        state.currentNamespace = savedNs;
    }
}