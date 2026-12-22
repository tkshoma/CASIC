// 元のBrainfuck実行環境と同じネスト深さカラーパレット
const bracketColors = [
    '#4ea8de', // 1重: 青系
    '#40c463', // 2重: 緑系
    '#d48844', // 3重: オレンジ系
    '#d4c428', // 4重: マスタードイエロー
    '#ff77cc', // 5重: ピンク
    '#9999ff', // 6重: 青紫色
    '#00ffff', // 7重: 明るい水色
    '#ffffff'  // 8重: 真っ白
];

const MAIN_OUTPUT_DISPLAY_LIMIT = 20000;
let currentActiveTab = 'code';

const editorUpdateCallbacks = {};

let isExecutionRunning = false;

function notifyEditorAutosave() {
    if (typeof casicStorage !== 'undefined' && typeof casicStorage.notifyProjectChanged === 'function') {
        casicStorage.notifyProjectChanged();
    }
}

function setExecutionUIMode(isRunning) {
    isExecutionRunning = isRunning;
    const mainRunBtn = document.querySelector('.button-cluster-row button:first-child');
    if (isRunning) {
        if (mainRunBtn) {
            mainRunBtn.textContent = '■ 停止';
            mainRunBtn.style.backgroundColor = '#b33939';
        }
    } else {
        if (mainRunBtn) {
            mainRunBtn.textContent = 'RUN';
            mainRunBtn.style.backgroundColor = '';
        }
    }
}

function abortCurrentExecution() {
    if (isExecutionRunning) {
        state.isAborting = true;
    }
}

// ブラウザのネイティブ Undo (Ctrl+Z) 履歴を壊さずに textarea の範囲を置換・挿入するヘルパー
function replaceEditorRangeWithUndo(textarea, start, end, insertStr, newSelStart, newSelEnd, docRef) {
    const doc = docRef || document;
    textarea.focus();
    textarea.setSelectionRange(start, end);
    let ok = false;
    try {
        ok = doc.execCommand('insertText', false, insertStr);
    } catch (e) {
        ok = false;
    }
    if (!ok) {
        const val = textarea.value;
        textarea.value = val.substring(0, start) + insertStr + val.substring(end);
    }
    const finalStart = (typeof newSelStart === 'number') ? newSelStart : (start + insertStr.length);
    const finalEnd = (typeof newSelEnd === 'number') ? newSelEnd : finalStart;
    textarea.setSelectionRange(finalStart, finalEnd);
}

// ==========================================
// 0. 仮想タブ切り替え制御 ＆ Code全画面表示切替
// ==========================================

function switchVirtualTab(tabName) {
    const validTabs = ['code', 'save', 'settings', 'js'];
    if (validTabs.indexOf(tabName) === -1) return;

    if (typeof casicFs !== 'undefined') {
        casicFs.saveActiveEditorContent();
    }

    currentActiveTab = tabName;

    for (let i = 0; i < validTabs.length; i++) {
        const t = validTabs[i];
        const pane = document.getElementById('tab-pane-' + t);
        const btn = document.getElementById('tab-btn-' + t);
        if (pane) {
            if (t === tabName) pane.classList.remove('hidden');
            else pane.classList.add('hidden');
        }
        if (btn) {
            if (t === tabName) btn.classList.add('active');
            else btn.classList.remove('active');
        }
    }

    if (tabName === 'code') {
        syncMainFunctions();
        if (editorUpdateCallbacks['code']) editorUpdateCallbacks['code']();
    } else if (tabName === 'save') {
        if (typeof casicStorage !== 'undefined' && typeof casicStorage.renderSaveTabUI === 'function') {
            casicStorage.renderSaveTabUI();
        }
    } else if (tabName === 'settings') {
        syncSettingsModalInputs();
    } else if (tabName === 'js') {
        if (typeof refreshTranspiledJsUI === 'function') {
            refreshTranspiledJsUI();
        }
    }
}

function toggleCodeFullscreen() {
    const codeCol = document.getElementById('code-column');
    const btn = document.getElementById('btn-code-fullscreen');
    if (!codeCol) return;

    const isFull = codeCol.classList.toggle('code-fullscreen');
    if (btn) {
        btn.textContent = isFull ? '全画面解除' : '全画面';
        btn.style.backgroundColor = isFull ? '#007acc' : '';
        btn.style.color = isFull ? '#ffffff' : '';
    }
    if (editorUpdateCallbacks['code']) {
        editorUpdateCallbacks['code']();
    }
}

// ==========================================
// 1. エディタ設定 & localStorage 保存・復元
// ==========================================
const SETTINGS_STORAGE_KEY = 'casic_editor_settings_v1';

const editorSettings = {
    editorFontSize: 18,
    tabSpaces: 4,
    autoIndent: true,
    autoCloseParen: true,
    autoCloseBracket: true,
    autoCloseQuote: true
};

function applyEditorCssVars() {
    const spaces = Math.max(1, Math.min(16, Number(editorSettings.tabSpaces) || 4));
    const fontSize = Math.max(10, Math.min(48, Number(editorSettings.editorFontSize) || 18));

    document.documentElement.style.setProperty('--tab-size', String(spaces));
    document.documentElement.style.setProperty('--editor-font-size', fontSize + 'px');

    const codeLabel = document.getElementById('code-font-size-label');
    const settingFontInput = document.getElementById('setting-editor-font-size');
    if (codeLabel) codeLabel.textContent = fontSize + 'px';
    if (settingFontInput) settingFontInput.value = String(fontSize);

    if (typeof popupWindows !== 'undefined') {
        Object.keys(popupWindows).forEach(function(k) {
            const w = popupWindows[k];
            if (w && !w.closed && w.document && w.document.documentElement) {
                w.document.documentElement.style.setProperty('--tab-size', String(spaces));
            }
        });
    }

    Object.keys(editorUpdateCallbacks).forEach(function(id) {
        editorUpdateCallbacks[id]();
    });
}

function setEditorFontSize(newSize) {
    const clamped = Math.max(10, Math.min(48, Math.trunc(Number(newSize) || 18)));
    editorSettings.editorFontSize = clamped;
    saveEditorSettings();
}

function changeEditorFontSize(delta) {
    setEditorFontSize((Number(editorSettings.editorFontSize) || 18) + delta);
}

function loadEditorSettings() {
    try {
        const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
                if (typeof parsed.editorFontSize === 'number' && parsed.editorFontSize >= 10 && parsed.editorFontSize <= 48) {
                    editorSettings.editorFontSize = Math.trunc(parsed.editorFontSize);
                }
                if (typeof parsed.tabSpaces === 'number' && parsed.tabSpaces >= 1 && parsed.tabSpaces <= 16) {
                    editorSettings.tabSpaces = Math.trunc(parsed.tabSpaces);
                }
                if (typeof parsed.autoIndent === 'boolean') {
                    editorSettings.autoIndent = parsed.autoIndent;
                }
                if (typeof parsed.autoCloseParen === 'boolean') {
                    editorSettings.autoCloseParen = parsed.autoCloseParen;
                }
                if (typeof parsed.autoCloseBracket === 'boolean') {
                    editorSettings.autoCloseBracket = parsed.autoCloseBracket;
                }
                if (typeof parsed.autoCloseQuote === 'boolean') {
                    editorSettings.autoCloseQuote = parsed.autoCloseQuote;
                }
            }
        }
    } catch (e) {
    }
    applyEditorCssVars();
}

function saveEditorSettings() {
    try {
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(editorSettings));
    } catch (e) {
    }
    applyEditorCssVars();
}

function syncSettingsModalInputs() {
    const fontInput = document.getElementById('setting-editor-font-size');
    const tabInput = document.getElementById('setting-tab-spaces');
    const indentChk = document.getElementById('setting-auto-indent');
    const parenChk = document.getElementById('setting-auto-paren');
    const bracketChk = document.getElementById('setting-auto-bracket');
    const quoteChk = document.getElementById('setting-auto-quote');

    if (fontInput) fontInput.value = String(editorSettings.editorFontSize);
    if (tabInput) tabInput.value = String(editorSettings.tabSpaces);
    if (indentChk) indentChk.checked = editorSettings.autoIndent;
    if (parenChk) parenChk.checked = editorSettings.autoCloseParen;
    if (bracketChk) bracketChk.checked = editorSettings.autoCloseBracket;
    if (quoteChk) quoteChk.checked = editorSettings.autoCloseQuote;
}

function initSettingsModalEvents() {
    const fontInput = document.getElementById('setting-editor-font-size');
    const tabInput = document.getElementById('setting-tab-spaces');
    const indentChk = document.getElementById('setting-auto-indent');
    const parenChk = document.getElementById('setting-auto-paren');
    const bracketChk = document.getElementById('setting-auto-bracket');
    const quoteChk = document.getElementById('setting-auto-quote');

    if (fontInput) {
        fontInput.addEventListener('change', function() {
            const val = Math.max(10, Math.min(48, Math.trunc(Number(fontInput.value) || 18)));
            editorSettings.editorFontSize = val;
            fontInput.value = String(val);
            saveEditorSettings();
        });
    }
    if (tabInput) {
        tabInput.addEventListener('change', function() {
            const val = Math.max(1, Math.min(16, Math.trunc(Number(tabInput.value) || 4)));
            editorSettings.tabSpaces = val;
            tabInput.value = String(val);
            saveEditorSettings();
        });
    }
    if (indentChk) {
        indentChk.addEventListener('change', function() {
            editorSettings.autoIndent = indentChk.checked;
            saveEditorSettings();
        });
    }
    if (parenChk) {
        parenChk.addEventListener('change', function() {
            editorSettings.autoCloseParen = parenChk.checked;
            saveEditorSettings();
        });
    }
    if (bracketChk) {
        bracketChk.addEventListener('change', function() {
            editorSettings.autoCloseBracket = bracketChk.checked;
            saveEditorSettings();
        });
    }
    if (quoteChk) {
        quoteChk.addEventListener('change', function() {
            editorSettings.autoCloseQuote = quoteChk.checked;
            saveEditorSettings();
        });
    }
}

