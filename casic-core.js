// ==========================================
// 1. 文字・識別子・数値判定ユーティリティ
// ==========================================
const CHAR_CARET = String.fromCharCode(94);    // ^
const CHAR_MUL_U = String.fromCharCode(0xD7);  // ×
const CHAR_DIV_U = String.fromCharCode(0xF7);  // ÷
const CHAR_FW_SP = String.fromCharCode(0x3000); // 全角スペース
const CHAR_BSLASH = String.fromCharCode(92);   // \

function isSpaceChar(ch) {
    if (!ch) return false;
    return ch === ' ' || ch === '\t' || ch === CHAR_FW_SP;
}

function isDefaultDelimChar(ch) {
    if (!ch) return false;
    return isSpaceChar(ch) || ch === '\n';
}

function isAsciiAlpha(ch) {
    if (!ch) return false;
    const c = ch.charCodeAt(0);
    return (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
}

function isDigitChar(ch) {
    if (!ch) return false;
    const c = ch.charCodeAt(0);
    return c >= 48 && c <= 57;
}

function isReservedSymbolChar(ch) {
    if (!ch) return true;
    if (isSpaceChar(ch)) return true;
    const symbols = '+-*/%&|!<>=' + CHAR_CARET + CHAR_MUL_U + CHAR_DIV_U + '~()[]{}:,."' + "'" + '#' + CHAR_BSLASH + '$\r\n';
    return symbols.indexOf(ch) !== -1;
}

function isIdentStartChar(ch) {
    if (!ch) return false;
    if (isDigitChar(ch) || ch === '_' || ch === '$') return false;
    return !isReservedSymbolChar(ch);
}

function isVarStartChar(ch) {
    if (!ch) return false;
    if (ch === '_') return true;
    return isIdentStartChar(ch);
}

function isIdentPartChar(ch) {
    if (!ch) return false;
    if (ch === '$') return false;
    if (ch === '_') return true;
    return !isReservedSymbolChar(ch);
}

function isValidIdentifier(str) {
    if (!str || str.length === 0) return false;
    if (!isIdentStartChar(str[0])) return false;
    for (let i = 1; i < str.length; i++) {
        if (!isIdentPartChar(str[i])) return false;
    }
    return true;
}

function isValidVarIdentifier(str) {
    if (!str || str.length === 0) return false;
    if (str[0] === '_') {
        if (str.length < 2) return false;
        for (let i = 1; i < str.length; i++) {
            if (!isIdentPartChar(str[i])) return false;
        }
        return true;
    }
    return isValidIdentifier(str);
}

function isCanonicalSafeIntString(s) {
    if (typeof s !== 'string') return false;
    const len = s.length;
    if (len === 0 || len > 15) return false;
    if (s === '0') return true;
    let i = 0;
    if (s.charCodeAt(0) === 45) { // '-'
        if (len === 1) return false;
        i = 1;
    }
    const first = s.charCodeAt(i);
    if (first < 49 || first > 57) return false; // '1'..'9'
    for (i++; i < len; i++) {
        const c = s.charCodeAt(i);
        if (c < 48 || c > 57) return false;
    }
    return true;
}

function isIntString(str) {
    if (typeof str === 'number') return Number.isInteger(str);
    if (typeof str !== 'string' || !str) return false;
    let i = 0;
    if (str[0] === '+' || str[0] === '-') i++;
    if (i >= str.length) return false;
    for (; i < str.length; i++) {
        if (!isDigitChar(str[i])) return false;
    }
    return true;
}

function isBigIntString(str) {
    if (typeof str !== 'string' || str.length < 2) return false;
    const last = str[str.length - 1];
    if (last !== 'n' && last !== 'N') return false;
    return isIntString(str.slice(0, -1));
}

function isFloatString(str) {
    if (typeof str === 'number') return Number.isFinite(str) && !Number.isInteger(str);
    if (typeof str !== 'string' || !str) return false;
    let i = 0;
    if (str[0] === '+' || str[0] === '-') i++;
    let dotCount = 0;
    let digitCount = 0;
    for (; i < str.length; i++) {
        if (str[i] === '.') {
            dotCount++;
            if (dotCount > 1) return false;
        } else if (isDigitChar(str[i])) {
            digitCount++;
        } else {
            return false;
        }
    }
    return dotCount === 1 && digitCount >= 1;
}

function isInfinityString(str) {
    if (typeof str === 'number') return !Number.isFinite(str) && !Number.isNaN(str);
    if (!str) return false;
    const lower = cleanText(str).toLowerCase();
    return lower === 'inf' || lower === '+inf' || lower === '-inf' ||
           lower === '∞' || lower === '+∞' || lower === '-∞' ||
           lower === 'infinity' || lower === '+infinity' || lower === '-infinity';
}

function isNumericLiteralString(str) {
    if (typeof str === 'number') return !Number.isNaN(str);
    return isIntString(str) || isBigIntString(str) || isFloatString(str) || isInfinityString(str);
}

// コードや入力データの読み込み時に1回だけゼロ幅スペースを除去する関数
function stripZeroWidthChars(str) {
    return String(str ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '');
}

// ホットパス用: 正規表現や1文字ずつの再構築を行わず、前後の空白トリムのみを高速に行う
function cleanText(str) {
    if (typeof str === 'number') return String(str);
    const s = String(str ?? '');
    const len = s.length;
    if (len === 0) return '';
    let start = 0;
    let end = len;
    while (start < end && isSpaceChar(s[start])) start++;
    while (end > start && isSpaceChar(s[end - 1])) end--;
    return (start === 0 && end === len) ? s : s.slice(start, end);
}

function unescapeCasicString(str) {
    return String(str)
        .split(CHAR_BSLASH + 's').join(' ')
        .split(CHAR_BSLASH + 'n').join('\n')
        .split(CHAR_BSLASH + 't').join('\t')
        .split(CHAR_BSLASH + '"').join('"')
        .split(CHAR_BSLASH + "'").join("'");
}

function xor32(a, b) {
    return (a | b) & ~(a & b);
}

function xorBig(a, b) {
    return (a | b) & ~(a & b);
}

// ==========================================
// 1.5 物理的キーボード・マウス入力のトラッキング (AutoHotkey v2 準拠)
// ==========================================
const MOUSE_KEY_SET = new Set([
    'lbutton', 'rbutton', 'mbutton', 'xbutton1', 'xbutton2',
    'wheelup', 'wheeldown', 'wheelleft', 'wheelright'
]);

const keyInputState = {
    current: new Set(),
    pressedSinceLastTick: new Set(),
    releasedSinceLastTick: new Set(),
    activeWheels: new Set(),
    mouseX: 0,
    mouseY: 0,
    mouseWheel: 0
};

function getCasicKeyName(eKey, eCode) {
    if (eCode === 'ShiftLeft') return 'lshift';
    if (eCode === 'ShiftRight') return 'rshift';
    if (eCode === 'ControlLeft') return 'lctrl';
    if (eCode === 'ControlRight') return 'rctrl';
    if (eCode === 'AltLeft') return 'lalt';
    if (eCode === 'AltRight') return 'ralt';
    if (eCode === 'MetaLeft') return 'lwin';
    if (eCode === 'MetaRight') return 'rwin';

    if (eCode === 'ArrowUp' || eKey === 'ArrowUp') return 'up';
    if (eCode === 'ArrowDown' || eKey === 'ArrowDown') return 'down';
    if (eCode === 'ArrowLeft' || eKey === 'ArrowLeft') return 'left';
    if (eCode === 'ArrowRight' || eKey === 'ArrowRight') return 'right';

    if (eCode && eCode.startsWith('Numpad')) {
        if (eCode === 'NumpadEnter') return 'numpadenter';
        if (eCode === 'NumpadDivide') return 'numpaddiv';
        if (eCode === 'NumpadMultiply') return 'numpadmult';
        if (eCode === 'NumpadAdd') return 'numpadadd';
        if (eCode === 'NumpadSubtract') return 'numpadsub';
        if (eCode === 'NumpadDecimal') {
            return (eKey === 'Delete' || eKey === 'Del') ? 'numpaddel' : 'numpaddot';
        }
        if (eCode.length === 7 && isDigitChar(eCode[6])) {
            if (eKey.length === 1 && isDigitChar(eKey)) {
                return 'numpad' + eCode[6];
            }
            const numOffMap = {
                '0': 'numpadins', '1': 'numpadend', '2': 'numpaddown',
                '3': 'numpadpgdn', '4': 'numpadleft', '5': 'numpadclear',
                '6': 'numpadright', '7': 'numpadhome', '8': 'numpadup', '9': 'numpadpgup'
            };
            return numOffMap[eCode[6]] || ('numpad' + eCode[6]);
        }
    }

    if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(eKey)) {
        return eKey.toLowerCase();
    }

    const lower = eKey.toLowerCase();
    if (lower === ' ' || eCode === 'Space') return 'space';
    if (lower === 'tab') return 'tab';
    if (lower === 'enter') return 'enter';
    if (lower === 'escape' || lower === 'esc') return 'escape';
    if (lower === 'backspace') return 'backspace';
    if (lower === 'delete' || lower === 'del') return 'delete';
    if (lower === 'insert' || lower === 'ins') return 'insert';
    if (lower === 'home') return 'home';
    if (lower === 'end') return 'end';
    if (lower === 'pageup') return 'pgup';
    if (lower === 'pagedown') return 'pgdn';
    if (lower === 'capslock') return 'capslock';
    if (lower === 'scrolllock') return 'scrolllock';
    if (lower === 'numlock') return 'numlock';
    if (lower === 'printscreen') return 'printscreen';
    if (lower === 'pause') return 'pause';
    if (lower === 'contextmenu' || eCode === 'ContextMenu') return 'appskey';

    if (lower === 'shift') return 'lshift';
    if (lower === 'control') return 'lctrl';
    if (lower === 'alt') return 'lalt';
    if (lower === 'meta') return 'lwin';

    if (eKey.length === 1) {
        return lower;
    }
    return lower;
}

