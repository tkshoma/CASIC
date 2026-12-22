// ==========================================
// 1. 文字・識別子・数値判定ユーティリティ
// ==========================================
const CHAR_CARET = String.fromCharCode(94);    // ^
const CHAR_MUL_U = String.fromCharCode(0xD7);  // ×
const CHAR_DIV_U = String.fromCharCode(0xF7);  // ÷
const CHAR_FW_SP = String.fromCharCode(0x3000); // 全角スペース
const CHAR_BSLASH = String.fromCharCode(92);   // \

const SURROGATE_PAIR_RE = /[\uD800-\uDFFF]/;
const DEFAULT_INPUT_TOK_RE = /[^\s\u3000]+/g;

// Alt + アルファベット によるギリシャ文字入力テーブル (KeyA 〜 KeyZ)
const GREEK_KEY_MAP = {
    KeyA: { lower: 'α', upper: 'Α' }, // Alpha
    KeyB: { lower: 'β', upper: 'Β' }, // Beta
    KeyC: { lower: 'χ', upper: 'Χ' }, // Chi
    KeyD: { lower: 'δ', upper: 'Δ' }, // Delta
    KeyE: { lower: 'ε', upper: 'Ε' }, // Epsilon
    KeyF: { lower: 'φ', upper: 'Φ' }, // Phi
    KeyG: { lower: 'γ', upper: 'Γ' }, // Gamma
    KeyH: { lower: 'η', upper: 'Η' }, // Eta
    KeyI: { lower: 'ι', upper: 'Ι' }, // Iota
    KeyJ: { lower: 'ϑ', upper: 'Θ' }, // Theta symbol / Theta
    KeyK: { lower: 'κ', upper: 'Κ' }, // Kappa
    KeyL: { lower: 'λ', upper: 'Λ' }, // Lambda
    KeyM: { lower: 'μ', upper: 'Μ' }, // Mu
    KeyN: { lower: 'ν', upper: 'Ν' }, // Nu
    KeyO: { lower: 'ο', upper: 'Ο' }, // Omicron
    KeyP: { lower: 'π', upper: 'Π' }, // Pi
    KeyQ: { lower: 'θ', upper: 'Θ' }, // Theta
    KeyR: { lower: 'ρ', upper: 'Ρ' }, // Rho
    KeyS: { lower: 'σ', upper: 'Σ' }, // Sigma
    KeyT: { lower: 'τ', upper: 'Τ' }, // Tau
    KeyU: { lower: 'υ', upper: 'Υ' }, // Upsilon
    KeyV: { lower: 'ς', upper: 'Σ' }, // Final Sigma / Sigma
    KeyW: { lower: 'ω', upper: 'Ω' }, // Omega
    KeyX: { lower: 'ξ', upper: 'Ξ' }, // Xi
    KeyY: { lower: 'ψ', upper: 'Ψ' }, // Psi
    KeyZ: { lower: 'ζ', upper: 'Ζ' }  // Zeta
};

const greekModifierState = {
    altDown: false,
    shiftDown: false,
    altShiftLatched: false,
    lastLatchTime: 0
};

function updateGreekModifierOnKeyDown(e) {
    if (!e) return;
    const code = e.code || '';
    const key = e.key || '';
    if (key === 'Alt' || code === 'AltLeft' || code === 'AltRight') {
        greekModifierState.altDown = true;
    }
    if (key === 'Shift' || code === 'ShiftLeft' || code === 'ShiftRight') {
        greekModifierState.shiftDown = true;
    }
    const hasAlt = Boolean(e.altKey || greekModifierState.altDown);
    const hasShift = Boolean(e.shiftKey || greekModifierState.shiftDown);
    if (hasAlt && hasShift) {
        greekModifierState.altShiftLatched = true;
        greekModifierState.lastLatchTime = Date.now();
    } else if (!e.altKey && !e.shiftKey && key !== 'Alt' && key !== 'Shift') {
        greekModifierState.altDown = false;
        greekModifierState.shiftDown = false;
        greekModifierState.altShiftLatched = false;
    }
}

function updateGreekModifierOnKeyUp(e) {
    if (!e) return;
    const code = e.code || '';
    const key = e.key || '';
    if (key === 'Alt' || code === 'AltLeft' || code === 'AltRight') {
        greekModifierState.altDown = false;
        if (!e.shiftKey && !greekModifierState.shiftDown) {
            greekModifierState.altShiftLatched = false;
        }
    }
    if (key === 'Shift' || code === 'ShiftLeft' || code === 'ShiftRight') {
        greekModifierState.shiftDown = false;
        if (!e.altKey && !greekModifierState.altDown) {
            greekModifierState.altShiftLatched = false;
        }
    }
    if (!e.altKey && !e.shiftKey && !greekModifierState.altDown && !greekModifierState.shiftDown) {
        greekModifierState.altShiftLatched = false;
    }
}