function openSettingsModal() {
    switchVirtualTab('settings');
}

function closeSettingsModal() {
    switchVirtualTab('code');
}

// ==========================================
// 1.5 検索・置換バー ＆ 同一文字列ハイライト機能
// ==========================================

function toggleReplaceBar(editorId) {
    const bar = document.getElementById(editorId + '-replace-bar');
    if (!bar) return;
    const isHidden = bar.classList.contains('hidden');
    if (isHidden) {
        openReplaceBar(editorId);
    } else {
        closeReplaceBar(editorId);
    }
}

function openReplaceBar(editorId) {
    const bar = document.getElementById(editorId + '-replace-bar');
    const findInput = document.getElementById(editorId + '-find-input');
    const textarea = document.getElementById(editorId);
    if (!bar || !findInput || !textarea) return;

    bar.classList.remove('hidden');

    if (textarea.selectionStart !== textarea.selectionEnd) {
        const sel = textarea.value.slice(textarea.selectionStart, textarea.selectionEnd);
        if (sel.indexOf('\n') === -1 && sel.length > 0) {
            findInput.value = sel;
        }
    }

    onFindInputChanged(editorId);
    findInput.focus();
    findInput.select();
}

function closeReplaceBar(editorId) {
    const bar = document.getElementById(editorId + '-replace-bar');
    if (bar) bar.classList.add('hidden');
    if (editorUpdateCallbacks[editorId]) editorUpdateCallbacks[editorId]();
    const textarea = document.getElementById(editorId);
    if (textarea) textarea.focus();
}

function countOccurrencesInText(text, target) {
    if (!target || target.length === 0) return 0;
    let count = 0;
    let pos = 0;
    while (pos <= text.length - target.length) {
        const idx = text.indexOf(target, pos);
        if (idx === -1) break;
        count++;
        pos = idx + target.length;
    }
    return count;
}

function onFindInputChanged(editorId) {
    const textarea = document.getElementById(editorId);
    const findInput = document.getElementById(editorId + '-find-input');
    const countBadge = document.getElementById(editorId + '-find-count');
    if (!textarea || !findInput) return;

    const needle = findInput.value;
    const count = countOccurrencesInText(textarea.value, needle);
    if (countBadge) {
        countBadge.textContent = count + '件';
    }
    if (editorUpdateCallbacks[editorId]) {
        editorUpdateCallbacks[editorId]();
    }
}

function findNextMatch(editorId) {
    const textarea = document.getElementById(editorId);
    const findInput = document.getElementById(editorId + '-find-input');
    if (!textarea || !findInput) return;

    const needle = findInput.value;
    if (!needle) return;

    const text = textarea.value;
    const searchFrom = textarea.selectionEnd;
    let idx = text.indexOf(needle, searchFrom);
    if (idx === -1) {
        idx = text.indexOf(needle, 0);
    }
    if (idx === -1) return;

    textarea.focus();
    textarea.selectionStart = idx;
    textarea.selectionEnd = idx + needle.length;
    if (editorUpdateCallbacks[editorId]) editorUpdateCallbacks[editorId]();
    scrollCaretIntoView(textarea);
}

function replaceSingleMatch(editorId) {
    const textarea = document.getElementById(editorId);
    const findInput = document.getElementById(editorId + '-find-input');
    const replaceInput = document.getElementById(editorId + '-replace-input');
    if (!textarea || !findInput || !replaceInput) return;

    const needle = findInput.value;
    if (!needle) return;
    const replacement = replaceInput.value;
    const text = textarea.value;

    let targetStart = -1;
    if (textarea.selectionStart !== textarea.selectionEnd &&
        text.slice(textarea.selectionStart, textarea.selectionEnd) === needle) {
        targetStart = textarea.selectionStart;
    } else {
        targetStart = text.indexOf(needle, textarea.selectionEnd);
        if (targetStart === -1) {
            targetStart = text.indexOf(needle, 0);
        }
    }

    if (targetStart === -1) return;

    const afterReplacePos = targetStart + replacement.length;
    replaceEditorRangeWithUndo(textarea, targetStart, targetStart + needle.length, replacement, afterReplacePos, afterReplacePos);

    const nextIdx = textarea.value.indexOf(needle, afterReplacePos);
    if (nextIdx !== -1) {
        textarea.setSelectionRange(nextIdx, nextIdx + needle.length);
    }

    if (editorId === 'code') {
        if (typeof casicFs !== 'undefined') casicFs.saveActiveEditorContent();
        notifyEditorAutosave();
    }
    onFindInputChanged(editorId);
    syncMainFunctions();
    if (editorId === 'code' && typeof syncPopupCode === 'function') syncPopupCode();
    scrollCaretIntoView(textarea);
}

function replaceAllMatches(editorId) {
    const textarea = document.getElementById(editorId);
    const findInput = document.getElementById(editorId + '-find-input');
    const replaceInput = document.getElementById(editorId + '-replace-input');
    if (!textarea || !findInput || !replaceInput) return;

    const needle = findInput.value;
    if (!needle) return;
    const replacement = replaceInput.value;
    const text = textarea.value;

    if (text.indexOf(needle) === -1) return;

    const newText = text.split(needle).join(replacement);
    replaceEditorRangeWithUndo(textarea, 0, text.length, newText, newText.length, newText.length);
    if (editorId === 'code') {
        if (typeof casicFs !== 'undefined') casicFs.saveActiveEditorContent();
        notifyEditorAutosave();
    }
    onFindInputChanged(editorId);
    syncMainFunctions();
    if (editorId === 'code' && typeof syncPopupCode === 'function') syncPopupCode();
    scrollCaretIntoView(textarea);
}

function handleReplaceBarKeyDown(e, editorId, mode) {
    if (e.isComposing) return;
    if (e.key === 'Enter') {
        e.preventDefault();
        if (mode === 'find') {
            findNextMatch(editorId);
        } else {
            replaceSingleMatch(editorId);
        }
    } else if (e.key === 'Escape') {
        e.preventDefault();
        closeReplaceBar(editorId);
    }
}

function buildSelectionMatchHighlightHtml(text, targetStr) {
    if (!targetStr || targetStr.length === 0 || targetStr.indexOf('\n') !== -1) {
        return '';
    }
    let result = '';
    let pos = 0;
    const tLen = targetStr.length;

    while (pos < text.length) {
        const idx = text.indexOf(targetStr, pos);
        if (idx === -1) {
            result += escapeHtml(text.slice(pos));
            break;
        }
        result += escapeHtml(text.slice(pos, idx));
        result += '<span class="selection-match-highlight">' + escapeHtml(text.slice(idx, idx + tLen)) + '</span>';
        pos = idx + tLen;
    }
    if (text.endsWith('\n')) result += ' ';
    return result;
}

function getActiveHighlightQueryForEditor(textarea) {
    if (!textarea) return '';
    if (textarea.selectionStart !== textarea.selectionEnd) {
        const sel = textarea.value.slice(textarea.selectionStart, textarea.selectionEnd);
        if (sel.indexOf('\n') === -1 && cleanText(sel) !== '') {
            return sel;
        }
    }
    const bar = document.getElementById(textarea.id + '-replace-bar');
    const findInput = document.getElementById(textarea.id + '-find-input');
    if (bar && !bar.classList.contains('hidden') && findInput && findInput.value !== '') {
        return findInput.value;
    }
    return '';
}

// ==========================================
// 2. 予測変換（サジェスト機能）エンジン（マルチファイル＆名前空間関数対応）
// ==========================================

const suggestState = {
    activeEditor: null,
    isCycling: false,
    isTabHeld: false,
    replaceStart: 0,
    replaceEnd: 0,
    originalPrefix: '',
    candidates: [],
    selectedIndex: -1
};

function getTargetSuggestBar() {
    return document.getElementById('suggest-bar');
}

function resetSuggestCycle() {
    suggestState.isCycling = false;
    suggestState.selectedIndex = -1;
}

function isKnownDictNameSafe(name) {
    const key = stripDictSuffix(name);
    return Object.prototype.hasOwnProperty.call(state.dicts, key);
}