function normalizeAhkKeyQuery(rawKey) {
    const q = cleanText(rawKey).toLowerCase();
    const aliasMap = {
        'esc': 'escape',
        'bs': 'backspace',
        'del': 'delete',
        'ins': 'insert',
        'lcontrol': 'lctrl',
        'rcontrol': 'rctrl',
        'control': 'ctrl',
        'left_arrow': 'left',
        'right_arrow': 'right',
        'up_arrow': 'up',
        'down_arrow': 'down',
        'left_shift': 'lshift',
        'right_shift': 'rshift',
        'left_control': 'lctrl',
        'right_control': 'rctrl'
    };
    return Object.prototype.hasOwnProperty.call(aliasMap, q) ? aliasMap[q] : q;
}

function isAhkKeyMatchedInSet(targetSet, rawQuery) {
    const q = normalizeAhkKeyQuery(rawQuery);
    if (!q) return false;
    if (MOUSE_KEY_SET.has(q) && !state.isGameMode) {
        return false;
    }
    if (q === 'shift') return targetSet.has('lshift') || targetSet.has('rshift') || targetSet.has('shift');
    if (q === 'ctrl') return targetSet.has('lctrl') || targetSet.has('rctrl') || targetSet.has('ctrl');
    if (q === 'alt') return targetSet.has('lalt') || targetSet.has('ralt') || targetSet.has('alt');
    if (q === 'win') return targetSet.has('lwin') || targetSet.has('rwin') || targetSet.has('win');
    return targetSet.has(q);
}

