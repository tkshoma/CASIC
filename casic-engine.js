// ==========================================
// CASIC 実行エンジン (casic-engine.js)
// ==========================================

function getMainCodeLinesArray() {
    const codeEl = document.getElementById('code');
    if (!codeEl) return [];
    return stripZeroWidthChars(codeEl.value).split('\r\n').join('\n').split('\n');
}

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
        state.watchedVars[k].prevVal = getVar(k);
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
        if (task.isSingleLine) {
            const sub = executeInlineStatementsSync(task.inlineCode, task.startLineOffset);
            totalOut += sub.output;
            if (sub.error) throw new Error(sub.error);
        } else {
            const bodyLines = task.bodyLines;
            const offset = task.startLineOffset;
            const labelScan = buildLabelMap(bodyLines, offset);
            const cfStructure = buildControlFlowStructure(bodyLines, offset, false);
            if (cfStructure.errors.length > 0) throw new Error(cfStructure.errors[0]);

            let lineIdx = 0;
            let evalBranchFlag = false;
            let steps = 0;
            while (lineIdx >= 0 && lineIdx < bodyLines.length) {
                steps++;
                if (!state.isGameMode && steps > 100000) throw new Error('after予約タスク内の実行ステップ数が上限を超えました');
                const stepRes = executeLineWithControlFlowSync(lineIdx, bodyLines, offset, labelScan.labels, cfStructure, evalBranchFlag);
                totalOut += stepRes.output;
                if (stepRes.errors && stepRes.errors.length > 0) throw new Error(stepRes.errors[0]);
                if (stepRes.halted || stepRes.stopped) break;
                lineIdx = stepRes.nextLineIdx;
                evalBranchFlag = stepRes.nextEvalBranch;
            }
        }
    }
    return totalOut;
}

async function executeDueAfterTasksAsync(dueTasks) {
    let totalOut = '';
    for (let i = 0; i < dueTasks.length; i++) {
        const task = dueTasks[i];
        if (task.cancelled) continue;
        if (task.isSingleLine) {
            const sub = await executeInlineStatementsAsync(task.inlineCode, task.startLineOffset);
            totalOut += sub.output;
            if (sub.error) throw new Error(sub.error);
        } else {
            const bodyLines = task.bodyLines;
            const offset = task.startLineOffset;
            const labelScan = buildLabelMap(bodyLines, offset);
            const cfStructure = buildControlFlowStructure(bodyLines, offset, false);
            if (cfStructure.errors.length > 0) throw new Error(cfStructure.errors[0]);

            let lineIdx = 0;
            let evalBranchFlag = false;
            let steps = 0;
            while (lineIdx >= 0 && lineIdx < bodyLines.length) {
                checkAbort();
                steps++;
                if (steps % 50 === 0) await sleepAsync(0);
                if (!state.isGameMode && steps > 100000) throw new Error('after予約タスク内の実行ステップ数が上限を超えました');
                const stepRes = await executeLineWithControlFlowAsync(lineIdx, bodyLines, offset, labelScan.labels, cfStructure, evalBranchFlag);
                totalOut += stepRes.output;
                if (stepRes.errors && stepRes.errors.length > 0) throw new Error(stepRes.errors[0]);
                if (stepRes.halted || stepRes.stopped) break;
                lineIdx = stepRes.nextLineIdx;
                evalBranchFlag = stepRes.nextEvalBranch;
            }
        }
    }
    return totalOut;
}

// ==========================================
// [同期] ユーザー定義関数実行エンジン
// ==========================================

function evaluateIfBranchAtSync(block, startBranchIdx, lineNum) {
    const branches = block.branches;
    for (let bIdx = startBranchIdx; bIdx < branches.length; bIdx++) {
        const br = branches[bIdx];
        const isTaken = (br.kind === 'else') ? true : isCasicTruthy(evaluateExpression(br.condExpr));
        const preOut = flushFunctionOutput('');
        if (isTaken) {
            let inlineRes = { output: preOut, error: null, action: null };
            if (br.inlineCode && br.inlineCode !== '') {
                const sub = executeInlineStatementsSync(br.inlineCode, startBranchIdx === bIdx ? lineNum : (br.lineIdx + 1));
                inlineRes = { output: preOut + sub.output, error: sub.error, action: sub.action };
            }
            return { taken: true, nextLineIdx: br.lineIdx + 1, evaluateBranchOnNext: false, inlineRes: inlineRes };
        }
        if (bIdx + 1 < branches.length) {
            return { taken: false, nextLineIdx: branches[bIdx + 1].lineIdx, evaluateBranchOnNext: true, inlineRes: { output: preOut, error: null, action: null } };
        }
        return { taken: false, nextLineIdx: block.endLine + 1, evaluateBranchOnNext: false, inlineRes: { output: preOut, error: null, action: null } };
    }
    return { taken: false, nextLineIdx: block.endLine + 1, evaluateBranchOnNext: false, inlineRes: { output: '', error: null, action: null } };
}