function extractSymbolsFromStatement(stmtRaw, varMap, funcSet, namespacePrefix) {
    const stmt = cleanText(stmtRaw);
    if (!stmt) return;

    if (stmt.length > 4 && stmt.slice(0, 3).toLowerCase() === 'fun' && isSpaceChar(stmt[3])) {
        const parsedFun = parseFunHeader(stmt.slice(4));
        if (!parsedFun.error) {
            const fullKey = namespacePrefix ? (namespacePrefix + '.' + parsedFun.funcNameLower) : parsedFun.funcNameLower;
            funcSet.add(fullKey);
            funcSet.add(parsedFun.funcNameLower);
            parsedFun.params.forEach(function(p) { varMap.set(toCasicKey(p), p); });
            if (parsedFun.inlineCode) {
                extractSymbolsFromStatement(parsedFun.inlineCode, varMap, funcSet, namespacePrefix);
            }
        }
        return;
    }

    const cmdLen = readCommandWordLength(stmt);
    if (cmdLen > 0) {
        const rawCmd = stmt.slice(0, cmdLen).toLowerCase();
        const normCmd = normalizeCommandName(rawCmd);
        const restAfterCmd = cleanText(stmt.slice(cmdLen));

        if (rawCmd === 'for') {
            const paren = extractParenHead(restAfterCmd);
            if (paren) {
                const parts = splitTopLevelComma(paren.inside);
                if (parts.length === 2 && isValidVarIdentifier(parts[0])) {
                    const vName = cleanText(parts[0]);
                    varMap.set(toCasicKey(vName), vName);
                }
                if (paren.after) {
                    extractSymbolsFromStatement(paren.after, varMap, funcSet, namespacePrefix);
                }
                return;
            }
        }

        if (rawCmd === 'if' || rawCmd === 'elseif' || rawCmd === 'while' || rawCmd === 'after' || (rawCmd === 'else' && restAfterCmd.startsWith('('))) {
            const paren = extractParenHead(restAfterCmd);
            if (paren && paren.after) {
                extractSymbolsFromStatement(paren.after, varMap, funcSet, namespacePrefix);
                return;
            }
        }

        if (rawCmd === 'else' && restAfterCmd !== '' && matchAssignmentOp(restAfterCmd) === null) {
            extractSymbolsFromStatement(restAfterCmd, varMap, funcSet, namespacePrefix);
            return;
        }

        if (normCmd === 'watch' && matchAssignmentOp(restAfterCmd) === null && !restAfterCmd.startsWith('[')) {
            const parsedWatch = parseCommandOptionAndTarget(restAfterCmd);
            const watchTargets = splitCommandTargetArgs(parsedWatch.targetStr);
            for (let wIdx = 0; wIdx < watchTargets.length; wIdx++) {
                const vName = cleanText(watchTargets[wIdx]);
                if (isValidVarIdentifier(vName)) {
                    varMap.set(toCasicKey(vName), vName);
                }
            }
            return;
        }

        if (normCmd === 'in' && matchAssignmentOp(restAfterCmd) === null && !restAfterCmd.startsWith('[')) {
            const parsedIn = parseCommandOptionAndTarget(restAfterCmd);
            const inTargets = splitInTargetList(parsedIn.targetStr);
            for (let tIdx = 0; tIdx < inTargets.length; tIdx++) {
                const spec = parseArrayTargetSpec(inTargets[tIdx]);
                if (spec.hasExplicitBrackets && isValidVarIdentifier(spec.name)) {
                    varMap.set(toCasicKey(spec.name) + '[]', spec.name + '[]');
                } else if (isValidVarIdentifier(inTargets[tIdx])) {
                    const vName = cleanText(inTargets[tIdx]);
                    varMap.set(toCasicKey(vName), vName);
                }
            }
            return;
        }

        if ((normCmd === 'charin' || normCmd === 'allin') && matchAssignmentOp(restAfterCmd) === null && !restAfterCmd.startsWith('[')) {
            const parsedChar = parseCommandOptionAndTarget(restAfterCmd);
            const vName = cleanText(parsedChar.targetStr);
            if (isValidVarIdentifier(vName)) {
                varMap.set(toCasicKey(vName), vName);
            }
            return;
        }
    }

    if (isVarStartChar(stmt[0])) {
        let i = 1;
        while (i < stmt.length && isIdentPartChar(stmt[i])) i++;
        const ident = stmt.slice(0, i);
        const keyIdent = toCasicKey(ident);
        if (!COMMAND_KEYWORDS.has(keyIdent)) {
            const rest = cleanText(stmt.slice(i));
            if (rest.startsWith('[]') || (rest.startsWith('[') && !isKnownDictNameSafe(ident))) {
                varMap.set(keyIdent + '[]', ident + '[]');
            } else if (rest.startsWith('{}')) {
                varMap.set(keyIdent + '{}', ident + '{}');
            } else if (matchAssignmentOp(rest) !== null) {
                varMap.set(keyIdent, ident);
            }
        }
    }
}

function collectCodeSymbols() {
    const varMap = new Map();
    const funcSet = new Set();

    try {
        varMap.set('true', 'true');
        varMap.set('false', 'false');
        varMap.set('mouse_x', 'mouse_x');
        varMap.set('mouse_y', 'mouse_y');
        varMap.set('mouse_wheel', 'mouse_wheel');
        Object.keys(state.vars).forEach(function(k) { varMap.set(toCasicKey(k), k); });
        Object.keys(state.arrays).forEach(function(k) { varMap.set(toCasicKey(k) + '[]', k + '[]'); });
        Object.keys(state.dicts).forEach(function(k) { varMap.set(toCasicKey(k) + '{}', k + '{}'); });
        Object.keys(state.functions).forEach(function(k) { funcSet.add(toCasicKey(k)); });

        const activeFile = (typeof casicFs !== 'undefined') ? casicFs.getActiveCasicFile() : null;
        const activeNs = activeFile ? (activeFile.namespacePrefix || '') : '';

        if (typeof casicFs !== 'undefined') {
            const allFiles = casicFs.getAllCasicFiles();
            for (let fIdx = 0; fIdx < allFiles.length; fIdx++) {
                const fileObj = allFiles[fIdx];
                const ns = fileObj.namespacePrefix || '';
                const lines = String(fileObj.content || '').split('\n');
                for (let lIdx = 0; lIdx < lines.length; lIdx++) {
                    const stmts = splitStatementsByColon(lines[lIdx]);
                    for (let sIdx = 0; sIdx < stmts.length; sIdx++) {
                        extractSymbolsFromStatement(stmts[sIdx], varMap, funcSet, ns === activeNs ? '' : ns);
                    }
                }
            }
        }

        const subIds = ['sub-code1', 'sub-code2'];
        for (let eIdx = 0; eIdx < subIds.length; eIdx++) {
            const el = document.getElementById(subIds[eIdx]);
            if (!el) continue;
            const lines = String(el.value).split('\n');
            for (let lIdx = 0; lIdx < lines.length; lIdx++) {
                const stmts = splitStatementsByColon(lines[lIdx]);
                for (let sIdx = 0; sIdx < stmts.length; sIdx++) {
                    extractSymbolsFromStatement(stmts[sIdx], varMap, funcSet, '');
                }
            }
        }
    } catch (e) {
    }

    return { varMap: varMap, funcSet: funcSet };
}

function analyzeCursorSuggestContext(text, cursorPos) {
    const safePos = Math.max(0, Math.min(text.length, cursorPos));
    const lineStart = (safePos === 0) ? 0 : (text.lastIndexOf('\n', safePos - 1) + 1);
    const lineBeforeCursor = text.slice(lineStart, safePos);

    if (cleanText(lineBeforeCursor) === '') {
        return { hasTextBeforeCursor: false };
    }

    let quoteChar = null;
    let lastColonOutsideParens = -1;
    let parenDepth = 0;
    let bracketDepth = 0;
    let braceDepth = 0;

    for (let i = 0; i < lineBeforeCursor.length; i++) {
        const ch = lineBeforeCursor[i];
        if (ch === '"' || ch === "'") {
            if (quoteChar === null) quoteChar = ch;
            else if (quoteChar === ch) quoteChar = null;
            continue;
        }
        if (quoteChar === null) {
            if (ch === '/' && isSlashStringStartInLine(lineBeforeCursor, i)) {
                if (lineBeforeCursor[i + 1] !== '=' && lineBeforeCursor[i + 1] !== '.') {
                    const slashEnd = findSlashStringEnd(lineBeforeCursor, i);
                    if (slashEnd >= lineBeforeCursor.length) {
                        return { hasTextBeforeCursor: true, inStringOrComment: true };
                    }
                    i = slashEnd - 1;
                    continue;
                }
            }
            if (ch === '#') {
                return { hasTextBeforeCursor: true, inStringOrComment: true };
            }
            if (ch === '(') parenDepth++;
            else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1);
            else if (ch === '[') bracketDepth++;
            else if (ch === ']') bracketDepth = Math.max(0, bracketDepth - 1);
            else if (ch === '{') braceDepth++;
            else if (ch === '}') braceDepth = Math.max(0, braceDepth - 1);
            else if (ch === ':' && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
                if (!isRunCommandAwaitingRangeColon(lineBeforeCursor.slice(0, i))) {
                    lastColonOutsideParens = i;
                }
            }
        }
    }

    if (quoteChar !== null) {
        return { hasTextBeforeCursor: true, inStringOrComment: true };
    }

    let wordStartInLine = lineBeforeCursor.length;
    while (wordStartInLine > 0) {
        const prevCh = lineBeforeCursor[wordStartInLine - 1];
        if (isVarStartChar(prevCh) || isIdentPartChar(prevCh) || isDigitChar(prevCh) || prevCh === '.') {
            wordStartInLine--;
        } else {
            break;
        }
    }
    const prefix = lineBeforeCursor.slice(wordStartInLine);

    if (prefix === '' || isDigitChar(prefix[0]) || prefix === '.') {
        return { hasTextBeforeCursor: true, inStringOrComment: true };
    }

    const stmtStartInLine = (lastColonOutsideParens !== -1) ? (lastColonOutsideParens + 1) : 0;
    const beforeWordInStmt = cleanText(lineBeforeCursor.slice(stmtStartInLine, wordStartInLine));

    let contextType = 'arg';
    if (beforeWordInStmt === '' && parenDepth === 0 && bracketDepth === 0 && braceDepth === 0) {
        contextType = 'cmd';
    } else {
        const ctrlCheck = classifyControlLine(lineBeforeCursor.slice(stmtStartInLine, wordStartInLine));
        if ((ctrlCheck.kind === 'if_multi' || ctrlCheck.kind === 'else_cond_multi' || ctrlCheck.kind === 'for_multi' || ctrlCheck.kind === 'while_multi' || ctrlCheck.kind === 'after_multi' || ctrlCheck.kind === 'elseif' || ctrlCheck.kind === 'else') && ctrlCheck.inlineCode === '') {
            contextType = 'cmd';
        }
    }

    return {
        hasTextBeforeCursor: true,
        inStringOrComment: false,
        contextType: contextType,
        prefix: prefix,
        replaceStart: lineStart + wordStartInLine,
        replaceEnd: safePos
    };
}