function getActiveAhkKeysList() {
    const arr = [];
    keyInputState.current.forEach(function(k) {
        if (MOUSE_KEY_SET.has(k) && !state.isGameMode) return;
        arr.push(k);
    });
    return arr;
}

function getAhkMouseButtonName(buttonCode) {
    if (buttonCode === 0) return 'lbutton';
    if (buttonCode === 1) return 'mbutton';
    if (buttonCode === 2) return 'rbutton';
    if (buttonCode === 3) return 'xbutton1';
    if (buttonCode === 4) return 'xbutton2';
    return null;
}

window.addEventListener('keydown', function(e) {
    if (e.isComposing) return;
    const kName = getCasicKeyName(e.key, e.code);
    if (!keyInputState.current.has(kName)) {
        keyInputState.current.add(kName);
        keyInputState.pressedSinceLastTick.add(kName);
    }
});

window.addEventListener('keyup', function(e) {
    const kName = getCasicKeyName(e.key, e.code);
    if (keyInputState.current.has(kName)) {
        keyInputState.current.delete(kName);
        keyInputState.releasedSinceLastTick.add(kName);
    }
});

window.addEventListener('mousedown', function(e) {
    const btnName = getAhkMouseButtonName(e.button);
    if (btnName && !keyInputState.current.has(btnName)) {
        keyInputState.current.add(btnName);
        keyInputState.pressedSinceLastTick.add(btnName);
    }
});