function resetGreekModifierState() {
    greekModifierState.altDown = false;
    greekModifierState.shiftDown = false;
    greekModifierState.altShiftLatched = false;
}

window.addEventListener('keydown', updateGreekModifierOnKeyDown, true);
window.addEventListener('keyup', updateGreekModifierOnKeyUp, true);
window.addEventListener('blur', resetGreekModifierState);

function getGreekCharFromKeyEvent(e) {
    if (!e || e.ctrlKey || e.metaKey) return null;

    updateGreekModifierOnKeyDown(e);

    const isRecentLatch = greekModifierState.altShiftLatched && (Date.now() - greekModifierState.lastLatchTime < 5000);
    const isAltActive = Boolean(
        e.altKey ||
        greekModifierState.altDown ||
        (isRecentLatch && (e.shiftKey || greekModifierState.shiftDown))
    );

    if (!isAltActive) return null;

    let code = e.code;
    if (!code || !Object.prototype.hasOwnProperty.call(GREEK_KEY_MAP, code)) {
        if (e.key && e.key.length === 1 && isAsciiAlpha(e.key)) {
            code = 'Key' + e.key.toUpperCase();
        } else if (typeof e.keyCode === 'number' && e.keyCode >= 65 && e.keyCode <= 90) {
            code = 'Key' + String.fromCharCode(e.keyCode);
        }
    }

    if (code && Object.prototype.hasOwnProperty.call(GREEK_KEY_MAP, code)) {
        const entry = GREEK_KEY_MAP[code];
        const capsOn = (typeof e.getModifierState === 'function') ? e.getModifierState('CapsLock') : false;
        const isUpper = Boolean(
            e.shiftKey ||
            greekModifierState.shiftDown ||
            isRecentLatch ||
            capsOn ||
            (e.key && e.key.length === 1 && e.key >= 'A' && e.key <= 'Z')
        );
        if (isRecentLatch) {
            greekModifierState.lastLatchTime = Date.now();
        }
        return isUpper ? entry.upper : entry.lower;
    }
    return null;
}

function hasSurrogatePair(str) {
    return SURROGATE_PAIR_RE.test(str);
}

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
    const symbols = '+-*/%&|!<>=' + CHAR_CARET + CHAR_MUL_U + CHAR_DIV_U + '~()[]{}:;,."' + "'" + '#' + CHAR_BSLASH + '$\r\n';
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

function validateDynamicVarName(rawVal) {
    const name = cleanText(toDisplayString(rawVal));
    if (!name || !isValidVarIdentifier(name)) {
        throw new Error('var() に指定された変数名が不正です: "' + name + '"');
    }
    return toCasicKey(name);
}