function buildSuggestionsList(prefix, contextType) {
    const pKey = toCasicKey(prefix || '');
    if (pKey === '') return [];

    const rawItems = [];
    const symbols = collectCodeSymbols();

    if (contextType === 'cmd') {
        COMMAND_KEYWORDS.forEach(function(cmd) {
            rawItems.push({
                key: cmd.toLowerCase(),
                display: '[c]' + cmd,
                insertText: cmd,
                isFunc: false,
                typeOrder: 1,
                colorClass: 'kind-cyan'
            });
        });

        rawItems.push({
            key: 'var',
            display: '[c]var()',
            insertText: 'var()',
            isFunc: true,
            typeOrder: 1,
            colorClass: 'kind-cyan'
        });

        symbols.funcSet.forEach(function(fn) {
            rawItems.push({
                key: toCasicKey(fn),
                display: '[f]' + fn + '()',
                insertText: fn + '()',
                isFunc: true,
                typeOrder: 2,
                colorClass: 'kind-cyan'
            });
        });

        symbols.varMap.forEach(function(origName, mapKey) {
            if (mapKey === 'true' || mapKey === 'false' || mapKey === 'mouse_x' || mapKey === 'mouse_y' || mapKey === 'mouse_wheel') return;
            const pureKey = mapKey.replace(/\[\]$/, '').replace(/\{\}$/, '');
            if (COMMAND_KEYWORDS.has(pureKey)) return;
            rawItems.push({
                key: pureKey,
                display: '[v]' + origName,
                insertText: origName,
                isFunc: false,
                typeOrder: 3,
                colorClass: 'kind-orange'
            });
        });
    } else {
        const allFuncs = new Set(BUILTIN_FUNCTION_NAMES);
        symbols.funcSet.forEach(function(fn) { allFuncs.add(fn); });

        allFuncs.forEach(function(fn) {
            rawItems.push({
                key: toCasicKey(fn),
                display: '[f]' + fn + '()',
                insertText: fn + '()',
                isFunc: true,
                typeOrder: 1,
                colorClass: 'kind-cyan'
            });
        });

        symbols.varMap.forEach(function(origName, mapKey) {
            const pureKey = mapKey.replace(/\[\]$/, '').replace(/\{\}$/, '');
            rawItems.push({
                key: pureKey,
                display: '[v]' + origName,
                insertText: origName,
                isFunc: false,
                typeOrder: 2,
                colorClass: 'kind-orange'
            });
        });
    }

    const prefixMatches = [];
    const substringMatches = [];

    for (let i = 0; i < rawItems.length; i++) {
        const item = rawItems[i];
        if (item.key.indexOf(pKey) === 0) {
            prefixMatches.push(item);
        } else if (item.key.indexOf(pKey) > 0) {
            substringMatches.push(item);
        }
    }

    function sortCandidates(a, b) {
        if (a.key.length !== b.key.length) return a.key.length - b.key.length;
        if (a.typeOrder !== b.typeOrder) return a.typeOrder - b.typeOrder;
        return a.key < b.key ? -1 : (a.key > b.key ? 1 : 0);
    }

    prefixMatches.sort(sortCandidates);
    substringMatches.sort(sortCandidates);

    return prefixMatches.concat(substringMatches);
}

function renderSuggestBar() {
    const bar = getTargetSuggestBar();
    if (!bar) return;

    const list = suggestState.candidates;
    if (!list || list.length === 0) {
        bar.innerHTML = '<span class="suggest-placeholder">予測変換: 候補なし</span>';
        return;
    }

    let html = '';
    const maxDisplay = Math.min(list.length, 30);
    for (let i = 0; i < maxDisplay; i++) {
        const item = list[i];
        const isSel = (i === suggestState.selectedIndex);
        html += '<div class="suggest-item ' + item.colorClass + (isSel ? ' selected' : '') + '" ' +
                'id="suggest-item-' + i + '" ' +
                'onmousedown="handleSuggestItemMouseDown(event, ' + i + ')">' +
                '<span class="suggest-idx">[' + (i + 1) + ']</span>' +
                '<span>' + escapeHtml(item.display) + '</span>' +
                '</div>';
    }
    bar.innerHTML = html;

    if (suggestState.selectedIndex >= 0 && suggestState.selectedIndex < maxDisplay) {
        const items = bar.querySelectorAll('.suggest-item');
        const selEl = items[suggestState.selectedIndex];
        if (selEl) {
            selEl.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
        }
    }
}

function updateSuggestionsForEditor(textarea) {
    if (!textarea || suggestState.isCycling) return;

    if (textarea.id === 'code' && typeof casicFs !== 'undefined') {
        const actNode = casicFs.getActiveFileNode();
        if (actNode && actNode.assetKind !== 'casic') return;
    }

    suggestState.activeEditor = textarea;
    const bar = getTargetSuggestBar();
    const ctx = analyzeCursorSuggestContext(textarea.value, textarea.selectionStart);

    if (!ctx.hasTextBeforeCursor || ctx.inStringOrComment) {
        suggestState.candidates = [];
        suggestState.selectedIndex = -1;
        if (bar) {
            bar.innerHTML = '<span class="suggest-placeholder">予測変換: 文字を入力すると候補が表示されます (Tabで選択 / Tab+数字で直接指定)</span>';
        }
        return;
    }

    const candidates = buildSuggestionsList(ctx.prefix, ctx.contextType);
    suggestState.replaceStart = ctx.replaceStart;
    suggestState.replaceEnd = ctx.replaceEnd;
    suggestState.originalPrefix = ctx.prefix;
    suggestState.candidates = candidates;
    suggestState.selectedIndex = -1;
    renderSuggestBar();
}

function applySuggestionByIndex(textarea, index, updateEditorCallback) {
    const list = suggestState.candidates;
    if (!list || index < 0 || index >= list.length) return false;

    const item = list[index];
    const val = textarea.value;
    const start = suggestState.replaceStart;
    const end = suggestState.replaceEnd;

    let insertStr = item.insertText;
    const afterText = val.slice(end);

    let placeCursorInsideParen = false;
    if (item.isFunc) {
        if (afterText.startsWith('(')) {
            insertStr = insertStr.slice(0, -2);
        } else {
            placeCursorInsideParen = true;
        }
    }

    const editorBody = textarea.parentElement;
    const savedScrollTop = editorBody ? editorBody.scrollTop : 0;
    const savedScrollLeft = editorBody ? editorBody.scrollLeft : 0;

    const newEnd = start + insertStr.length;
    const caretPos = placeCursorInsideParen ? (newEnd - 1) : newEnd;

    suggestState.replaceEnd = newEnd;
    suggestState.selectedIndex = index;
    suggestState.isCycling = true;

    replaceEditorRangeWithUndo(textarea, start, end, insertStr, caretPos, caretPos);

    suggestState.replaceEnd = newEnd;
    suggestState.selectedIndex = index;
    suggestState.isCycling = true;

    if (textarea.id === 'code') {
        if (typeof casicFs !== 'undefined') casicFs.saveActiveEditorContent();
        notifyEditorAutosave();
    }
    if (typeof updateEditorCallback === 'function') {
        updateEditorCallback();
    }
    if (editorBody) {
        editorBody.scrollTop = savedScrollTop;
        editorBody.scrollLeft = savedScrollLeft;
    }
    if (textarea.id === 'code' && typeof syncPopupCode === 'function') {
        syncPopupCode();
    }
    scrollCaretIntoView(textarea);
    renderSuggestBar();
    return true;
}

function handleSuggestItemMouseDown(e, index) {
    e.preventDefault();
    const textarea = suggestState.activeEditor || document.getElementById('code');
    if (!textarea) return;
    textarea.focus();
    applySuggestionByIndex(textarea, index, editorUpdateCallbacks[textarea.id]);
}

// ==========================================
// 3. シンタックスハイライト・サイズ同期・オートスクロール制御
// ==========================================

function escapeHtml(str) {
    return String(str)
        .split('&').join('&amp;')
        .split('<').join('&lt;')
        .split('>').join('&gt;');
}

function analyzeBlockNestingForHighlight(lines) {
    const lineMeta = new Array(lines.length).fill(null);
    const stack = [];
    let nextGroupId = 1;

    for (let idx = 0; idx < lines.length; idx++) {
        const info = classifyControlLine(lines[idx]);

        if (info.kind === 'if_multi' || info.kind === 'else_cond_multi' || info.kind === 'for_multi' || info.kind === 'while_multi' || info.kind === 'after_multi' || info.kind === 'fun_multi') {
            const depth = stack.length;
            const groupId = nextGroupId++;
            const groupObj = {
                groupId: groupId,
                type: info.kind === 'else_cond_multi' ? 'else_cond' : info.keyword,
                depth: depth,
                hasElse: false,
                lines: [idx]
            };
            stack.push(groupObj);
            lineMeta[idx] = {
                depth: depth,
                unmatched: false,
                groupId: groupId,
                groupRef: groupObj
            };
        } else if (info.kind === 'elseif') {
            const top = stack.length > 0 ? stack[stack.length - 1] : null;
            if (!top || top.type !== 'if' || top.hasElse) {
                lineMeta[idx] = { depth: 0, unmatched: true, groupId: -1, groupRef: null };
            } else {
                top.lines.push(idx);
                lineMeta[idx] = {
                    depth: top.depth,
                    unmatched: false,
                    groupId: top.groupId,
                    groupRef: top
                };
            }
        } else if (info.kind === 'else') {
            const top = stack.length > 0 ? stack[stack.length - 1] : null;
            if (!top || top.type !== 'if' || top.hasElse) {
                lineMeta[idx] = { depth: 0, unmatched: true, groupId: -1, groupRef: null };
            } else {
                top.hasElse = true;
                top.lines.push(idx);
                lineMeta[idx] = {
                    depth: top.depth,
                    unmatched: false,
                    groupId: top.groupId,
                    groupRef: top
                };
            }
        } else if (info.kind === 'end') {
            const top = stack.length > 0 ? stack.pop() : null;
            if (!top) {
                lineMeta[idx] = { depth: 0, unmatched: true, groupId: -1, groupRef: null };
            } else {
                top.lines.push(idx);
                lineMeta[idx] = {
                    depth: top.depth,
                    unmatched: false,
                    groupId: top.groupId,
                    groupRef: top
                };
            }
        }
    }

    return lineMeta;
}