window.addEventListener('mouseup', function(e) {
    const btnName = getAhkMouseButtonName(e.button);
    if (btnName && keyInputState.current.has(btnName)) {
        keyInputState.current.delete(btnName);
        keyInputState.releasedSinceLastTick.add(btnName);
    }
});

window.addEventListener('wheel', function(e) {
    let wName = null;
    if (e.deltaY < 0) wName = 'wheelup';
    else if (e.deltaY > 0) wName = 'wheeldown';
    else if (e.deltaX < 0) wName = 'wheelleft';
    else if (e.deltaX > 0) wName = 'wheelright';

    if (wName) {
        keyInputState.current.add(wName);
        keyInputState.pressedSinceLastTick.add(wName);
        keyInputState.activeWheels.add(wName);
    }

    if (e.deltaY !== 0) {
        const rawUp = -e.deltaY;
        const step = (Math.abs(rawUp) >= 50) ? Math.round(rawUp / 100) : Math.sign(rawUp);
        keyInputState.mouseWheel += (step !== 0 ? step : Math.sign(rawUp));
    }
}, { passive: true });

function resetKeyTickState() {
    keyInputState.pressedSinceLastTick.clear();
    keyInputState.releasedSinceLastTick.clear();
    keyInputState.mouseWheel = 0;
    if (keyInputState.activeWheels.size > 0) {
        keyInputState.activeWheels.forEach(function(w) {
            keyInputState.current.delete(w);
            keyInputState.releasedSinceLastTick.add(w);
        });
        keyInputState.activeWheels.clear();
    }
}

// ==========================================
// 2. CASIC ランタイム状態・命令/関数定義
// ==========================================
const state = {
    vars: {},
    arrays: {},
    dicts: {},
    functions: {},
    callStack: [],
    funcOutputBuffer: '',
    forStates: {},
    afterTasks: [],
    watchedVars: {},
    asyncTempVars: {},
    inputPtr: 0,
    customInputText: null,
    cachedInputRaw: null,
    cachedInputClean: '',
    isGameMode: false,
    saveStore: {},
    rngSeed: null,
    stepEvaluateBranch: false,
    isStopped: false,
    runEndLineIdx: null,
    lastModified: null,
    pc: 0,
    totalSteps: 0,
    warnings: [],
    isAborting: false,
    isStepMode: false,
    lastTickTime: null,
    lastFrameTime: null
};

const COMMAND_ALIASES = {
    'fin': 'exit',
    'print': 'out',
    'ins': 'push',
    'add': 'push'
};