function isCanonicalSafeIntString(s) {
    if (typeof s !== 'string') return false;
    const len = s.length;
    if (len === 0 || len > 15) return false;
    if (s === '0') return true;
    let i = 0;
    if (s.charCodeAt(0) === 45) {
        if (len === 1) return false;
        i = 1;
    }
    const first = s.charCodeAt(i);
    if (first < 49 || first > 57) return false;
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

function isQuadString(str) {
    if (typeof str !== 'string' || str.length < 2) return false;
    const last = str[str.length - 1];
    if (last !== 'q' && last !== 'Q') return false;
    const body = str.slice(0, -1);
    return isIntString(body) || isFloatString(body);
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
    return isIntString(str) || isBigIntString(str) || isFloatString(str) || isQuadString(str) || isInfinityString(str);
}

function expandScientificNumberStr(s) {
    const m = /^([+-]?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(String(s));
    if (!m) return String(s);
    const sign = m[1] === '-' ? '-' : '';
    const intPart = m[2];
    const decPart = m[3] || '';
    const exp = parseInt(m[4], 10);
    const digits = intPart + decPart;
    const pointPos = intPart.length + exp;
    if (pointPos <= 0) {
        return sign + '0.' + '0'.repeat(-pointPos) + digits;
    }
    if (pointPos >= digits.length) {
        return sign + digits + '0'.repeat(pointPos - digits.length);
    }
    return sign + digits.slice(0, pointPos) + '.' + digits.slice(pointPos);
}

function numToPlainString(n) {
    if (n === Infinity) return 'inf';
    if (n === -Infinity) return '-inf';
    if (!Number.isFinite(n)) return String(n);
    if (Object.is(n, -0) || n === 0) return '0';
    const s = String(n);
    return (s.indexOf('e') !== -1 || s.indexOf('E') !== -1) ? expandScientificNumberStr(s) : s;
}

function stripZeroWidthChars(str) {
    return String(str ?? '').replace(/[\u200B-\u200D\uFEFF]/g, '');
}

function cleanText(str) {
    if (typeof str === 'number') return numToPlainString(str);
    const s = String(str ?? '');
    const len = s.length;
    if (len === 0) return '';
    let start = 0;
    let end = len;
    while (start < end && isSpaceChar(s[start])) start++;
    while (end > start && isSpaceChar(s[end - 1])) end--;
    return (start === 0 && end === len) ? s : s.slice(start, end);
}

// ASCII英大文字(A-Z)のみを高速に小文字化し、ギリシャ文字の大文字・小文字は区別して保持する
function toCasicKey(str) {
    const s = cleanText(str);
    let out = '';
    let lastIdx = 0;
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c >= 65 && c <= 90) {
            out += s.slice(lastIdx, i) + String.fromCharCode(c + 32);
            lastIdx = i + 1;
        }
    }
    return lastIdx === 0 ? s : (out + s.slice(lastIdx));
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

function getCasicUniqKey(v) {
    if (typeof v === 'number') {
        if (Number.isInteger(v)) return 'N:' + (v === 0 ? '0' : numToPlainString(v));
        if (!Number.isFinite(v)) return v < 0 ? 'N:-inf' : 'N:inf';
        return 'N:' + normalizeCasicDecimalString(numToPlainString(v));
    }
    if (Array.isArray(v) || isPlainDictObject(v)) {
        return 'O:' + JSON.stringify(v);
    }
    const s = String(v ?? '');
    if (isNumericLiteralString(s)) {
        const c = cleanText(s);
        if (isInfinityString(c)) return c.startsWith('-') ? 'N:-inf' : 'N:inf';
        return 'N:' + normalizeCasicDecimalString(c);
    }
    return 'S:' + toDisplayString(s);
}

function deduplicateCasicArrayFast(arr) {
    const seen = new Set();
    const out = [];
    for (let i = 0; i < arr.length; i++) {
        const item = arr[i];
        const key = getCasicUniqKey(item);
        if (!seen.has(key)) {
            seen.add(key);
            out.push(item);
        }
    }
    return out;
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
    currentNamespace: '',
    callStack: [],
    funcOutputBuffer: '',
    forStates: {},
    afterTasks: [],
    watchedVars: {},
    asyncTempVars: {},
    hasAsyncTempVars: false,
    deferredErrors: [],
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
    execStartTime: (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now(),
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
    'log', 'log2', 'log10', 'pow',
    'bit', 'comb', 'next_comb', 'band', 'bor', 'bxor', 'bnot',
    'rand', 'rand.', 'hrand', 'hrand.',
    'hash', 'md5', 'sha256',
    'big', 'num', 'str', 'quad',
    'chr', 'ord', 'uni',
    'len', 'rev', 'sort', 'dsort',
    'find', 'count', 'replace',
    'split', 'rep', 'trim',
    'upper', 'lower', 'regex', 'if',
    'squeeze', 'between_get', 'between_replace', 'between_list',
    'unescape', 'base64', 'unbase64', 'file', 'at',
    'join', 'grid', 'flat', 'bs', 'uniq',
    'has', 'keys', 'json',
    'g_shape', 'g_image', 'g_text', 'g_color', 'g_hit',
    'a_sound',
    'key', 'key_up', 'key_down',
    'fps', 'tps', 'time', 'load', 'prev', 'changed', 'var'
]);

const ASSIGN_OPS = ['/.=', '+=', '-=', '&=', '*=', '/=', '%=', '='];

// フォルダ名前空間を考慮したユーザー定義関数の解決
function resolveUserFunction(callNameKey, callerNamespace) {
    const key = toCasicKey(callNameKey);
    if (!key) return null;

    if (key.indexOf('.') !== -1) {
        return Object.prototype.hasOwnProperty.call(state.functions, key) ? state.functions[key] : null;
    }

    const ns = (callerNamespace !== undefined && callerNamespace !== null)
        ? callerNamespace
        : (state.callStack.length > 0 ? (state.callStack[state.callStack.length - 1].namespace || '') : (state.currentNamespace || ''));

    if (ns !== '') {
        const scopedKey = ns + '.' + key;
        if (Object.prototype.hasOwnProperty.call(state.functions, scopedKey)) {
            return state.functions[scopedKey];
        }
    }
    if (Object.prototype.hasOwnProperty.call(state.functions, key)) {
        return state.functions[key];
    }
    return null;
}

// ==========================================
// 3. 変数・配列・辞書のスコープ管理と事前正規化キー高速アクセス
// ==========================================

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
    const key = toCasicKey(rawName);
    const frame = getCurrentCallFrame();
    if (frame && (key.charCodeAt(0) === 95 || frame.paramSet.has(key))) {
        return { isLocal: true, frame: frame, key: key };
    }
    return { isLocal: false, frame: null, key: key };
}

