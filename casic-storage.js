// ==========================================
// CASIC コード保存・自動保存・履歴・.casic/.casicp 入出力管理 (casic-storage.js)
// ==========================================

const casicStorage = (function() {
    // --- 設定定数（後から変更可能） ---
    const KEY_CURRENT = 'casic_editor_autosave_current';
    const KEY_HISTORY = 'casic_editor_autosave_history';

    const DEBOUNCE_MS = 3000;                        // 最終編集からの自動保存待機時間 (3秒)
    const CURRENT_EXPIRE_DAYS = 10;                  // 最新状態の保持期限 (10日)
    const HISTORY_EXPIRE_DAYS = 7;                   // 過去履歴の保持期限 (7日)
    const HISTORY_MAX_COUNT = 30;                    // 過去履歴の最大保持件数 (30件)
    const HISTORY_AUTO_INTERVAL_MS = 30 * 60 * 1000; // 自動履歴保存の最小間隔 (30分)

    const DAY_MS = 24 * 60 * 60 * 1000;
    const PACKAGE_FORMAT_NAME = 'casicp';
    const PACKAGE_FORMAT_VERSION = 1;

    const REASON_LABELS = {
        auto: '自動',
        before_load: '読込前',
        before_restore: '復元前',
        manual: '手動'
    };

    let debounceTimer = null;
    let suppressChange = false;
    let sessionInitTime = Date.now();
    let lastCurrentSavedAt = null;
    let selectedHistoryId = null;
    let selectedPreviewTab = null; // ファイルパス または '__input__'
    let statusMessage = { text: '', kind: '' }; // kind: '' | 'ok' | 'warn' | 'err'

    // ==========================================
    // 1. 共通ヘルパー
    // ==========================================

    function isQuotaExceededError(err) {
        if (!err) return false;
        return err.name === 'QuotaExceededError' ||
               err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
               err.code === 22 ||
               err.code === 1014;
    }

    function formatDateTime(ts) {
        if (!ts || !Number.isFinite(ts)) return '未保存';
        const d = new Date(ts);
        const y = d.getFullYear();
        const mo = String(d.getMonth() + 1).padStart(2, '0');
        const da = String(d.getDate()).padStart(2, '0');
        const h = String(d.getHours()).padStart(2, '0');
        const mi = String(d.getMinutes()).padStart(2, '0');
        const s = String(d.getSeconds()).padStart(2, '0');
        return y + '/' + mo + '/' + da + ' ' + h + ':' + mi + ':' + s;
    }

    function formatShortTime(ts) {
        if (!ts || !Number.isFinite(ts)) return '未保存';
        const d = new Date(ts);
        const h = String(d.getHours()).padStart(2, '0');
        const mi = String(d.getMinutes()).padStart(2, '0');
        const s = String(d.getSeconds()).padStart(2, '0');
        return h + ':' + mi + ':' + s;
    }

    function getTestInputValue() {
        const el = document.getElementById('input-data');
        return el ? String(el.value || '') : '';
    }

    function setTestInputValue(val) {
        const el = document.getElementById('input-data');
        if (el) {
            el.value = String(val ?? '');
            if (typeof syncPopupInput === 'function') syncPopupInput();
        }
    }

    function captureCurrentSnapshot() {
        const files = (typeof casicFs !== 'undefined' && typeof casicFs.exportCodeSnapshot === 'function')
            ? casicFs.exportCodeSnapshot()
            : [{ path: 'main.casic', content: (document.getElementById('code') ? document.getElementById('code').value : '') }];

        return {
            updatedAt: Date.now(),
            files: files,
            testInput: getTestInputValue()
        };
    }

    function isSameSnapshotContent(snapA, snapB) {
        if (!snapA || !snapB) return false;
        if (String(snapA.testInput ?? '') !== String(snapB.testInput ?? '')) return false;
        const filesA = Array.isArray(snapA.files) ? snapA.files : [];
        const filesB = Array.isArray(snapB.files) ? snapB.files : [];
        if (filesA.length !== filesB.length) return false;
        for (let i = 0; i < filesA.length; i++) {
            if (filesA[i].path !== filesB[i].path || String(filesA[i].content ?? '') !== String(filesB[i].content ?? '')) {
                return false;
            }
        }
        return true;
    }

    function setStatusBanner(text, kind) {
        statusMessage = { text: text || '', kind: kind || '' };
        renderStatusBanner();
    }

    function renderStatusBanner() {
        const banner = document.getElementById('save-warning-banner');
        if (!banner) return;
        if (!statusMessage.text) {
            banner.classList.add('hidden');
            banner.textContent = '';
            banner.className = 'save-banner hidden';
            return;
        }
        banner.className = 'save-banner' + (statusMessage.kind ? (' kind-' + statusMessage.kind) : '');
        banner.textContent = statusMessage.text;
    }

    function updateMiniIndicator() {
        const miniEl = document.getElementById('autosave-mini-indicator');
        if (miniEl) {
            const timePart = lastCurrentSavedAt ? ('自動保存 ' + formatShortTime(lastCurrentSavedAt)) : '自動保存待機';
            miniEl.textContent = timePart + ' (※外部ファイルは自動保存対象外)';
        }
        const labelEl = document.getElementById('save-last-updated-label');
        if (labelEl) {
            labelEl.textContent = lastCurrentSavedAt ? formatDateTime(lastCurrentSavedAt) : 'まだ自動保存されていません';
        }
    }

    // ==========================================
    // 2. LocalStorage 読み書き & 容量超過リカバリ
    // ==========================================

    function loadHistoryRaw() {
        try {
            const raw = localStorage.getItem(KEY_HISTORY);
            if (!raw) return [];
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) return [];
            return parsed.filter(function(item) {
                return item && typeof item === 'object' && Array.isArray(item.files) && typeof item.savedAt === 'number';
            });
        } catch (e) {
            return [];
        }
    }

    function pruneHistoryList(list, nowTs) {
        const cutoff = nowTs - HISTORY_EXPIRE_DAYS * DAY_MS;
        const filtered = list.filter(function(item) {
            return typeof item.savedAt === 'number' && item.savedAt >= cutoff;
        });
        filtered.sort(function(a, b) {
            return b.savedAt - a.savedAt;
        });
        if (filtered.length > HISTORY_MAX_COUNT) {
            filtered.length = HISTORY_MAX_COUNT;
        }
        return filtered;
    }

    function persistHistoryWithRecovery(historyList) {
        const work = pruneHistoryList(historyList.slice(), Date.now());
        while (true) {
            try {
                localStorage.setItem(KEY_HISTORY, JSON.stringify(work));
                return { ok: true, list: work };
            } catch (e) {
                if (!isQuotaExceededError(e)) {
                    setStatusBanner('履歴の保存に失敗しました: ' + e.message, 'warn');
                    return { ok: false, list: work };
                }
                if (work.length <= 1) {
                    // 履歴領域だけ空にして再試行（最新状態は削除しない）
                    try {
                        localStorage.setItem(KEY_HISTORY, '[]');
                    } catch (e2) {}
                    setStatusBanner('ブラウザの保存容量上限に達したため、過去履歴を保存できませんでした（最新状態は保持されています）。不要な履歴を削除するか .casicp で手動保存してください。', 'warn');
                    return { ok: false, list: [] };
                }
                // 最も古い履歴（末尾）を削除して再試行
                work.pop();
            }
        }
    }

    function persistCurrentWithRecovery(currentObj) {
        const serialized = JSON.stringify(currentObj);
        try {
            localStorage.setItem(KEY_CURRENT, serialized);
            lastCurrentSavedAt = currentObj.updatedAt;
            updateMiniIndicator();
            return true;
        } catch (e) {
            if (!isQuotaExceededError(e)) {
                setStatusBanner('自動保存に失敗しました: ' + e.message, 'warn');
                return false;
            }
        }

        // QuotaExceededError 時: 最新状態は削除せず、最も古い履歴から順に削除して再試行
        const history = loadHistoryRaw();
        history.sort(function(a, b) { return b.savedAt - a.savedAt; });

        while (history.length > 0) {
            history.pop(); // 最も古い1件を削除
            try {
                localStorage.setItem(KEY_HISTORY, JSON.stringify(history));
            } catch (eHist) {}

            try {
                localStorage.setItem(KEY_CURRENT, serialized);
                lastCurrentSavedAt = currentObj.updatedAt;
                updateMiniIndicator();
                setStatusBanner('容量上限に達したため古い履歴を削除して最新状態を自動保存しました。', 'warn');
                if (typeof currentActiveTab !== 'undefined' && currentActiveTab === 'save') {
                    renderSaveTabUI();
                }
                return true;
            } catch (eRetry) {
                if (!isQuotaExceededError(eRetry)) {
                    setStatusBanner('自動保存に失敗しました: ' + eRetry.message, 'warn');
                    return false;
                }
            }
        }

        setStatusBanner('ブラウザの保存容量上限に達したため、最新状態を自動保存できませんでした。「保存」タブから手動で .casic / .casicp に書き出してください。', 'err');
        return false;
    }

    // ==========================================
    // 3. 自動保存（最新状態 & 過去履歴）
    // ==========================================

    function addHistorySnapshot(reason, customSnapshot) {
        const snap = customSnapshot || captureCurrentSnapshot();
        const nowTs = Date.now();
        const history = pruneHistoryList(loadHistoryRaw(), nowTs);

        // 直前の履歴と内容が完全に一致する場合はスキップ
        if (history.length > 0 && isSameSnapshotContent(history[0], snap)) {
            return { added: false, skipped: true };
        }

        const entry = {
            id: 'hist_' + nowTs + '_' + Math.random().toString(36).slice(2, 7),
            savedAt: nowTs,
            reason: REASON_LABELS[reason] ? reason : 'manual',
            files: snap.files.map(function(f) { return { path: f.path, content: String(f.content ?? '') }; }),
            testInput: String(snap.testInput ?? '')
        };

        history.unshift(entry);
        const res = persistHistoryWithRecovery(history);
        if (res.ok) {
            selectedHistoryId = entry.id;
            selectedPreviewTab = entry.files.length > 0 ? entry.files[0].path : '__input__';
        }
        if (typeof currentActiveTab !== 'undefined' && currentActiveTab === 'save') {
            renderSaveTabUI();
        }
        return { added: res.ok, skipped: false, entry: entry };
    }

    function saveCurrentNow(allowAutoHistory) {
        if (debounceTimer !== null) {
            clearTimeout(debounceTimer);
            debounceTimer = null;
        }
        const snap = captureCurrentSnapshot();
        const savedOk = persistCurrentWithRecovery(snap);

        if (savedOk && allowAutoHistory) {
            const history = pruneHistoryList(loadHistoryRaw(), snap.updatedAt);
            const lastHistoryTs = history.length > 0 ? history[0].savedAt : sessionInitTime;
            if (snap.updatedAt - lastHistoryTs >= HISTORY_AUTO_INTERVAL_MS) {
                addHistorySnapshot('auto', snap);
            }
        }
        return savedOk;
    }

    function notifyProjectChanged() {
        if (suppressChange) return;
        if (debounceTimer !== null) {
            clearTimeout(debounceTimer);
        }
        debounceTimer = setTimeout(function() {
            debounceTimer = null;
            saveCurrentNow(true);
        }, DEBOUNCE_MS);
    }

    function saveManualHistory() {
        const snap = captureCurrentSnapshot();
        persistCurrentWithRecovery(snap);
        const res = addHistorySnapshot('manual', snap);
        if (res.skipped) {
            setStatusBanner('直前の履歴と内容が完全に一致するため、新規追加をスキップしました。', 'ok');
        } else if (res.added) {
            setStatusBanner('現在のコードとテスト入力を過去履歴へ保存しました。', 'ok');
        }
        renderSaveTabUI();
    }

    function restoreHistoryById(histId) {
        const history = pruneHistoryList(loadHistoryRaw(), Date.now());
        const target = history.find(function(h) { return h.id === histId; });
        if (!target) {
            setStatusBanner('指定された履歴が見つかりませんでした。', 'err');
            return;
        }

        const label = formatDateTime(target.savedAt) + ' (' + (REASON_LABELS[target.reason] || target.reason) + ' / ' + target.files.length + 'ファイル)';
        if (!confirm('履歴「' + label + '」を復元しますか？\n現在のコードは「復元前」として履歴に自動退避されます。')) {
            return;
        }

        // 復元直前に現在の状態を履歴へ1件退避
        addHistorySnapshot('before_restore');

        suppressChange = true;
        try {
            if (typeof casicFs !== 'undefined' && typeof casicFs.replaceCodeFiles === 'function') {
                casicFs.replaceCodeFiles(target.files, 'main.casic');
            }
            setTestInputValue(target.testInput || '');
        } finally {
            suppressChange = false;
        }

        saveCurrentNow(false);
        setStatusBanner('履歴（' + formatDateTime(target.savedAt) + '）を復元しました。外部ファイルは別途必要に応じて再読み込みしてください。', 'ok');
        renderSaveTabUI();
    }

    function deleteHistoryById(histId) {
        const history = pruneHistoryList(loadHistoryRaw(), Date.now());
        const next = history.filter(function(h) { return h.id !== histId; });
        if (next.length === history.length) return;
        if (!confirm('選択中の履歴を削除しますか？')) return;
        persistHistoryWithRecovery(next);
        if (selectedHistoryId === histId) {
            selectedHistoryId = next.length > 0 ? next[0].id : null;
            selectedPreviewTab = null;
        }
        setStatusBanner('選択した履歴を削除しました。', 'ok');
        renderSaveTabUI();
    }

    function clearAllHistory() {
        const history = loadHistoryRaw();
        if (history.length === 0) return;
        if (!confirm('保存されている過去履歴（' + history.length + '件）をすべて削除しますか？\n※最新状態の自動保存は削除されません。')) return;
        try {
            localStorage.setItem(KEY_HISTORY, '[]');
        } catch (e) {}
        selectedHistoryId = null;
        selectedPreviewTab = null;
        setStatusBanner('過去履歴をすべて削除しました。', 'ok');
        renderSaveTabUI();
    }

    // ==========================================
    // 4. 起動時復元 & 期限切れクリーンアップ
    // ==========================================

    function restoreLatestOnStartup() {
        const nowTs = Date.now();
        // 履歴の期限切れ・件数上限を整理
        const prunedHist = pruneHistoryList(loadHistoryRaw(), nowTs);
        if (prunedHist.length > 0) {
            persistHistoryWithRecovery(prunedHist);
        }

        let raw = null;
        try {
            raw = localStorage.getItem(KEY_CURRENT);
        } catch (e) {
            return false;
        }
        if (!raw) {
            updateMiniIndicator();
            return false;
        }

        let parsed = null;
        try {
            parsed = JSON.parse(raw);
        } catch (e) {
            try { localStorage.removeItem(KEY_CURRENT); } catch (e2) {}
            updateMiniIndicator();
            return false;
        }

        if (!parsed || typeof parsed !== 'object' || typeof parsed.updatedAt !== 'number' || !Array.isArray(parsed.files)) {
            try { localStorage.removeItem(KEY_CURRENT); } catch (e2) {}
            updateMiniIndicator();
            return false;
        }

        // 10日以上経過している場合は自動削除
        if (nowTs - parsed.updatedAt >= CURRENT_EXPIRE_DAYS * DAY_MS) {
            try { localStorage.removeItem(KEY_CURRENT); } catch (e2) {}
            lastCurrentSavedAt = null;
            updateMiniIndicator();
            return false;
        }

        suppressChange = true;
        try {
            if (typeof casicFs !== 'undefined' && typeof casicFs.replaceCodeFiles === 'function') {
                casicFs.replaceCodeFiles(parsed.files, 'main.casic');
            }
            if (typeof parsed.testInput === 'string') {
                setTestInputValue(parsed.testInput);
            }
            lastCurrentSavedAt = parsed.updatedAt;
        } finally {
            suppressChange = false;
        }
        updateMiniIndicator();
        return true;
    }

    // ==========================================
    // 5. 手動保存・読み込み (.casic / .casicp)
    // ==========================================

    function exportSingleCasicFile() {
        if (typeof casicFs !== 'undefined') casicFs.saveActiveEditorContent();
        const target = (typeof casicFs !== 'undefined') ? casicFs.getActiveCasicFile() : null;
        const fileName = (target && target.name) ? target.name : 'main.casic';
        const content = target ? String(target.content || '') : (document.getElementById('code') ? document.getElementById('code').value : '');

        const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
        if (typeof casicZip !== 'undefined' && typeof casicZip.downloadBlob === 'function') {
            casicZip.downloadBlob(fileName, blob);
        } else {
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        }
        setStatusBanner('単体コード "' + fileName + '" を書き出しました。', 'ok');
    }

    function exportProjectPackage() {
        if (typeof casicZip === 'undefined' || typeof casicFs === 'undefined') {
            setStatusBanner('ZIP / ファイルシステムモジュールが読み込まれていません。', 'err');
            return;
        }

        const pkg = casicFs.exportProjectForPackage();
        const manifest = {
            format: PACKAGE_FORMAT_NAME,
            formatVersion: PACKAGE_FORMAT_VERSION,
            entry: pkg.entryPath || 'main.casic',
            testInput: getTestInputValue(),
            exportedAt: new Date().toISOString()
        };

        const zipEntries = [
            { path: 'manifest.json', data: JSON.stringify(manifest, null, 2) }
        ];

        for (let i = 0; i < pkg.srcFiles.length; i++) {
            const sf = pkg.srcFiles[i];
            zipEntries.push({
                path: 'src/' + casicFs.normalizeRelPath(sf.path),
                data: sf.content
            });
        }

        for (let i = 0; i < pkg.assetFiles.length; i++) {
            const af = pkg.assetFiles[i];
            zipEntries.push({
                path: 'assets/' + casicFs.normalizeRelPath(af.path),
                data: af.data
            });
        }

        const now = new Date();
        const stamp = now.getFullYear() +
            String(now.getMonth() + 1).padStart(2, '0') +
            String(now.getDate()).padStart(2, '0') + '_' +
            String(now.getHours()).padStart(2, '0') +
            String(now.getMinutes()).padStart(2, '0');
        const outName = 'casic-project-' + stamp + '.casicp';

        casicZip.downloadZip(outName, zipEntries, 'application/octet-stream');
        setStatusBanner('プロジェクト一式 "' + outName + '" を書き出しました（コード ' + pkg.srcFiles.length + '件 / 外部ファイル ' + pkg.assetFiles.length + '件）。', 'ok');
    }

    function readFileAsArrayBuffer(file) {
        return new Promise(function(resolve, reject) {
            const reader = new FileReader();
            reader.onload = function() { resolve(reader.result); };
            reader.onerror = function() { reject(new Error('ファイルの読み込みに失敗しました')); };
            reader.readAsArrayBuffer(file);
        });
    }

    async function importUploadedFile(file) {
        if (!file) return;
        const name = String(file.name || '');
        const lower = name.toLowerCase();

        if (!lower.endsWith('.casic') && !lower.endsWith('.casicp')) {
            setStatusBanner('未対応のファイル形式です: "' + name + '"（読み込み可能な拡張子は .casic または .casicp です）', 'err');
            return;
        }

        try {
            const buf = await readFileAsArrayBuffer(file);
            const bytes = new Uint8Array(buf);

            if (lower.endsWith('.casic')) {
                // ZIPファイルなどを誤って .casic にリネームしていないか簡易チェック
                if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04) {
                    throw new Error('ZIP / .casicp 形式のバイナリデータです。拡張子を .casicp として読み込んでください。');
                }
                for (let i = 0; i < Math.min(bytes.length, 4096); i++) {
                    if (bytes[i] === 0) {
                        throw new Error('テキストファイルとして破損しているか、バイナリファイルが指定されました。');
                    }
                }
                const text = new TextDecoder('utf-8').decode(bytes).replace(/\r\n/g, '\n');

                // 置き換え直前に現在の状態を履歴へ退避
                addHistorySnapshot('before_load');

                suppressChange = true;
                try {
                    const safeName = name.replace(/[\\/]/g, '_') || 'main.casic';
                    casicFs.replaceCodeFiles([{ path: safeName, content: text }], safeName);
                } finally {
                    suppressChange = false;
                }

                saveCurrentNow(false);
                setStatusBanner('単体コード "' + name + '" を読み込みました（読み込み前の状態は履歴に退避しました）。', 'ok');
                renderSaveTabUI();
                return;
            }

            // .casicp (ZIP形式) の展開・検証
            if (typeof casicZip === 'undefined' || typeof casicZip.parseZipBytes !== 'function') {
                throw new Error('ZIP展開モジュール (casic-zip.js) が利用できません');
            }

            const entries = await casicZip.parseZipBytes(bytes);
            const manifestEntry = entries.find(function(e) { return e.path.toLowerCase() === 'manifest.json'; });
            if (!manifestEntry) {
                throw new Error('.casicp の形式が不正です（manifest.json が見つかりません）');
            }

            let manifest;
            try {
                const manifestText = new TextDecoder('utf-8').decode(manifestEntry.bytes);
                manifest = JSON.parse(manifestText);
            } catch (e) {
                throw new Error('manifest.json が破損しています（JSON として解釈できません）');
            }

            if (!manifest || typeof manifest !== 'object') {
                throw new Error('manifest.json の内容が不正です');
            }
            if (manifest.format && manifest.format !== PACKAGE_FORMAT_NAME) {
                throw new Error('CASIC プロジェクトファイルではありません（format: ' + manifest.format + '）');
            }
            if (typeof manifest.formatVersion !== 'number' || manifest.formatVersion > PACKAGE_FORMAT_VERSION) {
                throw new Error('未対応のプロジェクトバージョンです（formatVersion: ' + manifest.formatVersion + '）');
            }

            const decoder = new TextDecoder('utf-8');
            const codeEntries = [];
            const assetEntries = [];

            for (let i = 0; i < entries.length; i++) {
                const ent = entries[i];
                const p = ent.path;
                if (p.toLowerCase() === 'manifest.json') continue;

                if (p.startsWith('src/')) {
                    const rel = p.slice(4);
                    if (!rel) continue;
                    codeEntries.push({
                        path: rel,
                        content: decoder.decode(ent.bytes).replace(/\r\n/g, '\n')
                    });
                } else if (p.startsWith('assets/')) {
                    const rel = p.slice(7);
                    if (!rel) continue;
                    assetEntries.push({
                        path: rel,
                        bytes: ent.bytes
                    });
                }
            }

            if (codeEntries.length === 0) {
                throw new Error('.casicp 内の src/ フォルダにコードファイルが見つかりません');
            }

            // 置き換え直前に現在の状態を履歴へ退避
            addHistorySnapshot('before_load');

            suppressChange = true;
            try {
                await casicFs.replaceAllProjectFiles(codeEntries, assetEntries, manifest.entry || 'main.casic');
                if (typeof manifest.testInput === 'string') {
                    setTestInputValue(manifest.testInput);
                }
            } finally {
                suppressChange = false;
            }

            saveCurrentNow(false);
            setStatusBanner(
                'プロジェクト "' + name + '" を読み込みました（コード ' + codeEntries.length + '件 / 外部ファイル ' + assetEntries.length + '件 / 読込前の状態は履歴に退避しました）。',
                'ok'
            );
            renderSaveTabUI();
        } catch (err) {
            setStatusBanner('読み込みエラー (' + name + '): ' + err.message, 'err');
        }
    }

    function triggerLoadFilePicker() {
        const inp = document.getElementById('save-file-input');
        if (inp) inp.click();
    }

    function handleLoadFileInput(fileList) {
        if (!fileList || fileList.length === 0) return;
        importUploadedFile(fileList[0]);
    }

    // ==========================================
    // 6. 「保存」仮想タブの UI 描画 & イベント登録
    // ==========================================

    function selectHistory(histId) {
        selectedHistoryId = histId;
        selectedPreviewTab = null;
        renderSaveTabUI();
    }

    function selectPreviewTab(tabKey) {
        selectedPreviewTab = tabKey;
        renderHistoryPreviewOnly();
    }

    function renderHistoryPreviewOnly() {
        const history = pruneHistoryList(loadHistoryRaw(), Date.now());
        const target = history.find(function(h) { return h.id === selectedHistoryId; }) || null;

        const metaEl = document.getElementById('save-preview-meta');
        const tabsEl = document.getElementById('save-preview-file-tabs');
        const codeEl = document.getElementById('save-preview-code');
        const btnRestore = document.getElementById('btn-restore-selected-history');
        const btnDelete = document.getElementById('btn-delete-selected-history');

        if (!target) {
            if (metaEl) metaEl.textContent = '左の一覧から履歴を選択すると内容をプレビューできます';
            if (tabsEl) tabsEl.innerHTML = '';
            if (codeEl) codeEl.value = '';
            if (btnRestore) btnRestore.disabled = true;
            if (btnDelete) btnDelete.disabled = true;
            return;
        }

        if (btnRestore) btnRestore.disabled = false;
        if (btnDelete) btnDelete.disabled = false;

        const reasonLabel = REASON_LABELS[target.reason] || target.reason;
        if (metaEl) {
            metaEl.textContent = formatDateTime(target.savedAt) + '  |  きっかけ: ' + reasonLabel + '  |  コード ' + target.files.length + 'ファイル';
        }

        const validKeys = target.files.map(function(f) { return f.path; }).concat(['__input__']);
        if (!selectedPreviewTab || validKeys.indexOf(selectedPreviewTab) === -1) {
            selectedPreviewTab = target.files.length > 0 ? target.files[0].path : '__input__';
        }

        if (tabsEl) {
            tabsEl.innerHTML = '';
            for (let i = 0; i < target.files.length; i++) {
                const fPath = target.files[i].path;
                const btn = document.createElement('button');
                btn.className = 'save-preview-tab' + (selectedPreviewTab === fPath ? ' active' : '');
                btn.textContent = '📜 ' + fPath;
                btn.onclick = function() { selectPreviewTab(fPath); };
                tabsEl.appendChild(btn);
            }
            const inBtn = document.createElement('button');
            inBtn.className = 'save-preview-tab' + (selectedPreviewTab === '__input__' ? ' active' : '');
            inBtn.textContent = '📥 テスト入力';
            inBtn.onclick = function() { selectPreviewTab('__input__'); };
            tabsEl.appendChild(inBtn);
        }

        if (codeEl) {
            if (selectedPreviewTab === '__input__') {
                codeEl.value = target.testInput || '';
            } else {
                const hit = target.files.find(function(f) { return f.path === selectedPreviewTab; });
                codeEl.value = hit ? String(hit.content || '') : '';
            }
        }
    }

    function renderSaveTabUI() {
        updateMiniIndicator();
        renderStatusBanner();

        const history = pruneHistoryList(loadHistoryRaw(), Date.now());
        const countEl = document.getElementById('save-history-count-label');
        if (countEl) {
            countEl.textContent = history.length + ' / ' + HISTORY_MAX_COUNT + ' 件（過去' + HISTORY_EXPIRE_DAYS + '日分保持）';
        }

        const listEl = document.getElementById('save-history-list');
        if (listEl) {
            listEl.innerHTML = '';
            if (history.length === 0) {
                const empty = document.createElement('div');
                empty.className = 'save-history-empty';
                empty.textContent = '保存された過去履歴はまだありません。「履歴に保存」ボタンまたは30分ごとの自動保存で追加されます。';
                listEl.appendChild(empty);
            } else {
                if (!selectedHistoryId || !history.some(function(h) { return h.id === selectedHistoryId; })) {
                    selectedHistoryId = history[0].id;
                    selectedPreviewTab = null;
                }
                for (let i = 0; i < history.length; i++) {
                    const h = history[i];
                    const row = document.createElement('div');
                    row.className = 'save-history-item' + (h.id === selectedHistoryId ? ' selected' : '');
                    row.onclick = function() { selectHistory(h.id); };

                    const top = document.createElement('div');
                    top.className = 'save-history-item-top';

                    const dateSpan = document.createElement('span');
                    dateSpan.className = 'save-history-date';
                    dateSpan.textContent = formatDateTime(h.savedAt);

                    const badge = document.createElement('span');
                    badge.className = 'save-reason-badge reason-' + h.reason;
                    badge.textContent = REASON_LABELS[h.reason] || h.reason;

                    top.appendChild(dateSpan);
                    top.appendChild(badge);

                    const sub = document.createElement('div');
                    sub.className = 'save-history-item-sub';
                    const fileNames = h.files.map(function(f) { return f.path; }).slice(0, 3).join(', ');
                    sub.textContent = 'ファイル数: ' + h.files.length + (fileNames ? (' (' + fileNames + (h.files.length > 3 ? ', ...' : '') + ')') : '');

                    row.appendChild(top);
                    row.appendChild(sub);
                    listEl.appendChild(row);
                }
            }
        }

        renderHistoryPreviewOnly();
    }

    function restoreSelectedHistory() {
        if (!selectedHistoryId) return;
        restoreHistoryById(selectedHistoryId);
    }

    function deleteSelectedHistory() {
        if (!selectedHistoryId) return;
        deleteHistoryById(selectedHistoryId);
    }

    function bindDropZone() {
        const dz = document.getElementById('save-drop-zone');
        if (!dz || dz.dataset.bound === '1') return;
        dz.dataset.bound = '1';

        dz.addEventListener('dragover', function(e) {
            e.preventDefault();
            dz.classList.add('drag-over');
        });
        dz.addEventListener('dragleave', function() {
            dz.classList.remove('drag-over');
        });
        dz.addEventListener('drop', function(e) {
            e.preventDefault();
            dz.classList.remove('drag-over');
            if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                importUploadedFile(e.dataTransfer.files[0]);
            }
        });
    }

    function init() {
        sessionInitTime = Date.now();
        bindDropZone();
        const restored = restoreLatestOnStartup();

        window.addEventListener('beforeunload', function() {
            if (!suppressChange) {
                saveCurrentNow(false);
            }
        });

        updateMiniIndicator();
        return restored;
    }

    return {
        CONFIG: {
            KEY_CURRENT: KEY_CURRENT,
            KEY_HISTORY: KEY_HISTORY,
            DEBOUNCE_MS: DEBOUNCE_MS,
            CURRENT_EXPIRE_DAYS: CURRENT_EXPIRE_DAYS,
            HISTORY_EXPIRE_DAYS: HISTORY_EXPIRE_DAYS,
            HISTORY_MAX_COUNT: HISTORY_MAX_COUNT,
            HISTORY_AUTO_INTERVAL_MS: HISTORY_AUTO_INTERVAL_MS
        },
        init: init,
        notifyProjectChanged: notifyProjectChanged,
        saveCurrentNow: saveCurrentNow,
        saveManualHistory: saveManualHistory,
        addHistorySnapshot: addHistorySnapshot,
        restoreHistoryById: restoreHistoryById,
        restoreSelectedHistory: restoreSelectedHistory,
        deleteSelectedHistory: deleteSelectedHistory,
        clearAllHistory: clearAllHistory,
        exportSingleCasicFile: exportSingleCasicFile,
        exportProjectPackage: exportProjectPackage,
        importUploadedFile: importUploadedFile,
        triggerLoadFilePicker: triggerLoadFilePicker,
        handleLoadFileInput: handleLoadFileInput,
        renderSaveTabUI: renderSaveTabUI
    };
})();