function normalizeCommandName(cmdLower) {
    return Object.prototype.hasOwnProperty.call(COMMAND_ALIASES, cmdLower) ? COMMAND_ALIASES[cmdLower] : cmdLower;
}

const FUNCTION_ALIASES = {};

function normalizeFunctionName(funcNameLower) {
    return Object.prototype.hasOwnProperty.call(FUNCTION_ALIASES, funcNameLower) ? FUNCTION_ALIASES[funcNameLower] : funcNameLower;
}

const COMMAND_KEYWORDS = new Set([
    'out', 'print', 'put',
    'in', 'charin', 'allin', 'resetin', 'filein',
    'if', 'elseif', 'else', 'end', 'for', 'while', 'after', 'cancel', 'break', 'continue',
    'fin', 'exit',
    'sort', 'dsort', 'rev', 'replace', 'watch',
    'push', 'ins', 'add', 'del', 'clear', 'uniq',
    'seed', 'rename', 'stop', 'return', 'fun', 'wait', 'js',
    'tick', 'frame', 'fetch', 'save', 'game',
    'g_size', 'g_smooth', 'g_clear', 'g_line', 'g_poly', 'g_rect', 'g_circle', 'g_image', 'g_text',
    'a_play', 'a_stop',
    'cont', 'run', 'goto', 'step', 'reset'
]);

const BUILTIN_FUNCTION_NAMES = new Set([
    'check', 'charcheck', 'allcheck',
    'abs', 'not', 'sqrt',
    'round', 'floor', 'ceil', 'trunc',
    'min', 'max', 'sum', 'gcd', 'lcm',
    'base', 'clamp', 'dist', 'fix',
    'sin', 'cos', 'tan', 'atan2', 'dx', 'dy', 'angle',
    'band', 'bor', 'bxor', 'bnot',
    'rand', 'rand.', 'hrand', 'hrand.',
    'hash', 'md5', 'sha256',
    'big', 'num', 'str',
    'chr', 'ord', 'uni',
    'len', 'rev', 'sort', 'dsort',
    'find', 'count', 'replace',
    'split', 'rep', 'trim',
    'upper', 'lower', 'regex', 'if',
    'squeeze', 'between_get', 'between_replace', 'between_list',
    'unescape', 'base64', 'unbase64', 'file', 'at',
    'join', 'grid', 'flat', 'bs', 'uniq',
    'has', 'keys', 'json',
    'g_shape', 'g_image', 'g_text', 'g_color',
    'a_sound',
    'key', 'key_up', 'key_down',
    'fps', 'tps', 'load', 'prev', 'changed'
]);

const ASSIGN_OPS = ['/.=', '+=', '-=', '&=', '*=', '/=', '%=', '='];

// ==========================================
// 3. 変数・配列・辞書のスコープ管理とフォーマット
// ==========================================

// 15桁以下の安全な整数は JS の number 型のまま保持する
function toVarStorage(val) {
    if (typeof val === 'number') {
        return Number.isSafeInteger(val) ? val : formatFloatStorage(val);
    }
    if (typeof val === 'string') {
        return isCanonicalSafeIntString(val) ? Number(val) : val;
    }
    if (Array.isArray(val)) return formatArrayAsCasicString(val);
    if (isPlainDictObject(val)) return formatDictAsJsonString(val);
    return String(val ?? '');
}

function getCurrentCallFrame() {
    return state.callStack.length > 0 ? state.callStack[state.callStack.length - 1] : null;
}

function resolveVarScope(rawName) {
    const key = cleanText(rawName).toLowerCase();
    const frame = getCurrentCallFrame();
    if (key.startsWith('_')) {
        if (!frame) {
            throw new Error('先頭に "_" がついたローカル変数 "' + rawName + '" は関数内でのみ使用できます');
        }
        return { isLocal: true, frame: frame, key: key };
    }
    if (frame && frame.paramSet.has(key)) {
        return { isLocal: true, frame: frame, key: key };
    }
    return { isLocal: false, frame: null, key: key };
}