function getVarByKey(key) {
    if (state.hasAsyncTempVars && Object.prototype.hasOwnProperty.call(state.asyncTempVars, key)) {
        return state.asyncTempVars[key];
    }
    if (key === 'true') return 1;
    if (key === 'false') return 0;
    if (state.isGameMode) {
        if (key === 'mouse_x') return keyInputState.mouseX;
        if (key === 'mouse_y') return keyInputState.mouseY;
        if (key === 'mouse_wheel') return keyInputState.mouseWheel;
    }
    const stackLen = state.callStack.length;
    if (stackLen > 0) {
        const frame = state.callStack[stackLen - 1];
        if (key.charCodeAt(0) === 95 || frame.paramSet.has(key)) {
            const val = frame.locals[key];
            return val !== undefined ? val : "";
        }
    }
    const val = state.vars[key];
    return val !== undefined ? val : "";
}

function setVarByKey(key, val) {
    if (key === 'true' || key === 'false') return;
    if (state.isGameMode && (key === 'mouse_x' || key === 'mouse_y' || key === 'mouse_wheel')) return;
    const stored = (typeof val === 'number' && Number.isSafeInteger(val)) ? val : toVarStorage(val);
    const stackLen = state.callStack.length;
    if (stackLen > 0) {
        const frame = state.callStack[stackLen - 1];
        if (key.charCodeAt(0) === 95 || frame.paramSet.has(key)) {
            frame.locals[key] = stored;
            return;
        }
    }
    state.vars[key] = stored;
    state.lastModified = { kind: 'var', key: key };
}

function getVar(name) {
    return getVarByKey(toCasicKey(name));
}

function setVar(name, val) {
    setVarByKey(toCasicKey(name), val);
}

function stripArraySuffix(name) {
    const key = toCasicKey(name);
    return key.endsWith('[]') ? key.slice(0, -2) : key;
}

function stripDictSuffix(name) {
    const key = toCasicKey(name);
    return key.endsWith('{}') ? key.slice(0, -2) : key;
}

function resolveArrayStoreByKey(key) {
    const stackLen = state.callStack.length;
    if (stackLen > 0 && key.charCodeAt(0) === 95) {
        const frame = state.callStack[stackLen - 1];
        return { isLocal: true, store: frame.localArrays, dictStore: frame.localDicts, key: key };
    }
    return { isLocal: false, store: state.arrays, dictStore: state.dicts, key: key };
}

function resolveDictStoreByKey(key) {
    const stackLen = state.callStack.length;
    if (stackLen > 0 && key.charCodeAt(0) === 95) {
        const frame = state.callStack[stackLen - 1];
        return { isLocal: true, store: frame.localDicts, arrStore: frame.localArrays, key: key };
    }
    return { isLocal: false, store: state.dicts, arrStore: state.arrays, key: key };
}

function resolveArrayStore(name) {
    return resolveArrayStoreByKey(stripArraySuffix(name));
}

function resolveDictStore(name) {
    return resolveDictStoreByKey(stripDictSuffix(name));
}

function hasArrayByKey(key) {
    const info = resolveArrayStoreByKey(key);
    return Object.prototype.hasOwnProperty.call(info.store, key);
}

function hasDictByKey(key) {
    const info = resolveDictStoreByKey(key);
    return Object.prototype.hasOwnProperty.call(info.store, key);
}

function getArrayByKey(key) {
    const info = resolveArrayStoreByKey(key);
    return Object.prototype.hasOwnProperty.call(info.store, key) ? info.store[key] : [];
}

function setArrayByKey(key, arr) {
    const info = resolveArrayStoreByKey(key);
    if (Object.prototype.hasOwnProperty.call(info.dictStore, key)) {
        throw new Error('名前 "' + key + '" は既に辞書として使用されているため、配列名と重複できません');
    }
    info.store[key] = cloneArrayDeep(Array.isArray(arr) ? arr : [arr]);
    if (!info.isLocal) {
        state.lastModified = { kind: 'arr', key: key };
    }
}