function highlightCasic(text, cursorPos = -1) {
    const lines = String(text).split('\n');
    const blockMetaByLine = analyzeBlockNestingForHighlight(lines);
    const activeFile = (typeof casicFs !== 'undefined') ? casicFs.getActiveCasicFile() : null;
    const activeNs = activeFile ? (activeFile.namespacePrefix || '') : '';

    let activeGroupId = -1;
    if (cursorPos >= 0) {
        let charCount = 0;
        for (let lIdx = 0; lIdx < lines.length; lIdx++) {
            const lineLen = lines[lIdx].length;
            if (cursorPos >= charCount && cursorPos <= charCount + lineLen) {
                const meta = blockMetaByLine[lIdx];
                if (meta && !meta.unmatched && meta.groupId !== -1) {
                    activeGroupId = meta.groupId;
                }
                break;
            }
            charCount += lineLen + 1;
        }
    }

    const highlightedLines = lines.map(function(line, lineIdx) {
        let result = '';
        let i = 0;
        let isExprStart = true;
        let isFirstWordInLine = true;
        let isStmtStart = true;
        const lineMeta = blockMetaByLine[lineIdx];

        while (i < line.length) {
            const ch = line[i];

            if (ch === '"' || ch === "'") {
                const q = ch;
                let end = i + 1;
                while (end < line.length && line[end] !== q) end++;
                const token = line.slice(i, end + 1);
                result += '<span style="color: #ce9178;">' + escapeHtml(token) + '</span>';
                i = end + 1;
                isExprStart = false;
                isFirstWordInLine = false;
                isStmtStart = false;
                continue;
            }

            if (ch === '/' && (isExprStart || isSlashStringStartInLine(line, i))) {
                if (line[i + 1] !== '=' && line[i + 1] !== '.') {
                    const end = findSlashStringEnd(line, i);
                    const token = line.slice(i, end);
                    result += '<span style="color: #ce9178;">' + escapeHtml(token) + '</span>';
                    i = end;
                    isExprStart = false;
                    isFirstWordInLine = false;
                    isStmtStart = false;
                    continue;
                }
            }

            if (ch === '#') {
                const commentToken = line.slice(i);
                result += '<span style="color: #6a9955;">' + escapeHtml(commentToken) + '</span>';
                break;
            }

            if (ch === ':') {
                result += '<span style="color: #d48844; font-weight: bold;">:</span>';
                i++;
                isExprStart = true;
                isFirstWordInLine = false;
                isStmtStart = true;
                continue;
            }

            if (ch === '$') {
                result += '<span style="color: #dcdcaa; font-weight: bold;">$</span>';
                i++;
                isExprStart = false;
                isFirstWordInLine = false;
                isStmtStart = false;
                continue;
            }

            if (ch === '=') {
                result += '<span style="color: #d4d4d4;">=</span>';
                i++;
                isExprStart = true;
                isFirstWordInLine = false;
                isStmtStart = false;
                continue;
            }

            if (ch === '(' || ch === '[' || ch === '{' || ch === ',') {
                result += escapeHtml(ch);
                i++;
                isExprStart = true;
                isFirstWordInLine = false;
                isStmtStart = false;
                continue;
            }

            if (isSpaceChar(ch)) {
                result += escapeHtml(ch);
                i++;
                continue;
            }

            if (isVarStartChar(ch)) {
                const pathLen = (typeof readFunctionPathLength === 'function') ? readFunctionPathLength(line.slice(i)) : 1;
                let end = i + Math.max(1, pathLen);
                const word = line.slice(i, end);
                const lower = toCasicKey(word);

                const restAfterWord = cleanText(line.slice(end));
                const isFollowedByAssign = matchAssignmentOp(restAfterWord) !== null || restAfterWord.startsWith('[') || restAfterWord.startsWith('{');
                const isFollowedByParen = restAfterWord.startsWith('(') || restAfterWord.startsWith('.(');

                const wasStmtStart = isStmtStart;
                isStmtStart = false;

                if (isFirstWordInLine && lineMeta && !isFollowedByAssign) {
                    const isGlow = (activeGroupId !== -1 && lineMeta.groupId === activeGroupId);
                    const glowCSS = isGlow ? ' outline: 1px solid rgba(255,255,255,0.45); background-color: rgba(255,255,255,0.12); border-radius: 2px;' : '';

                    if (lineMeta.unmatched) {
                        result += '<span style="color: #ff4d4d; font-weight: bold; background-color: rgba(255,0,0,0.2);' + glowCSS + '">' + escapeHtml(word) + '</span>';
                    } else {
                        const depthColor = bracketColors[lineMeta.depth % bracketColors.length];
                        result += '<span style="color: ' + depthColor + '; font-weight: bold;' + glowCSS + '">' + escapeHtml(word) + '</span>';
                    }
                    isExprStart = true;
                    isFirstWordInLine = false;
                    i = end;
                    continue;
                }

                isFirstWordInLine = false;

                if (!isFollowedByAssign && COMMAND_KEYWORDS.has(lower) && (!isFollowedByParen || lower === 'if' || lower === 'elseif' || lower === 'else' || lower === 'for' || lower === 'while' || lower === 'after' || lower === 'break' || lower === 'continue' || wasStmtStart)) {
                    result += '<span style="color: #569cd6; font-weight: bold;">' + escapeHtml(word) + '</span>';
                    isExprStart = true;
                } else if (isFollowedByParen && (BUILTIN_FUNCTION_NAMES.has(lower) || resolveUserFunction(lower, activeNs))) {
                    result += '<span style="color: #dcdcaa;">' + escapeHtml(word) + '</span>';
                    isExprStart = true;
                } else if (lower === 'true' || lower === 'false' || lower === 'mouse_x' || lower === 'mouse_y' || lower === 'mouse_wheel' || lower === 'and' || lower === 'xor' || lower === 'or') {
                    result += '<span style="color: #4fc1ff;">' + escapeHtml(word) + '</span>';
                    isExprStart = (lower === 'and' || lower === 'xor' || lower === 'or');
                } else if (word.startsWith('_')) {
                    result += '<span style="color: #4ec9b0;">' + escapeHtml(word) + '</span>';
                    isExprStart = false;
                } else {
                    result += '<span style="color: #9cdcfe;">' + escapeHtml(word) + '</span>';
                    isExprStart = false;
                }
                i = end;
                continue;
            }

            result += escapeHtml(ch);
            isExprStart = false;
            isFirstWordInLine = false;
            isStmtStart = false;
            i++;
        }
        return result;
    });

    let html = highlightedLines.join('\n');
    if (text.endsWith('\n')) html += ' ';
    return html;
}

function syncEditorDimensions(textarea, highlightDiv, matchDiv, gutter, allowScrollBeyondLastLine) {
    const editorBody = textarea.parentElement;
    if (!editorBody) return;

    const computed = window.getComputedStyle(textarea);
    const lineHeight = parseFloat(computed.lineHeight) || 27;
    const padTop = parseFloat(computed.paddingTop) || 15;
    const padBottom = parseFloat(computed.paddingBottom) || 15;

    const lineCount = textarea.value.split('\n').length;
    const viewHeight = editorBody.clientHeight || 300;

    const extraBottom = allowScrollBeyondLastLine ? Math.max(0, viewHeight - lineHeight - padTop) : 0;
    const totalHeight = Math.max(viewHeight, Math.ceil(lineCount * lineHeight + padTop + padBottom + extraBottom));

    highlightDiv.style.width = 'auto';
    const contentWidth = Math.max(editorBody.clientWidth || 0, highlightDiv.scrollWidth);

    textarea.style.height = totalHeight + 'px';
    highlightDiv.style.height = totalHeight + 'px';
    if (matchDiv) matchDiv.style.height = totalHeight + 'px';

    textarea.style.width = contentWidth + 'px';
    highlightDiv.style.width = contentWidth + 'px';
    if (matchDiv) matchDiv.style.width = contentWidth + 'px';

    if (gutter) {
        gutter.style.paddingBottom = (padBottom + extraBottom) + 'px';
        gutter.scrollTop = editorBody.scrollTop;
    }
}

function scrollCaretIntoView(textarea) {
    const editorBody = textarea.parentElement;
    if (!editorBody) return;

    const computed = window.getComputedStyle(textarea);
    const lineHeight = parseFloat(computed.lineHeight) || 27;
    const padTop = parseFloat(computed.paddingTop) || 15;

    const pos = textarea.selectionEnd;
    const textBefore = textarea.value.slice(0, pos);
    const linesBefore = textBefore.split('\n');
    const lineIdx = linesBefore.length - 1;

    const caretTop = padTop + lineIdx * lineHeight;
    const caretBottom = caretTop + lineHeight;

    const viewTop = editorBody.scrollTop;
    const viewHeight = editorBody.clientHeight;
    const viewBottom = viewTop + viewHeight;

    if (caretTop < viewTop + padTop) {
        editorBody.scrollTop = Math.max(0, caretTop - padTop);
    } else if (caretBottom > viewBottom - padTop) {
        editorBody.scrollTop = Math.max(0, caretBottom - viewHeight + padTop);
    }

    const gutter = (textarea.id === 'code') ? document.getElementById('line-numbers') : null;
    if (gutter) {
        gutter.scrollTop = editorBody.scrollTop;
    }
}

function updateLineNumbers() {
    const textarea = document.getElementById('code');
    const gutter = document.getElementById('line-numbers');
    if (!textarea || !gutter) return;
    const lineCount = textarea.value.split('\n').length;
    const activeNode = (typeof casicFs !== 'undefined') ? casicFs.getActiveFileNode() : null;
    const isCasicFile = !activeNode || activeNode.assetKind === 'casic';
    let html = '';
    for (let i = 1; i <= lineCount; i++) {
        const activeClass = (isCasicFile && state.pc === i - 1) ? ' active-line' : '';
        if (isCasicFile) {
            html += '<div class="line-num' + activeClass + '" onclick="runClickedLine(' + (i - 1) + ')" title="' + i + '行目だけを実行">' + i + '</div>';
        } else {
            html += '<div class="line-num">' + i + '</div>';
        }
    }
    gutter.innerHTML = html;
}