function getVar(name) {
    const key = cleanText(name).toLowerCase();
    if (Object.prototype.hasOwnProperty.call(state.asyncTempVars, key)) {
        return state.asyncTempVars[key];
    }
    if (key === 'true') return 1;
    if (key === 'false') return 0;
    if (state.isGameMode) {
        if (key === 'mouse_x') return keyInputState.mouseX;
        if (key === 'mouse_y') return keyInputState.mouseY;
        if (key === 'mouse_wheel') return keyInputState.mouseWheel;
    }
    const scope = resolveVarScope(key);
    if (scope.isLocal) {
        return Object.prototype.hasOwnProperty.call(scope.frame.locals, scope.key) ? scope.frame.locals[scope.key] : "";
    }
    return Object.prototype.hasOwnProperty.call(state.vars, scope.key) ? state.vars[scope.key] : "";
}

function setVar(name, val) {
    const key = cleanText(name).toLowerCase();
    if (key === 'true' || key === 'false') return;
    if (state.isGameMode && (key === 'mouse_x' || key === 'mouse_y' || key === 'mouse_wheel')) return;
    const stored = toVarStorage(val);
    const scope = resolveVarScope(key);
    if (scope.isLocal) {
        scope.frame.locals[scope.key] = stored;
        return;
    }
    state.vars[scope.key] = stored;
    state.lastModified = { kind: 'var', key: scope.key };
}

function stripArraySuffix(name) {
    const lower = cleanText(name).toLowerCase();
    return lower.endsWith('[]') ? lower.slice(0, -2) : lower;
}

function stripDictSuffix(name) {
    const lower = cleanText(name).toLowerCase();
    return lower.endsWith('{}') ? lower.slice(0, -2) : lower;
}

function resolveArrayStore(name) {
    const key = stripArraySuffix(name);
    if (key.startsWith('_')) {
        const frame = getCurrentCallFrame();
        if (!frame) {
            throw new Error('先頭に "_" がついたローカル配列 "' + name + '" は関数内でのみ使用できます');
        }
        return { isLocal: true, store: frame.localArrays, dictStore: frame.localDicts, key: key };
    }
    return { isLocal: false, store: state.arrays, dictStore: state.dicts, key: key };
}

function resolveDictStore(name) {
    const key = stripDictSuffix(name);
    if (key.startsWith('_')) {
        const frame = getCurrentCallFrame();
        if (!frame) {
            throw new Error('先頭に "_" がついたローカル辞書 "' + name + '" は関数内でのみ使用できます');
        }
        return { isLocal: true, store: frame.localDicts, arrStore: frame.localArrays, key: key };
    }
    return { isLocal: false, store: state.dicts, arrStore: state.arrays, key: key };
}

function hasArray(name) {
    const info = resolveArrayStore(name);
    return Object.prototype.hasOwnProperty.call(info.store, info.key);
}

function hasDict(name) {
    const info = resolveDictStore(name);
    return Object.prototype.hasOwnProperty.call(info.store, info.key);
}

function getArray(name) {
    const info = resolveArrayStore(name);
    return Object.prototype.hasOwnProperty.call(info.store, info.key) ? info.store[info.key] : [];
}

function cloneArrayDeep(arr) {
    if (!Array.isArray(arr)) return toVarStorage(arr);
    return arr.map(cloneArrayDeep);
}

function setArray(name, arr) {
    const info = resolveArrayStore(name);
    if (Object.prototype.hasOwnProperty.call(info.dictStore, info.key)) {
        throw new Error('名前 "' + info.key + '" は既に辞書として使用されているため、配列名と重複できません');
    }
    info.store[info.key] = cloneArrayDeep(Array.isArray(arr) ? arr : [arr]);
    if (!info.isLocal) {
        state.lastModified = { kind: 'arr', key: info.key };
    }
}