function getDictByKey(key) {
    const info = resolveDictStoreByKey(key);
    return Object.prototype.hasOwnProperty.call(info.store, key) ? info.store[key] : null;
}

function setDictByKey(key, dictObj) {
    const info = resolveDictStoreByKey(key);
    if (Object.prototype.hasOwnProperty.call(info.arrStore, key)) {
        throw new Error('名前 "' + key + '" は既に配列として使用されているため、辞書名と重複できません');
    }
    info.store[key] = cloneDictDeep(dictObj);
    if (!info.isLocal) {
        state.lastModified = { kind: 'dict', key: key };
    }
}

function hasArray(name) {
    return hasArrayByKey(stripArraySuffix(name));
}

function hasDict(name) {
    return hasDictByKey(stripDictSuffix(name));
}

function getArray(name) {
    return getArrayByKey(stripArraySuffix(name));
}

function cloneArrayDeep(arr) {
    if (!Array.isArray(arr)) return toVarStorage(arr);
    return arr.map(cloneArrayDeep);
}

function setArray(name, arr) {
    setArrayByKey(stripArraySuffix(name), arr);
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
    return getDictByKey(stripDictSuffix(name));
}

function setDict(name, dictObj) {
    setDictByKey(stripDictSuffix(name), dictObj);
}

function formatFloatStorage(num) {
    if (num === Infinity) return 'inf';
    if (num === -Infinity) return '-inf';
    if (!Number.isFinite(num)) return String(num);
    if (Object.is(num, -0) || num === 0) return '0.0';
    const plain = numToPlainString(num);
    return plain.indexOf('.') === -1 ? (plain + '.0') : plain;
}

function formatQuadDisplayString(rawQuad) {
    const body = String(rawQuad).slice(0, -1);
    if (typeof normalizeCasicDecimalString === 'function') {
        return normalizeCasicDecimalString(body);
    }
    return body;
}

function formatDictAsJsonString(dictObj) {
    if (!isPlainDictObject(dictObj)) return "{}";
    const keys = Object.keys(dictObj);
    const pairs = keys.map(function(k) {
        const keyEsc = String(k).split('"').join(CHAR_BSLASH + '"');
        const val = dictObj[k];
        let valStr = '';
        if (typeof val === 'number') {
            valStr = numToPlainString(val);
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
        return Number.isSafeInteger(val) ? String(val) : numToPlainString(val);
    }
    if (typeof val === 'string') {
        if (isBigIntString(val)) return val.slice(0, -1);
        if (isQuadString(val)) return formatQuadDisplayString(val);
        if (isFloatString(val)) {
            const dotIdx = val.indexOf('.');
            const frac = val.slice(dotIdx + 1);
            if (/^0+$/.test(frac)) {
                const intPart = val.slice(0, dotIdx);
                return intPart === '-0' ? '0' : intPart;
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
        if (typeof arr === 'number') return numToPlainString(arr);
        if (isPlainDictObject(arr)) return formatDictAsJsonString(arr);
        const s = toDisplayString(arr);
        if (isNumericLiteralString(s) && !isInfinityString(s)) return s;
        return '"' + s.split('"').join(CHAR_BSLASH + '"') + '"';
    }
    const parts = arr.map(function(el) {
        if (typeof el === 'number') {
            return numToPlainString(el);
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
    return toVarStorage(typeof v === 'number' ? numToPlainString(v) : String(v));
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
// 4. 入力データ読み取りヘルパー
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
    const pos = state.inputPtr;

    if (pos >= text.length) {
        return { token: "", eof: true };
    }

    if (customSep === null || customSep === undefined) {
        DEFAULT_INPUT_TOK_RE.lastIndex = pos;
        const m = DEFAULT_INPUT_TOK_RE.exec(text);
        if (!m) {
            if (advancePtr) state.inputPtr = text.length;
            return { token: "", eof: true };
        }
        if (advancePtr) {
            const endIdx = m.index + m[0].length;
            state.inputPtr = endIdx < text.length ? (endIdx + 1) : text.length;
        }
        return { token: m[0], eof: false };
    }

    const sep = String(customSep);
    if (sep === '') {
        const rem = text.slice(pos);
        const firstChar = hasSurrogatePair(rem) ? Array.from(rem)[0] : rem[0];
        if (!firstChar) return { token: "", eof: true };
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
    const rem = text.slice(pos);
    const resultStr = hasSurrogatePair(rem)
        ? Array.from(rem).slice(0, nChars).join('')
        : rem.slice(0, nChars);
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