function updateCodeStats() {
    const textarea = document.getElementById('code');
    const stats = document.getElementById('code-stats');
    if (textarea && stats) {
        const lines = textarea.value.split('\n').length;
        stats.innerText = 'Lines: ' + lines + ' | Length: ' + textarea.value.length + ' | Pos: ' + textarea.selectionStart;
    }
}

function shouldAddExtraBlockIndent(lineBeforeCursor, lineAfterCursor) {
    const afterUncommented = cleanText(stripLineComment(lineAfterCursor));
    if (afterUncommented !== '') return false;

    const info = classifyControlLine(lineBeforeCursor);
    if (info.kind === 'if_multi' || info.kind === 'else_cond_multi' || info.kind === 'for_multi' || info.kind === 'while_multi' || info.kind === 'after_multi' || info.kind === 'fun_multi') {
        return true;
    }
    if ((info.kind === 'elseif' || info.kind === 'else') && (!info.inlineCode || info.inlineCode === '')) {
        return true;
    }
    return false;
}

function setupEditor(id, isMain = false) {
    const textarea = document.getElementById(id);
    const highlightDiv = document.getElementById(id + '-highlight');
    const matchDiv = document.getElementById(id + '-match-highlight');
    const gutter = isMain ? document.getElementById('line-numbers') : null;
    const editorBody = textarea ? textarea.parentElement : null;
    const allowScrollBeyond = isMain;

    if (!textarea || !highlightDiv || !editorBody) return;

    const update = function() {
        let isPlainText = false;
        if (isMain && typeof casicFs !== 'undefined') {
            const actNode = casicFs.getActiveFileNode();
            if (actNode && actNode.assetKind !== 'casic') {
                isPlainText = true;
            }
        }

        if (isPlainText) {
            highlightDiv.innerHTML = escapeHtml(textarea.value) + (textarea.value.endsWith('\n') ? ' ' : '');
        } else {
            highlightDiv.innerHTML = highlightCasic(textarea.value, textarea.selectionStart);
        }

        if (matchDiv) {
            const query = getActiveHighlightQueryForEditor(textarea);
            matchDiv.innerHTML = buildSelectionMatchHighlightHtml(textarea.value, query);
        }
        if (isMain) {
            updateLineNumbers();
            updateCodeStats();
        }
        syncEditorDimensions(textarea, highlightDiv, matchDiv, gutter, allowScrollBeyond);
    };

    editorUpdateCallbacks[id] = update;

    function applyValueEditAndScroll(mutateFn) {
        const savedTop = editorBody.scrollTop;
        const savedLeft = editorBody.scrollLeft;
        mutateFn();
        if (isMain) {
            if (typeof casicFs !== 'undefined') casicFs.saveActiveEditorContent();
            notifyEditorAutosave();
        }
        update();
        editorBody.scrollTop = savedTop;
        editorBody.scrollLeft = savedLeft;
        if (isMain && typeof syncPopupCode === 'function') {
            syncPopupCode();
        }
        scrollCaretIntoView(textarea);
    }

    textarea.addEventListener('input', function() {
        if (!suggestState.isCycling) {
            resetSuggestCycle();
        }
        if (isMain) {
            if (typeof casicFs !== 'undefined') casicFs.saveActiveEditorContent();
            notifyEditorAutosave();
        }
        update();
        if (isMain && typeof syncPopupCode === 'function') {
            syncPopupCode();
        }
        scrollCaretIntoView(textarea);
        if (!suggestState.isCycling) {
            updateSuggestionsForEditor(textarea);
        }
    });

    textarea.addEventListener('click', function() {
        resetSuggestCycle();
        update();
        updateSuggestionsForEditor(textarea);
    });

    textarea.addEventListener('mouseup', function() {
        update();
    });

    textarea.addEventListener('select', function() {
        update();
    });

    textarea.addEventListener('focus', function() {
        suggestState.activeEditor = textarea;
        update();
        updateSuggestionsForEditor(textarea);
    });

    textarea.addEventListener('keyup', function(e) {
        if (e.key === 'Tab') {
            suggestState.isTabHeld = false;
            return;
        }
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Home' || e.key === 'End' || e.key === 'Shift') {
            resetSuggestCycle();
            update();
            updateSuggestionsForEditor(textarea);
        }
    });

    textarea.addEventListener('blur', function() {
        suggestState.isTabHeld = false;
        resetSuggestCycle();
        update();
    });

    editorBody.addEventListener('scroll', function() {
        if (gutter) gutter.scrollTop = editorBody.scrollTop;
    });

    textarea.addEventListener('keydown', function(e) {
        const greekCh = getGreekCharFromKeyEvent(e);
        if (greekCh !== null) {
            e.preventDefault();
            resetSuggestCycle();
            const self = this;
            applyValueEditAndScroll(function() {
                const start = self.selectionStart;
                const end = self.selectionEnd;
                replaceEditorRangeWithUndo(self, start, end, greekCh, start + greekCh.length, start + greekCh.length);
            });
            updateSuggestionsForEditor(this);
            return;
        }

        if (e.isComposing) return;

        if (e.key === 'Escape' && isMain) {
            const codeCol = document.getElementById('code-column');
            if (codeCol && codeCol.classList.contains('code-fullscreen')) {
                e.preventDefault();
                toggleCodeFullscreen();
                return;
            }
        }

        if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'f' || e.key.toLowerCase() === 'h')) {
            if (isMain) {
                e.preventDefault();
                openReplaceBar(id);
                return;
            }
        }

        if (suggestState.isTabHeld && e.key >= '1' && e.key <= '9') {
            e.preventDefault();
            const numIdx = parseInt(e.key, 10) - 1;
            if (!suggestState.isCycling) {
                updateSuggestionsForEditor(this);
            }
            if (suggestState.candidates.length > numIdx) {
                applySuggestionByIndex(this, numIdx, update);
            }
            return;
        }

        if (e.key === 'Tab') {
            e.preventDefault();
            suggestState.isTabHeld = true;

            if (suggestState.isCycling && suggestState.activeEditor === this && suggestState.candidates.length > 0) {
                if (e.repeat) return;
                const nextIdx = (suggestState.selectedIndex + 1) % suggestState.candidates.length;
                applySuggestionByIndex(this, nextIdx, update);
                return;
            }

            const ctx = analyzeCursorSuggestContext(this.value, this.selectionStart);

            if (!ctx.hasTextBeforeCursor) {
                const spacesCount = Math.max(1, Math.min(16, Number(editorSettings.tabSpaces) || 4));
                const indentSpaces = ' '.repeat(spacesCount);
                const self = this;
                applyValueEditAndScroll(function() {
                    const start = self.selectionStart;
                    const end = self.selectionEnd;
                    replaceEditorRangeWithUndo(self, start, end, indentSpaces, start + indentSpaces.length, start + indentSpaces.length);
                });
                return;
            }

            if (e.repeat) return;
            updateSuggestionsForEditor(this);
            if (suggestState.candidates.length > 0) {
                applySuggestionByIndex(this, 0, update);
            }
            return;
        }

        resetSuggestCycle();

        if (e.key === 'Enter' && editorSettings.autoIndent) {
            e.preventDefault();
            const self = this;
            applyValueEditAndScroll(function() {
                const start = self.selectionStart;
                const end = self.selectionEnd;
                const val = self.value;

                const lineStart = (start === 0) ? 0 : (val.lastIndexOf('\n', start - 1) + 1);
                const nextNewlineIdx = val.indexOf('\n', end);
                const lineEnd = (nextNewlineIdx === -1) ? val.length : nextNewlineIdx;

                let currentIndent = '';
                for (let i = lineStart; i < start; i++) {
                    const ch = val[i];
                    if (ch === ' ' || ch === '\t' || ch === CHAR_FW_SP) {
                        currentIndent += ch;
                    } else {
                        break;
                    }
                }

                const lineBeforeCursor = val.slice(lineStart, start);
                const lineAfterCursor = val.slice(end, lineEnd);
                let extraIndent = '';

                if (shouldAddExtraBlockIndent(lineBeforeCursor, lineAfterCursor)) {
                    const spacesCount = Math.max(1, Math.min(16, Number(editorSettings.tabSpaces) || 4));
                    extraIndent = ' '.repeat(spacesCount);
                }

                const insertText = '\n' + currentIndent + extraIndent;
                replaceEditorRangeWithUndo(self, start, end, insertText, start + insertText.length, start + insertText.length);
            });
            updateSuggestionsForEditor(this);
            return;
        }

        if (e.key === '(' && editorSettings.autoCloseParen) {
            e.preventDefault();
            const self = this;
            applyValueEditAndScroll(function() {
                const start = self.selectionStart;
                const end = self.selectionEnd;
                const selected = self.value.substring(start, end);
                replaceEditorRangeWithUndo(self, start, end, '(' + selected + ')', start + 1, end + 1);
            });
            updateSuggestionsForEditor(this);
            return;
        }

        if (e.key === '[' && editorSettings.autoCloseBracket) {
            e.preventDefault();
            const self = this;
            applyValueEditAndScroll(function() {
                const start = self.selectionStart;
                const end = self.selectionEnd;
                const selected = self.value.substring(start, end);
                replaceEditorRangeWithUndo(self, start, end, '[' + selected + ']', start + 1, end + 1);
            });
            updateSuggestionsForEditor(this);
            return;
        }

        if ((e.key === '"' || e.key === "'") && editorSettings.autoCloseQuote) {
            e.preventDefault();
            const q = e.key;
            const self = this;
            applyValueEditAndScroll(function() {
                const start = self.selectionStart;
                const end = self.selectionEnd;
                const selected = self.value.substring(start, end);
                replaceEditorRangeWithUndo(self, start, end, q + selected + q, start + 1, end + 1);
            });
            updateSuggestionsForEditor(this);
            return;
        }
    });

    update();
}

window.addEventListener('resize', function() {
    Object.keys(editorUpdateCallbacks).forEach(function(id) {
        editorUpdateCallbacks[id]();
    });
});