function isPlainDictObject(val) {
    return val !== null && typeof val === 'object' && !Array.isArray(val);
}

function cloneDictDeep(dictObj) {
    const out = {};
    if (!isPlainDictObject(dictObj)) return out;
    const keys = Object.keys(dictObj);
    for (let i = 0; i < keys.length; i++) {
        const k = String(keys[i]);
        const v = dictObj[k];
        if (Array.isArray(v)) out[k] = cloneArrayDeep(v);
        else if (isPlainDictObject(v)) out[k] = cloneDictDeep(v);
        else out[k] = toVarStorage(v);
    }
    return out;
}

function getDict(name) {
    const info = resolveDictStore(name);
    return Object.prototype.hasOwnProperty.call(info.store, info.key) ? info.store[info.key] : null;
}

function setDict(name, dictObj) {
    const info = resolveDictStore(name);
    if (Object.prototype.hasOwnProperty.call(info.arrStore, info.key)) {
        throw new Error('名前 "' + info.key + '" は既に配列として使用されているため、辞書名と重複できません');
    }
    info.store[info.key] = cloneDictDeep(dictObj);
    if (!info.isLocal) {
        state.lastModified = { kind: 'dict', key: info.key };
    }
}

function formatFloatStorage(num) {
    if (num === Infinity) return 'inf';
    if (num === -Infinity) return '-inf';
    if (!Number.isFinite(num)) return String(num);
    if (Math.floor(num) === num) {
        return String(num) + '.0';
    }
    return String(num);
}

function formatDictAsJsonString(dictObj) {
    if (!isPlainDictObject(dictObj)) return "{}";
    const keys = Object.keys(dictObj);
    const pairs = keys.map(function(k) {
        const keyEsc = String(k).split('"').join(CHAR_BSLASH + '"');
        const val = dictObj[k];
        let valStr = '';
        if (typeof val === 'number') {
            valStr = String(val);
        } else if (Array.isArray(val)) {
            valStr = formatArrayAsCasicString(val);
        } else if (isPlainDictObject(val)) {
            valStr = formatDictAsJsonString(val);
        } else {
            const s = String(val);
            if (isNumericLiteralString(s) && !isInfinityString(s)) {
                valStr = toDisplayString(s);
            } else {
                valStr = '"' + s.split('"').join(CHAR_BSLASH + '"') + '"';
            }
        }
        return '"' + keyEsc + '":' + valStr;
    });
    return '{' + pairs.join(',') + '}';
}

function toDisplayString(val) {
    if (typeof val === 'number') {
        return String(val);
    }
    if (typeof val === 'string') {
        if (isBigIntString(val)) return val.slice(0, -1);
        if (isFloatString(val)) {
            const n = Number(val);
            if (Number.isFinite(n) && Math.floor(n) === n) {
                return String(Math.trunc(n));
            }
        }
        return val;
    }
    if (Array.isArray(val)) {
        return val.map(toDisplayString).join(' ');
    }
    if (isPlainDictObject(val)) {
        return formatDictAsJsonString(val);
    }
    return String(val ?? '');
}

function formatArrayAsCasicString(arr) {
    if (!Array.isArray(arr)) {
        if (typeof arr === 'number') return String(arr);
        if (isPlainDictObject(arr)) return formatDictAsJsonString(arr);
        const s = toDisplayString(arr);
        if (isNumericLiteralString(s) && !isInfinityString(s)) return s;
        return '"' + s.split('"').join(CHAR_BSLASH + '"') + '"';
    }
    const parts = arr.map(function(el) {
        if (typeof el === 'number') {
            return String(el);
        }
        if (Array.isArray(el)) {
            return formatArrayAsCasicString(el);
        }
        if (isPlainDictObject(el)) {
            return formatDictAsJsonString(el);
        }
        const s = String(el);
        if (isNumericLiteralString(s) && !isInfinityString(s)) {
            return toDisplayString(s);
        }
        return '"' + s.split('"').join(CHAR_BSLASH + '"') + '"';
    });
    return '[' + parts.join(',') + ']';
}