function executeStatementSync(stmtRaw, lineNum) {
    const trimmed = cleanText(stmtRaw);
    if (trimmed === '') return { output: '', error: null, action: null };

    state.totalSteps++;
    if (!state.isGameMode && state.totalSteps > 200000) {
        return { output: '', error: '[Line ' + lineNum + '] 実行ステップ数が上限を超えました', action: { type: 'fin' } };
    }

    try {
        const dictAssignRes = tryExecuteDictBraceAssignment(trimmed, lineNum);
        if (dictAssignRes && dictAssignRes.executed) return { output: flushFunctionOutput(''), error: null, action: null };

        const bracketAssignRes = tryExecuteBracketAssignment(trimmed);
        if (bracketAssignRes && bracketAssignRes.executed) return { output: flushFunctionOutput(''), error: null, action: null };

        const varAssignRes = tryExecuteVariableAssignment(trimmed);
        if (varAssignRes && varAssignRes.executed) return { output: flushFunctionOutput(''), error: null, action: null };

        let identEnd = 0;
        if (isVarStartChar(trimmed[0])) {
            identEnd = 1;
            while (identEnd < trimmed.length && isIdentPartChar(trimmed[identEnd])) identEnd++;
        }
        const firstWordKey = identEnd > 0 ? toCasicKey(trimmed.slice(0, identEnd)) : '';
        const restAfterIdent = identEnd > 0 ? cleanText(trimmed.slice(identEnd)) : '';

        if (firstWordKey !== '' && restAfterIdent.startsWith('(') && !COMMAND_KEYWORDS.has(firstWordKey) && Object.prototype.hasOwnProperty.call(state.functions, firstWordKey)) {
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
                state.functions[parsedFun.funcNameLower] = { name: parsedFun.funcName, nameLower: parsedFun.funcNameLower, params: parsedFun.params, isSingleLine: true, inlineCode: parsedFun.inlineCode, bodyLines: [], startLineOffset: lineNum };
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
                isSingleLine: true,
                inlineCode: paren.after,
                bodyLines: [],
                startLineOffset: lineNum,
                cancelled: false
            });
            return { output: flushFunctionOutput(''), error: null, action: null };
        }

        if (cmdLower === 'if') {
            const paren = extractParenHead(restTrimmed);
            if (!paren) return { output: '', error: '[Line ' + lineNum + '] if命令の条件括弧が正しくありません', action: null };
            if (paren.after === '') return { output: '', error: null, action: null };
            const condVal = evaluateExpression(paren.inside);
            const preOut = flushFunctionOutput('');
            if (isCasicTruthy(condVal)) {
                const subRes = executeInlineStatementsSync(paren.after, lineNum);
                return { output: preOut + subRes.output, error: subRes.error, action: subRes.action };
            }
            return { output: preOut, error: null, action: null };
        }

        if (cmdLower === 'else' && restTrimmed.startsWith('(')) {
            const paren = extractParenHead(restTrimmed);
            if (!paren) return { output: '', error: '[Line ' + lineNum + '] else(b)命令の条件括弧が正しくありません', action: null };
            if (paren.after === '') return { output: '', error: null, action: null };
            const condVal = evaluateExpression(paren.inside);
            const preOut = flushFunctionOutput('');
            if (!isCasicTruthy(condVal)) {
                const subRes = executeInlineStatementsSync(paren.after, lineNum);
                return { output: preOut + subRes.output, error: subRes.error, action: subRes.action };
            }
            return { output: preOut, error: null, action: null };
        }

        if (cmdLower === 'for') {
            const paren = extractParenHead(restTrimmed);
            if (!paren) return { output: '', error: '[Line ' + lineNum + '] for命令の括弧が正しくありません', action: null };
            if (paren.after === '') return { output: '', error: null, action: null };
            const spec = parseForSpecAndEvaluateCount(paren.inside, lineNum);
            let totalOut = flushFunctionOutput('');
            for (let iter = 1; iter <= spec.count; iter++) {
                if (spec.varName) setVar(spec.varName, iter);
                const subRes = executeInlineStatementsSync(paren.after, lineNum);
                totalOut += subRes.output;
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

        if (cmdLower === 'while') {
            const paren = extractParenHead(restTrimmed);
            if (!paren) return { output: '', error: '[Line ' + lineNum + '] while命令の括弧が正しくありません', action: null };
            if (paren.after === '') return { output: '', error: null, action: null };
            let totalOut = '';
            let loopCounter = 0;
            while (true) {
                loopCounter++;
                if (!state.isGameMode && loopCounter > 10000) return { output: totalOut, error: '[Line ' + lineNum + '] 無限ループの可能性があります', action: null };
                const condVal = evaluateExpression(paren.inside);
                totalOut += flushFunctionOutput('');
                if (!isCasicTruthy(condVal)) break;
                const subRes = executeInlineStatementsSync(paren.after, lineNum);
                totalOut += subRes.output;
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

        if (cmdLower === 'break' || cmdLower === 'continue') {
            let count = 1;
            if (restTrimmed !== '') {
                const paren = extractParenHead(restTrimmed);
                const exprStr = paren ? paren.inside : restTrimmed;
                if (exprStr !== '') {
                    count = Math.max(1, Math.round(toCasicNum(evaluateExpression(exprStr))));
                }
            }
            return { output: flushFunctionOutput(''), error: null, action: { type: cmdLower, count: count } };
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
        if (restTrimmed.startsWith('(') && Object.prototype.hasOwnProperty.call(state.functions, rawCmdLower)) {
            evaluateExpression(trimmed);
            return { output: flushFunctionOutput(''), error: null, action: null };
        }
        return { output: flushFunctionOutput(''), error: '[Line ' + lineNum + '] 未実装または不明な命令です: ' + trimmed, action: null };
    } catch (e) {
        return { output: flushFunctionOutput(''), error: '[Line ' + lineNum + '] 実行エラー: ' + e.message, action: null };
    }
}

function executeInlineStatementsSync(codeStr, lineNum) {
    const stmts = splitStatementsByColon(codeStr);
    let out = '';
    for (let i = 0; i < stmts.length; i++) {
        const res = executeStatementSync(stmts[i], lineNum);
        out += res.output;
        if (res.error || res.action) return { output: out, error: res.error, action: res.action };
    }
    return { output: out, error: null, action: null };
}

function executeLineWithControlFlowSync(lineIdx, lines, startLineOffset, labelMap, cfStructure, evaluateBranchFlag) {
    const lineNum = startLineOffset + lineIdx;
    const info = cfStructure.lineInfos[lineIdx] || { kind: 'normal' };
    let lineOutput = '';
    let errors = [];

    try {
        if (info.kind === 'fun_single' || info.kind === 'fun_multi') {
            state.totalSteps++;
            return { output: '', errors: errors, nextLineIdx: info.kind === 'fun_multi' ? info.block.endLine + 1 : lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
        }

        if (info.kind === 'after_multi') {
            state.totalSteps++;
            const spec = parseAfterSpecAndEvaluate(info.condExpr);
            const bodyLines = lines.slice(lineIdx + 1, info.block.endLine);
            state.afterTasks.push({
                remainingTicks: spec.ticks,
                name: spec.name,
                isSingleLine: false,
                inlineCode: '',
                bodyLines: bodyLines,
                startLineOffset: startLineOffset + lineIdx + 1,
                cancelled: false
            });
            return { output: flushFunctionOutput(''), errors: errors, nextLineIdx: info.block.endLine + 1, nextEvalBranch: false, halted: false, stopped: false };
        }

        if (info.kind === 'if_multi') {
            state.totalSteps++;
            const branchDecision = evaluateIfBranchAtSync(info.block, 0, lineNum);
            lineOutput += branchDecision.inlineRes.output;
            if (branchDecision.inlineRes.error) errors.push(branchDecision.inlineRes.error);
            if (branchDecision.inlineRes.action) return handleActionTransition(branchDecision.inlineRes.action, lineIdx, lineNum, lineOutput, errors, labelMap, cfStructure, lines.length);
            return { output: lineOutput, errors: errors, nextLineIdx: branchDecision.nextLineIdx, nextEvalBranch: branchDecision.evaluateBranchOnNext, halted: false, stopped: false };
        }

        if (info.kind === 'else_cond_multi') {
            state.totalSteps++;
            const condVal = evaluateExpression(info.condExpr);
            lineOutput += flushFunctionOutput('');
            if (isCasicTruthy(condVal)) {
                return { output: lineOutput, errors: errors, nextLineIdx: info.block.endLine + 1, nextEvalBranch: false, halted: false, stopped: false };
            }
            return { output: lineOutput, errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
        }

        if (info.kind === 'elseif' || info.kind === 'else') {
            state.totalSteps++;
            if (!info.block) return { output: '', errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
            if (!evaluateBranchFlag) return { output: '', errors: errors, nextLineIdx: info.block.endLine + 1, nextEvalBranch: false, halted: false, stopped: false };
            
            const branchDecision = evaluateIfBranchAtSync(info.block, info.branchIndex, lineNum);
            lineOutput += branchDecision.inlineRes.output;
            if (branchDecision.inlineRes.error) errors.push(branchDecision.inlineRes.error);
            if (branchDecision.inlineRes.action) return handleActionTransition(branchDecision.inlineRes.action, lineIdx, lineNum, lineOutput, errors, labelMap, cfStructure, lines.length);
            return { output: lineOutput, errors: errors, nextLineIdx: branchDecision.nextLineIdx, nextEvalBranch: branchDecision.evaluateBranchOnNext, halted: false, stopped: false };
        }

        if (info.kind === 'for_multi') {
            state.totalSteps++;
            const spec = parseForSpecAndEvaluateCount(info.condExpr, lineNum);
            lineOutput += flushFunctionOutput('');
            if (spec.count <= 0) {
                delete state.forStates[lineIdx];
                return { output: lineOutput, errors: errors, nextLineIdx: info.block.endLine + 1, nextEvalBranch: false, halted: false, stopped: false };
            }
            state.forStates[lineIdx] = { current: 1, max: spec.count, varName: spec.varName };
            if (spec.varName) setVar(spec.varName, 1);
            return { output: lineOutput, errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
        }

        if (info.kind === 'while_multi') {
            state.totalSteps++;
            const condVal = evaluateExpression(info.condExpr);
            lineOutput += flushFunctionOutput('');
            if (!isCasicTruthy(condVal)) return { output: lineOutput, errors: errors, nextLineIdx: info.block.endLine + 1, nextEvalBranch: false, halted: false, stopped: false };
            return { output: lineOutput, errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
        }

        if (info.kind === 'end') {
            state.totalSteps++;
            const blk = info.block;
            if (!blk) return { output: '', errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
            if (blk.type === 'if' || blk.type === 'else_cond' || blk.type === 'after' || blk.type === 'fun') return { output: '', errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
            if (blk.type === 'for') {
                const fState = state.forStates[blk.startLine];
                if (fState && fState.current < fState.max) {
                    fState.current += 1;
                    if (fState.varName) setVar(fState.varName, fState.current);
                    return { output: '', errors: errors, nextLineIdx: blk.startLine + 1, nextEvalBranch: false, halted: false, stopped: false };
                } else {
                    delete state.forStates[blk.startLine];
                    return { output: '', errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
                }
            }
            if (blk.type === 'while') {
                return { output: '', errors: errors, nextLineIdx: blk.startLine, nextEvalBranch: false, halted: false, stopped: false };
            }
        }

        const statements = splitStatementsByColon(lines[lineIdx]);
        for (let sIdx = 0; sIdx < statements.length; sIdx++) {
            const res = executeStatementSync(statements[sIdx], lineNum);
            lineOutput += res.output;
            if (res.error) errors.push(res.error);
            if (res.action) return handleActionTransition(res.action, lineIdx, lineNum, lineOutput, errors, labelMap, cfStructure, lines.length);
        }

        return { output: lineOutput, errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
    } catch (e) {
        errors.push('[Line ' + lineNum + '] 実行エラー: ' + e.message);
        return { output: flushFunctionOutput(lineOutput), errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
    }
}

function invokeUserDefinedFunction(funcDef, argResults) {
    if (state.callStack.length >= 200) {
        throw new Error('関数呼び出しのネストが深すぎます（無限再帰の可能性があります）: ' + funcDef.name + '()');
    }
    const frame = {
        funcName: funcDef.name,
        locals: {},
        localArrays: {},
        localDicts: {},
        paramSet: new Set(funcDef.params),
        forStates: {}
    };

    for (let i = 0; i < funcDef.params.length; i++) {
        const pKey = funcDef.params[i];
        const argVal = (i < argResults.length) ? argResults[i].value : "";
        frame.locals[pKey] = toVarStorage(argVal);
    }

    const savedForStates = state.forStates;
    state.callStack.push(frame);
    state.forStates = frame.forStates;

    try {
        if (funcDef.isSingleLine) {
            const res = executeInlineStatementsSync(funcDef.inlineCode, funcDef.startLineOffset);
            if (res.output) state.funcOutputBuffer += res.output;
            if (res.error) throw new Error(res.error);
            if (res.action && res.action.type === 'return') return res.action.value;
            return "";
        }

        const bodyLines = funcDef.bodyLines;
        const offset = funcDef.startLineOffset;
        const labelScan = buildLabelMap(bodyLines, offset);
        const cfStructure = buildControlFlowStructure(bodyLines, offset, false);

        if (labelScan.errors.length > 0) throw new Error(labelScan.errors[0]);
        if (cfStructure.errors.length > 0) throw new Error(cfStructure.errors[0]);

        let lineIdx = 0;
        let evalBranchFlag = false;
        const MAX_FUNC_STEPS = 100000;
        let steps = 0;

        while (lineIdx >= 0 && lineIdx < bodyLines.length) {
            steps++;
            if (!state.isGameMode && steps > MAX_FUNC_STEPS) {
                throw new Error('関数 "' + funcDef.name + '" 内の実行ステップ数が上限を超えました');
            }

            const stepRes = executeLineWithControlFlowSync(lineIdx, bodyLines, offset, labelScan.labels, cfStructure, evalBranchFlag);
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
// [非同期] ユーザー定義関数実行＆式内関数事前解決
// ==========================================

let asyncTempVarCounter = 1;

async function invokeUserDefinedFunctionAsync(funcDef, argResults) {
    if (state.callStack.length >= 200) {
        throw new Error('関数呼び出しのネストが深すぎます（無限再帰の可能性があります）: ' + funcDef.name + '()');
    }
    const frame = {
        funcName: funcDef.name,
        locals: {},
        localArrays: {},
        localDicts: {},
        paramSet: new Set(funcDef.params),
        forStates: {}
    };

    for (let i = 0; i < funcDef.params.length; i++) {
        const pKey = funcDef.params[i];
        const argVal = (i < argResults.length) ? argResults[i].value : "";
        frame.locals[pKey] = toVarStorage(argVal);
    }

    const savedForStates = state.forStates;
    state.callStack.push(frame);
    state.forStates = frame.forStates;

    try {
        if (funcDef.isSingleLine) {
            const res = await executeInlineStatementsAsync(funcDef.inlineCode, funcDef.startLineOffset);
            if (res.output) state.funcOutputBuffer += res.output;
            if (res.error) throw new Error(res.error);
            if (res.action && res.action.type === 'return') return res.action.value;
            return "";
        }

        const bodyLines = funcDef.bodyLines;
        const offset = funcDef.startLineOffset;
        const labelScan = buildLabelMap(bodyLines, offset);
        const cfStructure = buildControlFlowStructure(bodyLines, offset, false);

        if (labelScan.errors.length > 0) throw new Error(labelScan.errors[0]);
        if (cfStructure.errors.length > 0) throw new Error(cfStructure.errors[0]);

        let lineIdx = 0;
        let evalBranchFlag = false;
        const MAX_FUNC_STEPS = 100000;
        let steps = 0;

        while (lineIdx >= 0 && lineIdx < bodyLines.length) {
            checkAbort();
            steps++;
            if (steps % 50 === 0) await sleepAsync(0);
            if (!state.isGameMode && steps > MAX_FUNC_STEPS) {
                throw new Error('関数 "' + funcDef.name + '" 内の実行ステップ数が上限を超えました');
            }

            const stepRes = await executeLineWithControlFlowAsync(lineIdx, bodyLines, offset, labelScan.labels, cfStructure, evalBranchFlag);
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
                let end = i + 1;
                while (end < len && isIdentPartChar(str[end])) end++;
                const word = str.slice(i, end);
                const key = toCasicKey(word);

                let look = end;
                while (look < len && isSpaceChar(str[look])) look++;

                if (str[look] === '(' && !COMMAND_KEYWORDS.has(key) && Object.prototype.hasOwnProperty.call(state.functions, key)) {
                    const paren = extractParenHead(str.slice(look));
                    if (paren) {
                        const closeIdx = str.length - paren.after.length;
                        return {
                            start: i,
                            end: closeIdx,
                            funcNameLower: key,
                            insideArgs: paren.inside
                        };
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
    if (!state.isGameMode || Object.keys(state.functions).length === 0) {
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

        const funcDef = state.functions[match.funcNameLower];
        const retVal = await invokeUserDefinedFunctionAsync(funcDef, argResults);
        const tempVarName = '__async_fn_' + (asyncTempVarCounter++);
        state.asyncTempVars[tempVarName] = toVarStorage(retVal);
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
}

// ==========================================
// 3. [非同期] メイン実行エンジン (wait 等に対応)
// ==========================================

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

async function executeStatementAsync(stmtRaw, lineNum) {
    const rawTrimmed = cleanText(stmtRaw);
    if (rawTrimmed === '') return { output: '', error: null, action: null };

    state.totalSteps++;
    if (!state.isGameMode && state.totalSteps > 200000) {
        return {
            output: '',
            error: '[Line ' + lineNum + '] 実行ステップ数が上限を超えたため強制終了しました（無限ループの可能性があります）',
            action: { type: 'fin' }
        };
    }

    let resolvedInfo = { text: rawTrimmed, tempKeys: [] };

    try {
        const preCmdLen = readCommandWordLength(rawTrimmed);
        const preCmdLower = preCmdLen > 0 ? normalizeCommandName(rawTrimmed.slice(0, preCmdLen).toLowerCase()) : '';
        if (preCmdLower !== 'fun' && preCmdLower !== 'after' && preCmdLower !== 'if' && preCmdLower !== 'elseif' && preCmdLower !== 'else' && preCmdLower !== 'for' && preCmdLower !== 'while') {
            resolvedInfo = await preResolveUserFunctionsInTextAsync(rawTrimmed);
        }
        const trimmed = cleanText(resolvedInfo.text);

        // 単独のユーザー定義関数呼び出し文 (例: main(), a(), b()) が preResolveUserFunctionsInTextAsync で実行・解決済みの場合は返り値を破棄して正常終了
        if (/^__async_fn_\d+$/.test(trimmed)) {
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

        let identEnd = 0;
        if (isVarStartChar(trimmed[0])) {
            identEnd = 1;
            while (identEnd < trimmed.length && isIdentPartChar(trimmed[identEnd])) identEnd++;
        }
        const firstWordKey = identEnd > 0 ? toCasicKey(trimmed.slice(0, identEnd)) : '';
        const restAfterIdent = identEnd > 0 ? cleanText(trimmed.slice(identEnd)) : '';

        // game モード無効時や日本語・ギリシャ文字・_始まりの関数名による単独呼び出し対応
        if (firstWordKey !== '' && restAfterIdent.startsWith('(') && !COMMAND_KEYWORDS.has(firstWordKey) && Object.prototype.hasOwnProperty.call(state.functions, firstWordKey)) {
            const paren = extractParenHead(restAfterIdent);
            if (paren && paren.after === '') {
                const rawArgs = paren.inside !== '' ? splitTopLevelComma(paren.inside) : [];
                const argResults = rawArgs.map(function(a) { return { value: evaluateExpression(a) }; });
                await invokeUserDefinedFunctionAsync(state.functions[firstWordKey], argResults);
            } else {
                evaluateExpression(trimmed);
            }
            return { output: flushFunctionOutput(''), error: null, action: null };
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
            const afterOut = await executeDueAfterTasksAsync(dueTasks);
            if (afterOut) {
                state.outputBuffer += afterOut;
            }
            if (typeof renderMainOutputBox === 'function') renderMainOutputBox();
            if (typeof renderMemoryUI === 'function') renderMemoryUI();
            if (typeof syncPopupOutput === 'function') syncPopupOutput();
            return { output: flushFunctionOutput(''), error: null, action: null };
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

        if (cmdLower === 'cont' && (rest === '' || isSpaceChar(rest[0]))) {
            return await executeCmdlineContAsync(restTrimmed);
        }
        if (cmdLower === 'run' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === ':')) {
            return await executeCmdlineRunAsync(restTrimmed);
        }
        if (cmdLower === 'goto' && (rest === '' || isSpaceChar(rest[0]) || rest[0] === '(')) {
            const lines = getMainCodeLinesArray();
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
                if (typeof renderMainOutputBox === 'function') renderMainOutputBox();
                if (typeof renderMemoryUI === 'function') renderMemoryUI();
                if (typeof syncPopupOutput === 'function') syncPopupOutput();
                await sleepAsync(ms);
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
                state.functions[parsedFun.funcNameLower] = {
                    name: parsedFun.funcName,
                    nameLower: parsedFun.funcNameLower,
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
                isSingleLine: true,
                inlineCode: paren.after,
                bodyLines: [],
                startLineOffset: lineNum,
                cancelled: false
            });
            return { output: flushFunctionOutput(''), error: null, action: null };
        }

        if (cmdLower === 'if') {
            const paren = extractParenHead(restTrimmed);
            if (!paren) return { output: '', error: '[Line ' + lineNum + '] if命令の条件括弧が正しくありません', action: null };
            if (paren.after === '') return { output: '', error: null, action: null };
            const condResolved = await preResolveUserFunctionsInTextAsync(paren.inside);
            let condVal = '';
            try {
                condVal = evaluateExpression(condResolved.text);
            } finally {
                cleanupAsyncTempKeys(condResolved.tempKeys);
            }
            const preOut = flushFunctionOutput('');
            if (isCasicTruthy(condVal)) {
                const subRes = await executeInlineStatementsAsync(paren.after, lineNum);
                return { output: preOut + subRes.output, error: subRes.error, action: subRes.action };
            }
            return { output: preOut, error: null, action: null };
        }

        if (cmdLower === 'else' && restTrimmed.startsWith('(')) {
            const paren = extractParenHead(restTrimmed);
            if (!paren) return { output: '', error: '[Line ' + lineNum + '] else(b)命令の条件括弧が正しくありません', action: null };
            if (paren.after === '') return { output: '', error: null, action: null };
            const condResolved = await preResolveUserFunctionsInTextAsync(paren.inside);
            let condVal = '';
            try {
                condVal = evaluateExpression(condResolved.text);
            } finally {
                cleanupAsyncTempKeys(condResolved.tempKeys);
            }
            const preOut = flushFunctionOutput('');
            if (!isCasicTruthy(condVal)) {
                const subRes = await executeInlineStatementsAsync(paren.after, lineNum);
                return { output: preOut + subRes.output, error: subRes.error, action: subRes.action };
            }
            return { output: preOut, error: null, action: null };
        }

        if (cmdLower === 'for') {
            const paren = extractParenHead(restTrimmed);
            if (!paren) return { output: '', error: '[Line ' + lineNum + '] for命令の括弧が正しくありません', action: null };
            if (paren.after === '') return { output: '', error: null, action: null };
            const countResolved = await preResolveUserFunctionsInTextAsync(paren.inside);
            let spec = null;
            try {
                spec = parseForSpecAndEvaluateCount(countResolved.text, lineNum);
            } finally {
                cleanupAsyncTempKeys(countResolved.tempKeys);
            }
            let totalOut = flushFunctionOutput('');
            for (let iter = 1; iter <= spec.count; iter++) {
                if (spec.varName) setVar(spec.varName, iter);
                
                if (iter % 50 === 0) {
                    checkAbort();
                    await sleepAsync(0);
                }

                const subRes = await executeInlineStatementsAsync(paren.after, lineNum);
                totalOut += subRes.output;
                if (subRes.error) return { output: totalOut, error: subRes.error, action: subRes.action };
                if (subRes.action) {
                    if (subRes.action.type === 'break') {
                        if (subRes.action.count > 1) {
                            return { output: totalOut, error: null, action: { type: 'break', count: subRes.action.count - 1 } };
                        }
                        break;
                    }
                    if (subRes.action.type === 'continue') {
                        if (subRes.action.count > 1) {
                            return { output: totalOut, error: null, action: { type: 'continue', count: subRes.action.count - 1 } };
                        }
                        continue;
                    }
                    return { output: totalOut, error: null, action: subRes.action };
                }
            }
            return { output: totalOut, error: null, action: null };
        }

        if (cmdLower === 'while') {
            const paren = extractParenHead(restTrimmed);
            if (!paren) return { output: '', error: '[Line ' + lineNum + '] while命令の括弧が正しくありません', action: null };
            if (paren.after === '') return { output: '', error: null, action: null };
            let totalOut = '';
            let loopCounter = 0;
            while (true) {
                loopCounter++;
                if (loopCounter % 50 === 0) {
                    checkAbort();
                    await sleepAsync(0);
                }
                const condResolved = await preResolveUserFunctionsInTextAsync(paren.inside);
                let condVal = '';
                try {
                    condVal = evaluateExpression(condResolved.text);
                } finally {
                    cleanupAsyncTempKeys(condResolved.tempKeys);
                }
                totalOut += flushFunctionOutput('');
                if (!isCasicTruthy(condVal)) break;

                const subRes = await executeInlineStatementsAsync(paren.after, lineNum);
                totalOut += subRes.output;
                if (subRes.error) return { output: totalOut, error: subRes.error, action: subRes.action };
                if (subRes.action) {
                    if (subRes.action.type === 'break') {
                        if (subRes.action.count > 1) {
                            return { output: totalOut, error: null, action: { type: 'break', count: subRes.action.count - 1 } };
                        }
                        break;
                    }
                    if (subRes.action.type === 'continue') {
                        if (subRes.action.count > 1) {
                            return { output: totalOut, error: null, action: { type: 'continue', count: subRes.action.count - 1 } };
                        }
                        continue;
                    }
                    return { output: totalOut, error: null, action: subRes.action };
                }
            }
            return { output: totalOut, error: null, action: null };
        }

        if (cmdLower === 'break' || cmdLower === 'continue') {
            let count = 1;
            if (restTrimmed !== '') {
                const paren = extractParenHead(restTrimmed);
                const exprStr = paren ? paren.inside : restTrimmed;
                if (exprStr !== '') {
                    count = Math.max(1, Math.round(toCasicNum(evaluateExpression(exprStr))));
                }
            }
            return { output: flushFunctionOutput(''), error: null, action: { type: cmdLower, count: count } };
        }

        if (cmdLower === 'in') { executeInCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'charin') { executeCharinCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'allin') { executeAllinCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'resetin') { executeResetinCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        if (cmdLower === 'filein') { executeFileinCommand(rest); return { output: flushFunctionOutput(''), error: null, action: null }; }
        
        if (cmdLower === 'out' || cmdLower === 'put') {
            const outStr = executeOutputCommand(cmdLower, rest);
            state.outputBuffer += flushFunctionOutput(outStr);
            if (typeof renderMainOutputBox === 'function') renderMainOutputBox();
            if (typeof syncPopupOutput === 'function') syncPopupOutput();
            return { output: '', error: null, action: null };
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

        if (restTrimmed.startsWith('(') && Object.prototype.hasOwnProperty.call(state.functions, rawCmdLower)) {
            const paren = extractParenHead(restTrimmed);
            if (paren && paren.after === '') {
                const rawArgs = paren.inside !== '' ? splitTopLevelComma(paren.inside) : [];
                const argResults = rawArgs.map(function(a) { return { value: evaluateExpression(a) }; });
                await invokeUserDefinedFunctionAsync(state.functions[rawCmdLower], argResults);
            } else {
                evaluateExpression(trimmed);
            }
            return { output: flushFunctionOutput(''), error: null, action: null };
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

async function executeInlineStatementsAsync(codeStr, lineNum) {
    const stmts = splitStatementsByColon(codeStr);
    let out = '';
    for (let i = 0; i < stmts.length; i++) {
        const res = await executeStatementAsync(stmts[i], lineNum);
        out += res.output;
        if (res.error || res.action) {
            return { output: out, error: res.error, action: res.action };
        }
    }
    return { output: out, error: null, action: null };
}

async function evaluateIfBranchAtAsync(block, startBranchIdx, lineNum) {
    const branches = block.branches;
    for (let bIdx = startBranchIdx; bIdx < branches.length; bIdx++) {
        const br = branches[bIdx];
        let isTaken = true;
        if (br.kind !== 'else') {
            const condResolved = await preResolveUserFunctionsInTextAsync(br.condExpr);
            try {
                isTaken = isCasicTruthy(evaluateExpression(condResolved.text));
            } finally {
                cleanupAsyncTempKeys(condResolved.tempKeys);
            }
        }
        const preOut = flushFunctionOutput('');
        if (isTaken) {
            let inlineRes = { output: preOut, error: null, action: null };
            if (br.inlineCode && br.inlineCode !== '') {
                const sub = await executeInlineStatementsAsync(br.inlineCode, startBranchIdx === bIdx ? lineNum : (br.lineIdx + 1));
                inlineRes = { output: preOut + sub.output, error: sub.error, action: sub.action };
            }
            return {
                taken: true,
                nextLineIdx: br.lineIdx + 1,
                evaluateBranchOnNext: false,
                inlineRes: inlineRes
            };
        }
        if (bIdx + 1 < branches.length) {
            return {
                taken: false,
                nextLineIdx: branches[bIdx + 1].lineIdx,
                evaluateBranchOnNext: true,
                inlineRes: { output: preOut, error: null, action: null }
            };
        }
        return {
            taken: false,
            nextLineIdx: block.endLine + 1,
            evaluateBranchOnNext: false,
            inlineRes: { output: preOut, error: null, action: null }
        };
    }
    return {
        taken: false,
        nextLineIdx: block.endLine + 1,
        evaluateBranchOnNext: false,
        inlineRes: { output: '', error: null, action: null }
    };
}

async function executeLineWithControlFlowAsync(lineIdx, lines, startLineOffset, labelMap, cfStructure, evaluateBranchFlag) {
    const lineNum = startLineOffset + lineIdx;
    const info = cfStructure.lineInfos[lineIdx] || { kind: 'normal' };
    let lineOutput = '';
    let errors = [];

    try {
        if (info.kind === 'fun_single' || info.kind === 'fun_multi') {
            state.totalSteps++;
            return {
                output: '',
                errors: errors,
                nextLineIdx: info.kind === 'fun_multi' ? info.block.endLine + 1 : lineIdx + 1,
                nextEvalBranch: false,
                halted: false,
                stopped: false
            };
        }

        if (info.kind === 'after_multi') {
            state.totalSteps++;
            const specResolved = await preResolveUserFunctionsInTextAsync(info.condExpr);
            let spec = null;
            try {
                spec = parseAfterSpecAndEvaluate(specResolved.text);
            } finally {
                cleanupAsyncTempKeys(specResolved.tempKeys);
            }
            const bodyLines = lines.slice(lineIdx + 1, info.block.endLine);
            state.afterTasks.push({
                remainingTicks: spec.ticks,
                name: spec.name,
                isSingleLine: false,
                inlineCode: '',
                bodyLines: bodyLines,
                startLineOffset: startLineOffset + lineIdx + 1,
                cancelled: false
            });
            return {
                output: flushFunctionOutput(''),
                errors: errors,
                nextLineIdx: info.block.endLine + 1,
                nextEvalBranch: false,
                halted: false,
                stopped: false
            };
        }

        if (info.kind === 'if_multi') {
            state.totalSteps++;
            const branchDecision = await evaluateIfBranchAtAsync(info.block, 0, lineNum);
            lineOutput += branchDecision.inlineRes.output;
            if (branchDecision.inlineRes.error) errors.push(branchDecision.inlineRes.error);

            if (branchDecision.inlineRes.action) {
                return handleActionTransition(branchDecision.inlineRes.action, lineIdx, lineNum, lineOutput, errors, labelMap, cfStructure, lines.length);
            }
            return {
                output: lineOutput,
                errors: errors,
                nextLineIdx: branchDecision.nextLineIdx,
                nextEvalBranch: branchDecision.evaluateBranchOnNext,
                halted: false,
                stopped: false
            };
        }

        if (info.kind === 'else_cond_multi') {
            state.totalSteps++;
            const condResolved = await preResolveUserFunctionsInTextAsync(info.condExpr);
            let condVal = '';
            try {
                condVal = evaluateExpression(condResolved.text);
            } finally {
                cleanupAsyncTempKeys(condResolved.tempKeys);
            }
            lineOutput += flushFunctionOutput('');
            if (isCasicTruthy(condVal)) {
                return {
                    output: lineOutput,
                    errors: errors,
                    nextLineIdx: info.block.endLine + 1,
                    nextEvalBranch: false,
                    halted: false,
                    stopped: false
                };
            }
            return {
                output: lineOutput,
                errors: errors,
                nextLineIdx: lineIdx + 1,
                nextEvalBranch: false,
                halted: false,
                stopped: false
            };
        }

        if (info.kind === 'elseif' || info.kind === 'else') {
            state.totalSteps++;
            if (!info.block) {
                return { output: '', errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
            }
            if (!evaluateBranchFlag) {
                return {
                    output: '',
                    errors: errors,
                    nextLineIdx: info.block.endLine + 1,
                    nextEvalBranch: false,
                    halted: false,
                    stopped: false
                };
            }
            const branchDecision = await evaluateIfBranchAtAsync(info.block, info.branchIndex, lineNum);
            lineOutput += branchDecision.inlineRes.output;
            if (branchDecision.inlineRes.error) errors.push(branchDecision.inlineRes.error);

            if (branchDecision.inlineRes.action) {
                return handleActionTransition(branchDecision.inlineRes.action, lineIdx, lineNum, lineOutput, errors, labelMap, cfStructure, lines.length);
            }
            return {
                output: lineOutput,
                errors: errors,
                nextLineIdx: branchDecision.nextLineIdx,
                nextEvalBranch: branchDecision.evaluateBranchOnNext,
                halted: false,
                stopped: false
            };
        }

        if (info.kind === 'for_multi') {
            state.totalSteps++;
            const countResolved = await preResolveUserFunctionsInTextAsync(info.condExpr);
            let spec = null;
            try {
                spec = parseForSpecAndEvaluateCount(countResolved.text, lineNum);
            } finally {
                cleanupAsyncTempKeys(countResolved.tempKeys);
            }
            lineOutput += flushFunctionOutput('');
            if (spec.count <= 0) {
                delete state.forStates[lineIdx];
                return {
                    output: lineOutput,
                    errors: errors,
                    nextLineIdx: info.block.endLine + 1,
                    nextEvalBranch: false,
                    halted: false,
                    stopped: false
                };
            }
            state.forStates[lineIdx] = {
                current: 1,
                max: spec.count,
                varName: spec.varName
            };
            if (spec.varName) {
                setVar(spec.varName, 1);
            }
            return {
                output: lineOutput,
                errors: errors,
                nextLineIdx: lineIdx + 1,
                nextEvalBranch: false,
                halted: false,
                stopped: false
            };
        }

        if (info.kind === 'while_multi') {
            state.totalSteps++;
            const condResolved = await preResolveUserFunctionsInTextAsync(info.condExpr);
            let condVal = '';
            try {
                condVal = evaluateExpression(condResolved.text);
            } finally {
                cleanupAsyncTempKeys(condResolved.tempKeys);
            }
            lineOutput += flushFunctionOutput('');
            if (!isCasicTruthy(condVal)) {
                return {
                    output: lineOutput,
                    errors: errors,
                    nextLineIdx: info.block.endLine + 1,
                    nextEvalBranch: false,
                    halted: false,
                    stopped: false
                };
            }
            return {
                output: lineOutput,
                errors: errors,
                nextLineIdx: lineIdx + 1,
                nextEvalBranch: false,
                halted: false,
                stopped: false
            };
        }

        if (info.kind === 'end') {
            state.totalSteps++;
            const blk = info.block;
            if (!blk) {
                return { output: '', errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
            }
            if (blk.type === 'if' || blk.type === 'else_cond' || blk.type === 'after' || blk.type === 'fun') {
                return { output: '', errors: errors, nextLineIdx: lineIdx + 1, nextEvalBranch: false, halted: false, stopped: false };
            }
            if (blk.type === 'for') {
                const fState = state.forStates[blk.startLine];
                if (fState && fState.current < fState.max) {
                    fState.current += 1;
                    if (fState.varName) {
                        setVar(fState.varName, fState.current);
                    }
                    return {
                        output: '',
                        errors: errors,
                        nextLineIdx: blk.startLine + 1,
                        nextEvalBranch: false,
                        halted: false,
                        stopped: false
                    };
                } else {
                    delete state.forStates[blk.startLine];
                    return {
                        output: '',
                        errors: errors,
                        nextLineIdx: lineIdx + 1,
                        nextEvalBranch: false,
                        halted: false,
                        stopped: false
                    };
                }
            }
            if (blk.type === 'while') {
                return {
                    output: '',
                    errors: errors,
                    nextLineIdx: blk.startLine,
                    nextEvalBranch: false,
                    halted: false,
                    stopped: false
                };
            }
        }

        const statements = splitStatementsByColon(lines[lineIdx]);
        for (let sIdx = 0; sIdx < statements.length; sIdx++) {
            const res = await executeStatementAsync(statements[sIdx], lineNum);
            lineOutput += res.output;
            if (res.error) errors.push(res.error);

            if (res.action) {
                return handleActionTransition(res.action, lineIdx, lineNum, lineOutput, errors, labelMap, cfStructure, lines.length);
            }
        }

        return {
            output: lineOutput,
            errors: errors,
            nextLineIdx: lineIdx + 1,
            nextEvalBranch: false,
            halted: false,
            stopped: false
        };
    } catch (e) {
        errors.push('[Line ' + lineNum + '] 実行エラー: ' + e.message);
        return {
            output: flushFunctionOutput(lineOutput),
            errors: errors,
            nextLineIdx: lineIdx + 1,
            nextEvalBranch: false,
            halted: false,
            stopped: false
        };
    }
}

async function runMainCodeSessionAsync(options) {
    const opts = options || {};
    const lines = getMainCodeLinesArray();
    let totalOutput = '';
    let allErrors = [];

    const labelScan = buildLabelMap(lines, 1);
    const cfStructure = buildControlFlowStructure(lines, 1, true);
    allErrors = allErrors.concat(labelScan.errors, cfStructure.errors);
    const labelMap = labelScan.labels;

    if (typeof opts.startLineIdx === 'number') {
        state.pc = Math.max(0, opts.startLineIdx);
        state.stepEvaluateBranch = false;
        state.isStopped = false;
    }

    const endLineIdx = (typeof opts.endLineIdx === 'number')
        ? opts.endLineIdx
        : (typeof state.runEndLineIdx === 'number' ? state.runEndLineIdx : (lines.length - 1));
    state.runEndLineIdx = endLineIdx;

    const maxSteps = (typeof opts.maxSteps === 'number') ? opts.maxSteps : 100000;
    let stepsExecuted = 0;

    while (state.pc >= 0 && state.pc <= endLineIdx && state.pc < lines.length && ((state.isGameMode && !state.isStepMode) || stepsExecuted < maxSteps)) {
        checkAbort();
        stepsExecuted++;
        
        if (stepsExecuted % 50 === 0) {
            await sleepAsync(0);
        }

        const currentIdx = state.pc;
        const stepRes = await executeLineWithControlFlowAsync(currentIdx, lines, 1, labelMap, cfStructure, state.stepEvaluateBranch);

        totalOutput += stepRes.output;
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

    if (!state.isGameMode && stepsExecuted >= 100000 && maxSteps >= 100000 && state.pc <= endLineIdx && state.pc < lines.length && !state.isStopped) {
        allErrors.push('[Line ' + (state.pc + 1) + '] 実行ステップ数が上限(100000回)を超えたため停止しました（無限ループの可能性があります）');
    }

    return { output: totalOutput, errors: allErrors };
}

async function executeCmdlineGoto(restTrimmed) {
    const lines = getMainCodeLinesArray();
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
    const lines = getMainCodeLinesArray();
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
    const lines = getMainCodeLinesArray();
    if (state.pc < 0 || state.pc >= lines.length) {
        return { output: '', error: null, action: null };
    }
    state.isStopped = false;
    state.isStepMode = false;
    const endIdx = (typeof state.runEndLineIdx === 'number') ? state.runEndLineIdx : (lines.length - 1);
    const res = await runMainCodeSessionAsync({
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
    const lines = getMainCodeLinesArray();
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
    const labelScan = buildLabelMap(lines, startLineOffset);
    const cfStructure = buildControlFlowStructure(lines, startLineOffset, true);
    let allErrors = labelScan.errors.concat(cfStructure.errors);
    const labelMap = labelScan.labels;

    const MAX_LINE_TRANSITIONS = 100000;
    let transitions = 0;
    let lineIdx = 0;
    let evalBranchFlag = false;

    while (lineIdx >= 0 && lineIdx < lines.length) {
        checkAbort();
        transitions++;
        
        if (transitions % 50 === 0) {
            await sleepAsync(0);
        }

        if (!state.isGameMode && transitions > MAX_LINE_TRANSITIONS) {
            const lineNum = startLineOffset + lineIdx;
            allErrors.push('[Line ' + lineNum + '] 実行ステップ数が上限(' + MAX_LINE_TRANSITIONS + '回)を超えたため停止しました（無限ループの可能性があります）');
            break;
        }

        const stepRes = await executeLineWithControlFlowAsync(lineIdx, lines, startLineOffset, labelMap, cfStructure, evalBranchFlag);

        totalOutput += stepRes.output;
        if (stepRes.errors.length > 0) {
            allErrors = allErrors.concat(stepRes.errors);
        }
        if (stepRes.halted || stepRes.stopped) break;

        lineIdx = stepRes.nextLineIdx;
        evalBranchFlag = stepRes.nextEvalBranch;
    }

    return { output: totalOutput, errors: allErrors, warnings: state.warnings.slice() };
}