document.addEventListener('selectionchange', function() {
    const active = document.activeElement;
    if (active && active.tagName === 'TEXTAREA' && editorUpdateCallbacks[active.id]) {
        const matchDiv = document.getElementById(active.id + '-match-highlight');
        if (matchDiv) {
            const query = getActiveHighlightQueryForEditor(active);
            matchDiv.innerHTML = buildSelectionMatchHighlightHtml(active.value, query);
        }
    }
});

// ==========================================
// 4. メモリ描画・コマンドラインログ・実行ボタン制御
// ==========================================

function buildMemoryItemsHtml() {
    const varKeys = Object.keys(state.vars);
    const arrKeys = Object.keys(state.arrays);
    const dictKeys = Object.keys(state.dicts);

    if (varKeys.length === 0 && arrKeys.length === 0 && dictKeys.length === 0) {
        return '<div class="memory-empty">メモリは空です</div>';
    }

    let html = '';
    for (const k of varKeys) {
        const val = state.vars[k];
        const isActive = state.lastModified && state.lastModified.kind === 'var' && state.lastModified.key === k;
        html += '<div class="memory-cell' + (isActive ? ' active' : '') + '">' +
                '<span class="cell-name">' + escapeHtml(k) + '</span>' +
                '<span class="cell-value" title="' + escapeHtml(val) + '">"' + escapeHtml(val) + '"</span>' +
                '</div>';
    }

    for (const k of arrKeys) {
        const arr = state.arrays[k];
        const isActive = state.lastModified && state.lastModified.kind === 'arr' && state.lastModified.key === k;
        html += '<div class="memory-array-box' + (isActive ? ' active' : '') + '">' +
                '<div class="memory-array-header">' +
                    '<span class="cell-name">' + escapeHtml(k) + '[]</span>' +
                    '<span class="array-len-badge">Len: ' + arr.length + '</span>' +
                '</div>' +
                '<div class="memory-array-list">';

        if (arr.length === 0) {
            html += '<div style="color:#666; font-size:11px; text-align:center; padding:8px 0;">(空配列)</div>';
        } else {
            for (let i = 0; i < arr.length; i++) {
                const elem = arr[i];
                const elemDisp = Array.isArray(elem) ? formatArrayAsCasicString(elem) : ('"' + String(elem) + '"');
                html += '<div class="memory-array-item">' +
                        '<span class="array-item-idx">[' + (i + 1) + ']</span>' +
                        '<span class="array-item-val" title="' + escapeHtml(elemDisp) + '">' + escapeHtml(elemDisp) + '</span>' +
                        '</div>';
            }
        }
        html += '</div></div>';
    }

    for (const k of dictKeys) {
        const dictObj = state.dicts[k];
        const dKeys = Object.keys(dictObj);
        const isActive = state.lastModified && state.lastModified.kind === 'dict' && state.lastModified.key === k;
        html += '<div class="memory-array-box' + (isActive ? ' active' : '') + '">' +
                '<div class="memory-array-header">' +
                    '<span class="cell-name">' + escapeHtml(k) + '{}</span>' +
                    '<span class="array-len-badge">Keys: ' + dKeys.length + '</span>' +
                '</div>' +
                '<div class="memory-array-list">';

        if (dKeys.length === 0) {
            html += '<div style="color:#666; font-size:11px; text-align:center; padding:8px 0;">(空辞書)</div>';
        } else {
            for (let i = 0; i < dKeys.length; i++) {
                const keyName = dKeys[i];
                const val = dictObj[keyName];
                const valDisp = Array.isArray(val) ? formatArrayAsCasicString(val) : (isPlainDictObject(val) ? formatDictAsJsonString(val) : ('"' + String(val) + '"'));
                html += '<div class="memory-array-item">' +
                        '<span class="array-item-idx">["' + escapeHtml(keyName) + '"]</span>' +
                        '<span class="array-item-val" title="' + escapeHtml(valDisp) + '">' + escapeHtml(valDisp) + '</span>' +
                        '</div>';
            }
        }
        html += '</div></div>';
    }

    return html;
}

function renderMemoryUI() {
    const memDiv = document.getElementById('memory');
    const html = buildMemoryItemsHtml();
    if (memDiv) memDiv.innerHTML = html;
    syncPopupMemory();
}

function appendCmdlineMessages(errors, warnings, echoCmd = null) {
    const logDiv = document.getElementById('cmdline-log');
    if (!logDiv) return;

    if (echoCmd !== null && cleanText(echoCmd) !== '') {
        const echoEl = document.createElement('div');
        echoEl.className = 'cmd-echo-text';
        echoEl.textContent = '> ' + echoCmd.split('\n').join(' : ');
        logDiv.appendChild(echoEl);
    }

    if (warnings && warnings.length > 0) {
        for (const w of warnings) {
            const warnDiv = document.createElement('div');
            warnDiv.className = w.indexOf('stop命令により') !== -1 ? 'info-text' : 'warn-text';
            warnDiv.textContent = w;
            logDiv.appendChild(warnDiv);
        }
    }

    if (errors && errors.length > 0) {
        for (const err of errors) {
            const errDiv = document.createElement('div');
            errDiv.className = 'error-text';
            errDiv.textContent = err;
            logDiv.appendChild(errDiv);
        }
    }

    logDiv.scrollTop = logDiv.scrollHeight;
    syncPopupCmdline();
}

function clearCmdlineLog() {
    const logDiv = document.getElementById('cmdline-log');
    if (logDiv) logDiv.innerHTML = '';
    syncPopupCmdline();
}

function renderMainOutputBox() {
    const outDiv = document.getElementById('output');
    if (!outDiv) return;
    const buf = state.outputBuffer || '';
    if (buf.length > MAIN_OUTPUT_DISPLAY_LIMIT) {
        outDiv.textContent = buf.slice(-5000);
    } else {
        outDiv.textContent = buf;
    }
    outDiv.scrollTop = outDiv.scrollHeight;
}

function appendOutputAndErrors(output, errors, isReplace = false, currentLineDisplay = '-', warnings = [], echoCmd = null) {
    if (typeof state.outputBuffer !== 'string' || isReplace) {
        state.outputBuffer = '';
        state.outputTruncateWarned = false;
        if (typeof outputPagination !== 'undefined') {
            outputPagination.currentPage = 1;
        }
    }

    if (output) {
        state.outputBuffer += output;
    }

    renderMainOutputBox();

    const mergedWarnings = Array.isArray(warnings) ? warnings.slice() : [];
    const bufLen = (state.outputBuffer || '').length;
    if (bufLen > MAIN_OUTPUT_DISPLAY_LIMIT && !state.outputTruncateWarned) {
        state.outputTruncateWarned = true;
        mergedWarnings.push(
            '※出力が長いためメイン画面では末尾5,000文字のみ表示しています（全' +
            bufLen.toLocaleString() +
            '文字の確認・コピーは出力の「別窓」を開いてください）'
        );
    }

    appendCmdlineMessages(errors, mergedWarnings, echoCmd);

    const nextLineLabel = (state.pc >= 0 && state.pc < getMainCodeLinesArray(false).length) ? (state.pc + 1) : '-';
    const statsEl = document.getElementById('exec-stats');
    if (statsEl) {
        statsEl.innerText = 'Next: ' + nextLineLabel + ' | InPtr: ' + state.inputPtr + ' | Steps: ' + state.totalSteps;
    }
    renderMemoryUI();
    updateLineNumbers();
    syncPopupOutput();
}

function mergeUniqueErrors(listA, listB) {
    const seen = new Set();
    const out = [];
    const combined = (listA || []).concat(listB || []);
    for (let i = 0; i < combined.length; i++) {
        const msg = combined[i];
        if (!seen.has(msg)) {
            seen.add(msg);
            out.push(msg);
        }
    }
    return out;
}

// プロジェクトツリー内の全 .casic ファイルからユーザー定義関数を収集・検証
function syncMainFunctions() {
    if (typeof casicFs !== 'undefined') {
        casicFs.saveActiveEditorContent();
    }
    state.functions = {};
    let allErrors = [];

    if (typeof casicFs !== 'undefined') {
        const allCasicFiles = casicFs.getAllCasicFiles();
        for (let i = 0; i < allCasicFiles.length; i++) {
            const f = allCasicFiles[i];
            const lines = stripZeroWidthChars(f.content).split('\r\n').join('\n').split('\n');
            const cf = buildControlFlowStructure(lines, 1, true, f.namespacePrefix, f.path);
            if (cf.errors.length > 0) {
                allErrors = allErrors.concat(cf.errors);
            }
        }
    } else {
        const codeEl = document.getElementById('code');
        if (codeEl) {
            const normalized = String(codeEl.value).split('\r\n').join('\n');
            const lines = normalized.split('\n');
            const cf = buildControlFlowStructure(lines, 1, true, '', 'main.casic');
            allErrors = allErrors.concat(cf.errors);
        }
    }

    return allErrors;
}

async function runMainAsync() {
    if (isExecutionRunning) {
        abortCurrentExecution();
        return;
    }
    isExecutionRunning = true;
    setExecutionUIMode(true);

    try {
        resetEngine();
        state.isAborting = false;
        state.isStepMode = false;
        const funcErrs = syncMainFunctions();
        state.execStartTime = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        const entry = getEntryExecutionTarget(false);
        const res = await executeCasicCodeAsync(entry.content, 1, false);
        appendOutputAndErrors(res.output, mergeUniqueErrors(funcErrs, res.errors), false, 'All', res.warnings);
        if (typeof casicCanvas !== 'undefined') casicCanvas.flush();
    } catch (e) {
        appendCmdlineMessages(['実行エラー: ' + e.message], []);
    } finally {
        state.isAborting = false;
        isExecutionRunning = false;
        setExecutionUIMode(false);
    }
}