function normalizeJsonValueRec(v) {
    if (Array.isArray(v)) {
        return v.map(normalizeJsonValueRec);
    }
    if (v !== null && typeof v === 'object') {
        const out = {};
        const keys = Object.keys(v);
        for (let i = 0; i < keys.length; i++) {
            out[String(keys[i])] = normalizeJsonValueRec(v[keys[i]]);
        }
        return out;
    }
    if (typeof v === 'number' && Number.isSafeInteger(v)) return v;
    return toVarStorage(String(v));
}

function parseCasicJsonToDict(rawVal) {
    if (isPlainDictObject(rawVal)) {
        return { dict: cloneDictDeep(rawVal), valid: true };
    }
    const s = cleanText(rawVal);
    if (s === '' || s === '{}') {
        return { dict: {}, valid: true };
    }
    try {
        const parsed = JSON.parse(s);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return { dict: normalizeJsonValueRec(parsed), valid: true };
        }
    } catch (e) {
    }
    return { dict: {}, valid: false };
}

// ==========================================
// 4. 入力データ読み取りヘルパー（キャッシュ＆1回のみゼロ幅除去）
// ==========================================

function getRawInputString() {
    if (typeof state.customInputText === 'string') {
        return state.customInputText;
    }
    const el = document.getElementById('input-data');
    if (!el) return '';
    const rawVal = el.value;
    if (state.cachedInputRaw !== rawVal) {
        state.cachedInputRaw = rawVal;
        state.cachedInputClean = stripZeroWidthChars(rawVal).split('\r\n').join('\n');
    }
    return state.cachedInputClean;
}

function readNextInputToken(customSep, advancePtr) {
    const text = getRawInputString();
    let pos = state.inputPtr;

    if (pos >= text.length) {
        return { token: "", eof: true };
    }

    if (customSep === null || customSep === undefined) {
        while (pos < text.length && isDefaultDelimChar(text[pos])) {
            pos++;
        }
        if (pos >= text.length) {
            if (advancePtr) state.inputPtr = text.length;
            return { token: "", eof: true };
        }
        const start = pos;
        while (pos < text.length && !isDefaultDelimChar(text[pos])) {
            pos++;
        }
        const token = text.slice(start, pos);
        if (advancePtr) {
            state.inputPtr = (pos < text.length) ? (pos + 1) : pos;
        }
        return { token: token, eof: false };
    }

    const sep = String(customSep);
    if (sep === '') {
        const chars = Array.from(text.slice(pos));
        if (chars.length === 0) return { token: "", eof: true };
        const firstChar = chars[0];
        if (advancePtr) state.inputPtr = pos + firstChar.length;
        return { token: firstChar, eof: false };
    }

    const idx = text.indexOf(sep, pos);
    if (idx !== -1) {
        const token = text.slice(pos, idx);
        if (advancePtr) {
            state.inputPtr = idx + sep.length;
        }
        return { token: token, eof: false };
    } else {
        const token = text.slice(pos);
        if (advancePtr) {
            state.inputPtr = text.length;
        }
        return { token: token, eof: false };
    }
}

function readInputChars(nChars, advancePtr) {
    const text = getRawInputString();
    const pos = state.inputPtr;
    if (pos >= text.length || nChars <= 0) {
        return "";
    }
    const restChars = Array.from(text.slice(pos));
    const slicedChars = restChars.slice(0, nChars);
    const resultStr = slicedChars.join('');
    if (advancePtr) {
        state.inputPtr = pos + resultStr.length;
    }
    return resultStr;
}

function readRemainingInput() {
    const text = getRawInputString();
    if (state.inputPtr >= text.length) return "";
    return text.slice(state.inputPtr);
}