async function stepMainAsync() {
    if (isExecutionRunning) {
        abortCurrentExecution();
        return;
    }
    isExecutionRunning = true;
    setExecutionUIMode(true);

    try {
        state.isAborting = false;
        state.totalSteps = 0;
        state.asyncTempVars = {};
        state.hasAsyncTempVars = false;
        const funcErrs = syncMainFunctions();
        const lines = getMainCodeLinesArray(true);
        if (state.pc >= lines.length || state.pc < 0) {
            state.pc = 0;
            state.stepEvaluateBranch = false;
        }
        const lineIdx = state.pc;
        state.warnings = [];
        state.isStepMode = true;
        const res = await runMainCodeSessionAsync({
            preferActive: true,
            endLineIdx: lines.length - 1,
            maxSteps: 1
        });
        appendOutputAndErrors(res.output, mergeUniqueErrors(funcErrs, res.errors), false, lineIdx + 1, state.warnings);
        if (typeof casicCanvas !== 'undefined') casicCanvas.flush();
    } catch (e) {
        appendCmdlineMessages(['ステップ実行エラー: ' + e.message], []);
    } finally {
        state.isAborting = false;
        isExecutionRunning = false;
        setExecutionUIMode(false);
    }
}

async function runClickedLineAsync(lineIdx) {
    if (isExecutionRunning) {
        abortCurrentExecution();
        return;
    }
    if (typeof casicFs !== 'undefined') {
        const actNode = casicFs.getActiveFileNode();
        if (actNode && actNode.assetKind !== 'casic') return;
    }
    isExecutionRunning = true;
    setExecutionUIMode(true);

    try {
        state.isAborting = false;
        state.totalSteps = 0;
        state.asyncTempVars = {};
        state.hasAsyncTempVars = false;
        const funcErrs = syncMainFunctions();
        const activeTarget = getEntryExecutionTarget(true);
        const lines = stripZeroWidthChars(activeTarget.content).split('\r\n').join('\n').split('\n');
        if (lineIdx < 0 || lineIdx >= lines.length) {
            return;
        }
        state.pc = lineIdx;
        state.warnings = [];
        const labelScan = buildLabelMap(lines, 1);
        const cfStructure = buildControlFlowStructure(lines, 1, false, activeTarget.namespace, activeTarget.path);
        const res = await executeLineWithControlFlowAsync(lineIdx, lines, 1, labelScan.labels, cfStructure, true, activeTarget.namespace);
        const allErrors = mergeUniqueErrors(funcErrs, labelScan.errors.concat(cfStructure.errors, res.errors));

        if (res.nextLineIdx < lines.length && res.nextLineIdx !== lineIdx + 1) {
            state.pc = res.nextLineIdx;
            state.stepEvaluateBranch = res.nextEvalBranch;
        }
        appendOutputAndErrors(res.output, allErrors, false, lineIdx + 1, state.warnings);
        if (typeof casicCanvas !== 'undefined') casicCanvas.flush();
    } catch (e) {
        appendCmdlineMessages(['行実行エラー: ' + e.message], []);
    } finally {
        state.isAborting = false;
        isExecutionRunning = false;
        setExecutionUIMode(false);
    }
}

async function runSubAsync(num) {
    if (isExecutionRunning) {
        abortCurrentExecution();
        return;
    }
    isExecutionRunning = true;
    setExecutionUIMode(true);

    try {
        state.isAborting = false;
        state.totalSteps = 0;
        state.asyncTempVars = {};
        state.hasAsyncTempVars = false;
        state.isStepMode = false;
        const funcErrs = syncMainFunctions();
        const subEl = document.getElementById('sub-code' + num);
        if (!subEl) return;
        const code = subEl.value;
        const res = await executeCasicCodeAsync(code, 1, true);
        appendOutputAndErrors(res.output, mergeUniqueErrors(funcErrs, res.errors), false, 'Sub' + num, res.warnings);
        if (typeof casicCanvas !== 'undefined') casicCanvas.flush();
    } catch (e) {
        appendCmdlineMessages(['サブ実行エラー: ' + e.message], []);
    } finally {
        state.isAborting = false;
        isExecutionRunning = false;
        setExecutionUIMode(false);
    }
}

async function executeCommandLineStringAsync(cmdText) {
    const trimmed = cleanText(cmdText);
    if (trimmed === '') return;

    if (isExecutionRunning) {
        abortCurrentExecution();
        return;
    }
    isExecutionRunning = true;
    setExecutionUIMode(true);

    try {
        state.isAborting = false;
        state.totalSteps = 0;
        state.asyncTempVars = {};
        state.hasAsyncTempVars = false;
        state.isStepMode = false;
        const funcErrs = syncMainFunctions();
        const res = await executeCasicCodeAsync(cmdText, 1, true);
        appendOutputAndErrors(res.output, mergeUniqueErrors(funcErrs, res.errors), false, 'Cmd', res.warnings, trimmed);
        if (typeof casicCanvas !== 'undefined') casicCanvas.flush();
    } catch (e) {
        appendCmdlineMessages(['コマンドライン実行エラー: ' + e.message], []);
    } finally {
        state.isAborting = false;
        isExecutionRunning = false;
        setExecutionUIMode(false);
    }
}

function runCommandLineFromMain() {
    const inputEl = document.getElementById('cmdline-input');
    if (!inputEl) return;
    executeCommandLineStringAsync(inputEl.value);
}

function runMain() { runMainAsync(); }
function stepMain() { stepMainAsync(); }
function runClickedLine(idx) { runClickedLineAsync(idx); }
function runSub(num) { runSubAsync(num); }

function setManualMemory() {
    const nameInput = cleanText(document.getElementById('manual-mem-name').value);
    const valInput = cleanText(document.getElementById('manual-mem-val').value);
    if (!nameInput) return;

    try {
        syncMainFunctions();
        const evaluated = evaluateExpression(valInput);
        if (nameInput.endsWith('{}') || isPlainDictObject(evaluated)) {
            const parsed = parseCasicJsonToDict(evaluated);
            setDict(nameInput, parsed.valid ? parsed.dict : {});
        } else if (nameInput.endsWith('[]') || Array.isArray(evaluated)) {
            setArray(nameInput, coerceToArray(evaluated));
        } else {
            setVar(nameInput, evaluated);
        }
        renderMemoryUI();
    } catch (e) {
        appendCmdlineMessages(['[メモリ設定エラー] ' + e.message], []);
    }
}

function clearOutputOnly() {
    state.outputBuffer = '';
    state.outputTruncateWarned = false;
    if (typeof outputPagination !== 'undefined') {
        outputPagination.currentPage = 1;
        outputPagination.totalPages = 1;
    }
    renderMainOutputBox();
    syncPopupOutput();
}

function resetEngine() {
    if (isExecutionRunning) {
        abortCurrentExecution();
    }

    if (typeof casicCanvas !== 'undefined') casicCanvas.reset();
    if (typeof activeAudios !== 'undefined') {
        if (Array.isArray(activeAudios._list)) {
            for (let i = 0; i < activeAudios._list.length; i++) activeAudios._list[i].audio.pause();
            activeAudios._list = [];
        }
        for (const k in activeAudios) {
            if (k !== '_list' && activeAudios[k] && typeof activeAudios[k].pause === 'function') {
                activeAudios[k].pause();
            }
        }
    }
    if (typeof resetKeyTickState === 'function') {
        resetKeyTickState();
    }

    state.vars = {};
    state.arrays = {};
    state.dicts = {};
    state.functions = {};
    state.currentNamespace = '';
    state.callStack = [];
    state.funcOutputBuffer = '';
    state.outputBuffer = '';
    state.outputTruncateWarned = false;
    state.forStates = {};
    state.afterTasks = [];
    state.watchedVars = {};
    state.asyncTempVars = {};
    state.hasAsyncTempVars = false;
    state.deferredErrors = [];
    state.inputPtr = 0;
    state.customInputText = null;
    state.isGameMode = false;
    state.rngSeed = null;
    state.stepEvaluateBranch = false;
    state.isStopped = false;
    state.runEndLineIdx = null;
    state.lastModified = null;
    state.pc = 0;
    state.totalSteps = 0;
    state.warnings = [];

    state.isAborting = false;
    state.isStepMode = false;

    state.execStartTime = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    state.lastTickTime = null;
    state.lastFrameTime = null;

    if (typeof outputPagination !== 'undefined') {
        outputPagination.currentPage = 1;
        outputPagination.totalPages = 1;
    }

    syncMainFunctions();

    renderMainOutputBox();
    const logDiv = document.getElementById('cmdline-log');
    if (logDiv) logDiv.innerHTML = '';
    const statsEl = document.getElementById('exec-stats');
    if (statsEl) statsEl.innerText = 'Next: 1 | InPtr: 0 | Steps: 0';
    renderMemoryUI();
    updateLineNumbers();
    syncPopupOutput();
    syncPopupCmdline();
}

window.onload = function() {
    loadEditorSettings();
    initSettingsModalEvents();

    state.outputBuffer = '';
    state.outputTruncateWarned = false;

    const inputEl = document.getElementById('input-data');
    if (inputEl) {
        inputEl.value = [
            '3',
            '10 20',
            '30 40',
            '50 60'
        ].join('\n');

        inputEl.addEventListener('input', function() {
            syncPopupInput();
            notifyEditorAutosave();
        });
    }

    const cmdInputEl = document.getElementById('cmdline-input');
    if (cmdInputEl) {
        cmdInputEl.addEventListener('keydown', function(e) {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                runCommandLineFromMain();
            }
        });
    }

    document.getElementById('code').value = '';
    document.getElementById('cmdline-input').value = 'cont';

    document.getElementById('sub-code1').value = [
        'for(100000)',
        '    # 途中で「■ 停止」ボタンを押せば止まります',
        '    a += 1',
        'end',
        'out "Count=" & a'
    ].join('\n');

    document.getElementById('sub-code2').value = 'run 1:5';

    setupEditor('code', true);
    for (let i = 1; i <= 2; i++) {
        setupEditor('sub-code' + i, false);
    }

    if (typeof casicFs !== 'undefined') {
        casicFs.initDefaultProject('');
    }
    if (typeof casicStorage !== 'undefined' && typeof casicStorage.init === 'function') {
        casicStorage.init();
    }
    syncMainFunctions();
    renderMemoryUI();
};