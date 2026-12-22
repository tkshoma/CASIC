// ==========================================
// CASIC 仮想ファイルシステム & サイドバーツリーUI (casic-fs.js)
// ==========================================

const casicFs = (function() {
    let nextNodeId = 1;
    function genId() { return 'node_' + (nextNodeId++); }

    const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico']);
    const AUDIO_EXTS = new Set(['wav', 'mp3', 'ogg', 'm4a', 'aac', 'flac', 'opus', 'webm']);
    const FONT_EXTS = new Set(['ttf', 'otf', 'woff', 'woff2']);
    const TEXT_EXTS = new Set(['casic', 'txt', 'json', 'csv', 'md', 'js', 'html', 'css', 'xml']);

    const MIME_BY_EXT = {
        png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
        webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', ico: 'image/x-icon',
        wav: 'audio/wav', mp3: 'audio/mpeg', ogg: 'audio/ogg', m4a: 'audio/mp4',
        aac: 'audio/aac', flac: 'audio/flac', opus: 'audio/opus', webm: 'audio/webm',
        ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
        casic: 'text/plain', txt: 'text/plain', json: 'application/json',
        csv: 'text/csv', md: 'text/markdown', js: 'text/javascript',
        html: 'text/html', css: 'text/css', xml: 'application/xml'
    };

    const rootNode = {
        id: 'root',
        name: '',
        type: 'folder',
        expanded: true,
        children: []
    };

    let selectedNodeId = 'root';
    let selectedFolderId = 'root';
    let openTabIds = [];
    let activeFileId = null;
    let draggingNodeId = null;
    let isSidebarOpen = false;
    let fontCounter = 1;

    function notifyStorageChanged() {
        if (typeof casicStorage !== 'undefined' && typeof casicStorage.notifyProjectChanged === 'function') {
            casicStorage.notifyProjectChanged();
        }
    }

    function getExt(name) {
        const s = String(name || '');
        const idx = s.lastIndexOf('.');
        return idx > 0 ? s.slice(idx + 1).toLowerCase() : '';
    }

    function guessMimeType(name, fallbackMime) {
        if (fallbackMime) return fallbackMime;
        const ext = getExt(name);
        return MIME_BY_EXT[ext] || 'application/octet-stream';
    }

    function detectAssetKind(name, mimeType) {
        const ext = getExt(name);
        if (ext === 'casic') return 'casic';
        if (IMAGE_EXTS.has(ext) || (mimeType && mimeType.startsWith('image/'))) return 'image';
        if (AUDIO_EXTS.has(ext) || (mimeType && mimeType.startsWith('audio/'))) return 'audio';
        if (FONT_EXTS.has(ext) || (mimeType && mimeType.startsWith('font/'))) return 'font';
        if (TEXT_EXTS.has(ext) || (mimeType && mimeType.startsWith('text/'))) return 'text';
        return 'binary';
    }

    function isEditableKind(kind) {
        return kind === 'casic' || kind === 'text';
    }

    function normalizeRelPath(rawPath) {
        let s = String(rawPath || '').trim().replace(/\\/g, '/');
        while (s.startsWith('./')) s = s.slice(2);
        while (s.startsWith('/')) s = s.slice(1);
        return s.replace(/\/+/g, '/');
    }

    function findNodeAndParent(targetId, cur = rootNode, parent = null) {
        if (cur.id === targetId) return { node: cur, parent: parent };
        if (cur.type === 'folder' && cur.children) {
            for (let i = 0; i < cur.children.length; i++) {
                const found = findNodeAndParent(targetId, cur.children[i], cur);
                if (found) return found;
            }
        }
        return null;
    }

    function findNodeById(targetId) {
        const res = findNodeAndParent(targetId);
        return res ? res.node : null;
    }

    function getNodePath(targetId) {
        function dfs(cur, prefix) {
            if (cur.id === targetId) return prefix;
            if (cur.type === 'folder' && cur.children) {
                for (let i = 0; i < cur.children.length; i++) {
                    const child = cur.children[i];
                    const nextPrefix = prefix ? (prefix + '/' + child.name) : child.name;
                    const hit = dfs(child, nextPrefix);
                    if (hit !== null) return hit;
                }
            }
            return null;
        }
        return dfs(rootNode, '') || '';
    }

    function getFolderPathOfNode(targetId) {
        const res = findNodeAndParent(targetId);
        if (!res) return '';
        if (res.node.type === 'folder') return getNodePath(res.node.id);
        return res.parent ? getNodePath(res.parent.id) : '';
    }

    function findNodeByPath(rawPath, caseInsensitive = true) {
        const norm = normalizeRelPath(rawPath);
        if (!norm) return null;
        const parts = norm.split('/');
        let cur = rootNode;
        for (let i = 0; i < parts.length; i++) {
            if (!cur || cur.type !== 'folder' || !cur.children) return null;
            const seg = parts[i];
            const segLower = seg.toLowerCase();
            let next = cur.children.find(c => c.name === seg);
            if (!next && caseInsensitive) {
                next = cur.children.find(c => c.name.toLowerCase() === segLower);
            }
            if (!next) return null;
            cur = next;
        }
        return cur;
    }

    function hasSiblingWithName(folderNode, name, excludeId) {
        if (!folderNode || !folderNode.children) return false;
        const lower = name.toLowerCase();
        return folderNode.children.some(c => c.id !== excludeId && c.name.toLowerCase() === lower);
    }

    function isDescendant(ancestorId, possibleChildId) {
        if (ancestorId === possibleChildId) return true;
        const anc = findNodeById(ancestorId);
        if (!anc || anc.type !== 'folder') return false;
        function check(n) {
            if (n.id === possibleChildId) return true;
            if (n.children) {
                for (let i = 0; i < n.children.length; i++) {
                    if (check(n.children[i])) return true;
                }
            }
            return false;
        }
        return check(anc);
    }

    function sortChildren(folderNode) {
        if (!folderNode || !folderNode.children) return;
        folderNode.children.sort(function(a, b) {
            if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
            return a.name.localeCompare(b.name, 'ja');
        });
    }

    function collectSubtreeFileIds(node, out = []) {
        if (node.type === 'file') out.push(node.id);
        if (node.children) {
            for (let i = 0; i < node.children.length; i++) {
                collectSubtreeFileIds(node.children[i], out);
            }
        }
        return out;
    }

    function revokeSubtreeUrls(node) {
        if (node.type === 'file' && node.objectUrl) {
            try { URL.revokeObjectURL(node.objectUrl); } catch (e) {}
        }
        if (node.children) {
            for (let i = 0; i < node.children.length; i++) {
                revokeSubtreeUrls(node.children[i]);
            }
        }
    }

    function ensureFolderChain(folderSegs) {
        let cur = rootNode;
        for (let i = 0; i < folderSegs.length; i++) {
            const seg = String(folderSegs[i] || '').trim();
            if (!seg) continue;
            let next = cur.children.find(c => c.type === 'folder' && c.name.toLowerCase() === seg.toLowerCase());
            if (!next) {
                next = {
                    id: genId(),
                    name: seg,
                    type: 'folder',
                    expanded: true,
                    children: []
                };
                cur.children.push(next);
                sortChildren(cur);
            }
            cur = next;
        }
        return cur;
    }

    function pruneEmptyFolders(folderNode) {
        if (!folderNode || !folderNode.children) return;
        for (let i = folderNode.children.length - 1; i >= 0; i--) {
            const child = folderNode.children[i];
            if (child.type === 'folder') {
                pruneEmptyFolders(child);
                if (child.children.length === 0) {
                    folderNode.children.splice(i, 1);
                }
            }
        }
    }

    function saveActiveEditorContent() {
        if (!activeFileId) return;
        const node = findNodeById(activeFileId);
        if (!node || node.type !== 'file' || !isEditableKind(node.assetKind)) return;
        const codeEl = document.getElementById('code');
        if (codeEl) {
            node.content = codeEl.value;
        }
    }

    function createTextFileNode(folderId, name, initialContent) {
        const folder = findNodeById(folderId) || rootNode;
        const cleanName = String(name || '').trim();
        if (!cleanName || /[\\/]/.test(cleanName)) {
            throw new Error('ファイル名に / や \\ は使用できません');
        }
        if (hasSiblingWithName(folder, cleanName, null)) {
            throw new Error('同じ名前のファイルまたはフォルダが既に存在します: ' + cleanName);
        }
        const kind = detectAssetKind(cleanName, 'text/plain');
        const node = {
            id: genId(),
            name: cleanName,
            type: 'file',
            assetKind: isEditableKind(kind) ? kind : 'text',
            content: String(initialContent ?? ''),
            mimeType: 'text/plain'
        };
        folder.children.push(node);
        folder.expanded = true;
        sortChildren(folder);
        return node;
    }

    function createFolderNode(parentFolderId, name) {
        const parent = findNodeById(parentFolderId) || rootNode;
        const cleanName = String(name || '').trim();
        if (!cleanName || /[\\/.\s]/.test(cleanName)) {
            throw new Error('フォルダ名に空白・ドット(.)・スラッシュ(/, \\)は使用できません');
        }
        if (hasSiblingWithName(parent, cleanName, null)) {
            throw new Error('同じ名前のフォルダまたはファイルが既に存在します: ' + cleanName);
        }
        const node = {
            id: genId(),
            name: cleanName,
            type: 'folder',
            expanded: true,
            children: []
        };
        parent.children.push(node);
        parent.expanded = true;
        sortChildren(parent);
        return node;
    }

    function registerFontFace(node, arrayBuffer) {
        if (typeof FontFace === 'undefined' || !document.fonts) return;
        const family = 'CasicUserFont_' + (fontCounter++);
        node.fontFamily = family;
        try {
            const ff = new FontFace(family, arrayBuffer);
            ff.load().then(function(loaded) {
                document.fonts.add(loaded);
                if (activeFileId === node.id) renderAssetPreview(node);
            }).catch(function(e) {
                console.warn('Font load failed:', node.name, e);
            });
        } catch (e) {
            console.warn('FontFace error:', e);
        }
    }

    function blobToDataUrlAsync(blob) {
        return new Promise(function(resolve) {
            const reader = new FileReader();
            reader.onload = function() { resolve(String(reader.result || '')); };
            reader.onerror = function() { resolve(''); };
            reader.readAsDataURL(blob);
        });
    }

    async function addAssetFromBytes(relPath, rawBytes, mimeHint) {
        const norm = normalizeRelPath(relPath);
        if (!norm) return null;
        const segs = norm.split('/');
        const fileName = segs.pop();
        if (!fileName) return null;

        const folder = ensureFolderChain(segs);
        const mime = guessMimeType(fileName, mimeHint);
        const kind = detectAssetKind(fileName, mime);

        const existing = folder.children.find(c => c.type === 'file' && c.name.toLowerCase() === fileName.toLowerCase());
        if (existing) {
            if (existing.objectUrl) {
                try { URL.revokeObjectURL(existing.objectUrl); } catch (e) {}
            }
            const idx = folder.children.indexOf(existing);
            if (idx !== -1) folder.children.splice(idx, 1);
        }

        const bytes = rawBytes instanceof Uint8Array ? new Uint8Array(rawBytes) : new Uint8Array(rawBytes);

        if (isEditableKind(kind)) {
            const text = new TextDecoder('utf-8').decode(bytes);
            const node = {
                id: existing ? existing.id : genId(),
                name: fileName,
                type: 'file',
                assetKind: kind,
                content: text,
                mimeType: mime
            };
            folder.children.push(node);
            folder.expanded = true;
            sortChildren(folder);
            return node;
        }

        const blob = new Blob([bytes], { type: mime });
        const objUrl = URL.createObjectURL(blob);
        const dataUrl = await blobToDataUrlAsync(blob);

        const node = {
            id: existing ? existing.id : genId(),
            name: fileName,
            type: 'file',
            assetKind: kind,
            mimeType: mime,
            bytes: bytes,
            dataUrl: dataUrl,
            objectUrl: objUrl,
            img: null,
            fontFamily: null
        };

        if (kind === 'image') {
            const img = new Image();
            img.onload = function() {
                if (activeFileId === node.id) renderAssetPreview(node);
            };
            img.src = objUrl;
            node.img = img;
        } else if (kind === 'font') {
            const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
            registerFontFace(node, ab);
        }

        folder.children.push(node);
        folder.expanded = true;
        sortChildren(folder);
        return node;
    }

    function importSingleFileToFolder(file, folderId) {
        return new Promise(function(resolve) {
            const folder = findNodeById(folderId) || rootNode;
            const kind = detectAssetKind(file.name, file.type);

            const existing = folder.children.find(c => c.type === 'file' && c.name.toLowerCase() === file.name.toLowerCase());
            if (existing) {
                if (existing.objectUrl) {
                    try { URL.revokeObjectURL(existing.objectUrl); } catch (e) {}
                }
                const idx = folder.children.indexOf(existing);
                if (idx !== -1) folder.children.splice(idx, 1);
            }

            if (isEditableKind(kind)) {
                const reader = new FileReader();
                reader.onload = function() {
                    const node = {
                        id: existing ? existing.id : genId(),
                        name: file.name,
                        type: 'file',
                        assetKind: kind,
                        content: String(reader.result || ''),
                        mimeType: file.type || 'text/plain'
                    };
                    folder.children.push(node);
                    folder.expanded = true;
                    sortChildren(folder);
                    resolve(node);
                };
                reader.onerror = function() { resolve(null); };
                reader.readAsText(file, 'utf-8');
                return;
            }

            const abReader = new FileReader();
            abReader.onload = function() {
                const buf = abReader.result;
                const bytes = new Uint8Array(buf);
                const mime = guessMimeType(file.name, file.type);
                const blob = new Blob([bytes], { type: mime });
                const objUrl = URL.createObjectURL(blob);

                const dataReader = new FileReader();
                dataReader.onload = function() {
                    const dataUrl = String(dataReader.result || '');
                    const node = {
                        id: existing ? existing.id : genId(),
                        name: file.name,
                        type: 'file',
                        assetKind: kind,
                        mimeType: mime,
                        bytes: bytes,
                        dataUrl: dataUrl,
                        objectUrl: objUrl,
                        img: null,
                        fontFamily: null
                    };
                    if (kind === 'image') {
                        const img = new Image();
                        img.onload = function() {
                            if (activeFileId === node.id) renderAssetPreview(node);
                        };
                        img.src = objUrl;
                        node.img = img;
                    } else if (kind === 'font') {
                        registerFontFace(node, buf.slice(0));
                    }
                    folder.children.push(node);
                    folder.expanded = true;
                    sortChildren(folder);
                    resolve(node);
                };
                dataReader.onerror = function() { resolve(null); };
                dataReader.readAsDataURL(blob);
            };
            abReader.onerror = function() { resolve(null); };
            abReader.readAsArrayBuffer(file);
        });
    }

    async function importFilesToFolder(fileList, folderId) {
        if (!fileList || fileList.length === 0) return;

        // .casicp プロジェクトファイルがドロップ／選択された場合は保存モジュールへ委譲
        if (fileList.length === 1 && /\.casicp$/i.test(fileList[0].name) && typeof casicStorage !== 'undefined' && typeof casicStorage.importUploadedFile === 'function') {
            await casicStorage.importUploadedFile(fileList[0]);
            return;
        }

        const targetFolderId = folderId || selectedFolderId || 'root';
        let lastNode = null;
        for (let i = 0; i < fileList.length; i++) {
            if (/\.casicp$/i.test(fileList[i].name)) continue;
            const added = await importSingleFileToFolder(fileList[i], targetFolderId);
            if (added) lastNode = added;
        }
        renderSidebarTree();
        if (lastNode) {
            openFileInEditor(lastNode.id);
        }
        if (typeof syncMainFunctions === 'function') syncMainFunctions();
        notifyStorageChanged();
    }

    // ==========================================
    // 保存・復元用スナップショット & 一括置換API
    // ==========================================

    function exportCodeSnapshot() {
        const allCasic = getAllCasicFiles();
        return allCasic.map(function(f) {
            return { path: f.path, content: f.content };
        }).sort(function(a, b) {
            return a.path.localeCompare(b.path, 'en');
        });
    }

    function exportProjectForPackage() {
        saveActiveEditorContent();
        const entry = getEntryCasicFile();
        const entryPath = entry ? entry.path : 'main.casic';
        const srcFiles = [];
        const assetFiles = [];

        const allNodes = getAllAssetNodesForExport();
        for (let i = 0; i < allNodes.length; i++) {
            const n = allNodes[i];
            if (n.assetKind === 'casic') {
                srcFiles.push({ path: n.path, content: String(n.content || '') });
            } else if (n.assetKind === 'text') {
                assetFiles.push({
                    path: n.path,
                    data: new TextEncoder().encode(String(n.content || '')),
                    mimeType: n.mimeType || 'text/plain'
                });
            } else if (n.bytes) {
                assetFiles.push({
                    path: n.path,
                    data: n.bytes,
                    mimeType: n.mimeType || guessMimeType(n.name, '')
                });
            }
        }
        return { entryPath: entryPath, srcFiles: srcFiles, assetFiles: assetFiles };
    }

    function removeAllCasicFilesFromNode(folderNode) {
        if (!folderNode || !folderNode.children) return;
        for (let i = folderNode.children.length - 1; i >= 0; i--) {
            const c = folderNode.children[i];
            if (c.type === 'folder') {
                removeAllCasicFilesFromNode(c);
            } else if (c.type === 'file' && c.assetKind === 'casic') {
                folderNode.children.splice(i, 1);
            }
        }
    }

    function replaceCodeFiles(codeEntries, preferredEntryPath) {
        removeAllCasicFilesFromNode(rootNode);
        pruneEmptyFolders(rootNode);
        openTabIds = openTabIds.filter(function(id) { return Boolean(findNodeById(id)); });
        if (activeFileId && !findNodeById(activeFileId)) activeFileId = null;

        const list = (Array.isArray(codeEntries) && codeEntries.length > 0)
            ? codeEntries
            : [{ path: 'main.casic', content: '' }];

        let firstNode = null;
        let preferredNode = null;
        const prefLower = preferredEntryPath ? normalizeRelPath(preferredEntryPath).toLowerCase() : '';

        for (let i = 0; i < list.length; i++) {
            const norm = normalizeRelPath(list[i].path || 'main.casic');
            if (!norm) continue;
            const segs = norm.split('/');
            let fileName = segs.pop() || 'main.casic';
            if (!/\.casic$/i.test(fileName)) fileName += '.casic';
            const folder = ensureFolderChain(segs);
            const node = {
                id: genId(),
                name: fileName,
                type: 'file',
                assetKind: 'casic',
                content: String(list[i].content ?? ''),
                mimeType: 'text/plain'
            };
            folder.children.push(node);
            folder.expanded = true;
            sortChildren(folder);
            if (!firstNode) firstNode = node;
            const fullPath = getNodePath(node.id).toLowerCase();
            if (prefLower && fullPath === prefLower) preferredNode = node;
            if (!preferredNode && fullPath === 'main.casic') preferredNode = node;
        }

        const targetNode = preferredNode || firstNode;
        selectedNodeId = targetNode ? targetNode.id : 'root';
        selectedFolderId = 'root';
        activeFileId = null;
        openTabIds = [];

        if (targetNode) {
            openFileInEditor(targetNode.id);
        } else {
            renderFileTabs();
            renderSidebarTree();
        }
        if (typeof syncMainFunctions === 'function') syncMainFunctions();
    }

    async function replaceAllProjectFiles(codeEntries, assetEntries, preferredEntryPath) {
        revokeSubtreeUrls(rootNode);
        rootNode.children = [];
        openTabIds = [];
        activeFileId = null;
        selectedNodeId = 'root';
        selectedFolderId = 'root';

        const list = (Array.isArray(codeEntries) && codeEntries.length > 0)
            ? codeEntries
            : [{ path: 'main.casic', content: '' }];

        let firstNode = null;
        let preferredNode = null;
        const prefLower = preferredEntryPath ? normalizeRelPath(preferredEntryPath).toLowerCase() : '';

        for (let i = 0; i < list.length; i++) {
            const norm = normalizeRelPath(list[i].path || 'main.casic');
            if (!norm) continue;
            const segs = norm.split('/');
            let fileName = segs.pop() || 'main.casic';
            if (!/\.casic$/i.test(fileName)) fileName += '.casic';
            const folder = ensureFolderChain(segs);
            const node = {
                id: genId(),
                name: fileName,
                type: 'file',
                assetKind: 'casic',
                content: String(list[i].content ?? ''),
                mimeType: 'text/plain'
            };
            folder.children.push(node);
            folder.expanded = true;
            sortChildren(folder);
            if (!firstNode) firstNode = node;
            const fullPath = getNodePath(node.id).toLowerCase();
            if (prefLower && fullPath === prefLower) preferredNode = node;
            if (!preferredNode && fullPath === 'main.casic') preferredNode = node;
        }

        if (Array.isArray(assetEntries)) {
            for (let i = 0; i < assetEntries.length; i++) {
                const a = assetEntries[i];
                if (!a || !a.path || !a.bytes) continue;
                await addAssetFromBytes(a.path, a.bytes, a.mimeType || '');
            }
        }

        const targetNode = preferredNode || firstNode;
        if (targetNode) {
            openFileInEditor(targetNode.id);
        } else {
            renderFileTabs();
            renderSidebarTree();
        }
        if (typeof syncMainFunctions === 'function') syncMainFunctions();
    }

    // ==========================================
    // エディタタブ・プレビュー切り替え
    // ==========================================

    function copyPathWithFeedback(pathStr, btnEl) {
        const quoted = '"' + pathStr + '"';
        if (typeof copyTextToClipboard === 'function') {
            copyTextToClipboard(pathStr, window, function() {
                if (btnEl) {
                    const orig = btnEl.textContent;
                    btnEl.textContent = '✓ コピーしました (' + quoted + ')';
                    setTimeout(function() { btnEl.textContent = orig; }, 1600);
                }
            });
        } else if (navigator.clipboard) {
            navigator.clipboard.writeText(pathStr);
            if (btnEl) {
                const orig = btnEl.textContent;
                btnEl.textContent = '✓ コピーしました';
                setTimeout(function() { btnEl.textContent = orig; }, 1600);
            }
        }
    }

    function renderAssetPreview(node) {
        const panel = document.getElementById('asset-preview-panel');
        if (!panel || !node) return;
        const relPath = getNodePath(node.id);
        panel.innerHTML = '';

        const pathBox = document.createElement('div');
        pathBox.className = 'asset-preview-path-box';
        const pathSpan = document.createElement('span');
        pathSpan.className = 'asset-preview-path-text';
        pathSpan.textContent = relPath;
        const copyBtn = document.createElement('button');
        copyBtn.className = 'asset-preview-copy-btn';
        copyBtn.textContent = '📋 パスをコピー';
        copyBtn.onclick = function() { copyPathWithFeedback(relPath, copyBtn); };
        pathBox.appendChild(pathSpan);
        pathBox.appendChild(copyBtn);
        panel.appendChild(pathBox);

        if (node.assetKind === 'image') {
            const frame = document.createElement('div');
            frame.className = 'asset-preview-img-frame';
            const imgEl = document.createElement('img');
            imgEl.className = 'asset-preview-img';
            imgEl.src = node.objectUrl || node.dataUrl || '';
            imgEl.alt = node.name;
            frame.appendChild(imgEl);
            panel.appendChild(frame);

            const meta = document.createElement('div');
            meta.className = 'asset-preview-meta';
            const iw = node.img ? (node.img.naturalWidth || node.img.width || 0) : 0;
            const ih = node.img ? (node.img.naturalHeight || node.img.height || 0) : 0;
            const kb = node.bytes ? (node.bytes.length / 1024).toFixed(1) + ' KB' : '';
            meta.textContent = (iw > 0 ? (iw + ' × ' + ih + ' px  |  ') : '') + kb + '  |  g_image(d{}) "' + relPath + '"';
            panel.appendChild(meta);
        } else if (node.assetKind === 'audio') {
            const audioEl = document.createElement('audio');
            audioEl.controls = true;
            audioEl.style.width = 'min(420px, 90%)';
            audioEl.src = node.objectUrl || node.dataUrl || '';
            panel.appendChild(audioEl);

            const meta = document.createElement('div');
            meta.className = 'asset-preview-meta';
            const kb = node.bytes ? (node.bytes.length / 1024).toFixed(1) + ' KB  |  ' : '';
            meta.textContent = kb + 'a_play(d{}) "' + relPath + '"';
            panel.appendChild(meta);
        } else if (node.assetKind === 'font') {
            const sample = document.createElement('div');
            sample.className = 'asset-preview-font-sample';
            if (node.fontFamily) sample.style.fontFamily = '"' + node.fontFamily + '", sans-serif';
            sample.innerHTML = 'CASIC 0123456789<br>あいうえお 漢字サンプル';
            panel.appendChild(sample);

            const meta = document.createElement('div');
            meta.className = 'asset-preview-meta';
            meta.textContent = 'd["font"] = "' + relPath + '"';
            panel.appendChild(meta);
        } else {
            const meta = document.createElement('div');
            meta.className = 'asset-preview-meta';
            const kb = node.bytes ? (node.bytes.length / 1024).toFixed(1) + ' KB' : '';
            meta.textContent = 'バイナリファイル (' + kb + ')';
            panel.appendChild(meta);
        }
    }

    function renderFileTabs() {
        const tabsEl = document.getElementById('editor-file-tabs');
        if (!tabsEl) return;

        openTabIds = openTabIds.filter(id => Boolean(findNodeById(id)));
        tabsEl.innerHTML = '';

        for (let i = 0; i < openTabIds.length; i++) {
            const id = openTabIds[i];
            const node = findNodeById(id);
            if (!node) continue;
            const path = getNodePath(id);

            const tab = document.createElement('div');
            tab.className = 'file-tab' + (id === activeFileId ? ' active' : '');
            tab.title = path;
            tab.onclick = function() { openFileInEditor(id); };

            const iconSpan = document.createElement('span');
            iconSpan.textContent = getFileIcon(node);
            const nameSpan = document.createElement('span');
            nameSpan.textContent = node.name;
            const closeBtn = document.createElement('button');
            closeBtn.className = 'file-tab-close';
            closeBtn.textContent = '×';
            closeBtn.title = 'タブを閉じる';
            closeBtn.onclick = function(e) {
                e.stopPropagation();
                closeFileTab(id);
            };

            tab.appendChild(iconSpan);
            tab.appendChild(nameSpan);
            tab.appendChild(closeBtn);
            tabsEl.appendChild(tab);
        }
    }

    function updateEditorHeaderForNode(node) {
        const pathLabel = document.getElementById('active-file-path-label');
        const hintLabel = document.getElementById('code-header-hint');
        if (pathLabel) {
            pathLabel.textContent = node ? getNodePath(node.id) : '(ファイル未選択)';
        }
        if (hintLabel) {
            if (!node) hintLabel.textContent = '';
            else if (node.assetKind === 'casic') hintLabel.textContent = '(行番号クリックでその行だけ実行)';
            else if (node.assetKind === 'text') hintLabel.textContent = '(テキスト編集 — file() / filein で参照可)';
            else hintLabel.textContent = '(アセットプレビュー)';
        }
    }

    function openFileInEditor(fileId) {
        const node = findNodeById(fileId);
        if (!node || node.type !== 'file') return;

        saveActiveEditorContent();

        if (openTabIds.indexOf(fileId) === -1) {
            openTabIds.push(fileId);
        }
        activeFileId = fileId;
        selectedNodeId = fileId;

        const parentInfo = findNodeAndParent(fileId);
        if (parentInfo && parentInfo.parent) {
            selectedFolderId = parentInfo.parent.id;
        }

        const codeContainer = document.getElementById('code-container');
        const previewPanel = document.getElementById('asset-preview-panel');
        const suggestBar = document.getElementById('suggest-bar');
        const codeEl = document.getElementById('code');

        updateEditorHeaderForNode(node);

        if (isEditableKind(node.assetKind)) {
            if (codeContainer) codeContainer.classList.remove('hidden');
            if (previewPanel) previewPanel.classList.add('hidden');
            if (suggestBar) {
                if (node.assetKind === 'casic') suggestBar.classList.remove('hidden');
                else suggestBar.classList.add('hidden');
            }
            if (codeEl) {
                codeEl.value = node.content || '';
            }
            if (typeof editorUpdateCallbacks !== 'undefined' && editorUpdateCallbacks['code']) {
                editorUpdateCallbacks['code']();
            }
            if (typeof syncPopupCode === 'function') syncPopupCode();
        } else {
            if (codeContainer) codeContainer.classList.add('hidden');
            if (suggestBar) suggestBar.classList.add('hidden');
            if (previewPanel) {
                previewPanel.classList.remove('hidden');
                renderAssetPreview(node);
            }
        }

        renderFileTabs();
        renderSidebarTree();
        if (typeof syncMainFunctions === 'function') syncMainFunctions();
    }

    function closeFileTab(fileId) {
        saveActiveEditorContent();
        const idx = openTabIds.indexOf(fileId);
        if (idx === -1) return;
        openTabIds.splice(idx, 1);

        if (activeFileId === fileId) {
            if (openTabIds.length > 0) {
                const nextId = openTabIds[Math.max(0, idx - 1)];
                activeFileId = null;
                openFileInEditor(nextId);
                return;
            } else {
                activeFileId = null;
                const codeEl = document.getElementById('code');
                if (codeEl) codeEl.value = '';
                const codeContainer = document.getElementById('code-container');
                const previewPanel = document.getElementById('asset-preview-panel');
                if (codeContainer) codeContainer.classList.remove('hidden');
                if (previewPanel) previewPanel.classList.add('hidden');
                updateEditorHeaderForNode(null);
                if (typeof editorUpdateCallbacks !== 'undefined' && editorUpdateCallbacks['code']) {
                    editorUpdateCallbacks['code']();
                }
            }
        }
        renderFileTabs();
        renderSidebarTree();
    }

    // ==========================================
    // サイドバーツリー描画 & ドラッグ＆ドロップ
    // ==========================================

    function getFileIcon(node) {
        if (node.type === 'folder') return node.expanded ? '📂' : '📁';
        if (node.assetKind === 'casic') return '📜';
        if (node.assetKind === 'text') return '📄';
        if (node.assetKind === 'image') return '🖼️';
        if (node.assetKind === 'audio') return '🔊';
        if (node.assetKind === 'font') return '🔤';
        return '📦';
    }

    function moveNodeToFolder(nodeId, destFolderId) {
        if (!nodeId || nodeId === 'root') return false;
        const destFolder = findNodeById(destFolderId) || rootNode;
        if (destFolder.type !== 'folder') return false;
        if (isDescendant(nodeId, destFolder.id)) return false;

        const info = findNodeAndParent(nodeId);
        if (!info || !info.parent) return false;
        if (info.parent.id === destFolder.id) return false;

        if (hasSiblingWithName(destFolder, info.node.name, nodeId)) {
            alert('移動先に同じ名前のファイルまたはフォルダが存在します: ' + info.node.name);
            return false;
        }

        const oldIdx = info.parent.children.indexOf(info.node);
        if (oldIdx !== -1) info.parent.children.splice(oldIdx, 1);
        destFolder.children.push(info.node);
        destFolder.expanded = true;
        sortChildren(destFolder);

        const activeNode = activeFileId ? findNodeById(activeFileId) : null;
        if (activeNode) {
            updateEditorHeaderForNode(activeNode);
            if (!isEditableKind(activeNode.assetKind)) renderAssetPreview(activeNode);
        }
        renderFileTabs();
        renderSidebarTree();
        if (typeof syncMainFunctions === 'function') syncMainFunctions();
        notifyStorageChanged();
        return true;
    }

    function renderSidebarTree() {
        const treeRoot = document.getElementById('file-tree-root');
        const targetLabel = document.getElementById('sidebar-target-folder-label');
        if (targetLabel) {
            const fPath = getNodePath(selectedFolderId);
            targetLabel.textContent = '選択フォルダ: /' + (fPath || ' (ルート)');
        }
        if (!treeRoot) return;
        treeRoot.innerHTML = '';

        function renderChildren(folderNode, depth) {
            if (!folderNode.children) return;
            for (let i = 0; i < folderNode.children.length; i++) {
                const node = folderNode.children[i];
                const row = document.createElement('div');
                row.className = 'tree-row' +
                    (node.id === selectedNodeId ? ' selected' : '') +
                    (node.id === activeFileId ? ' active-file' : '');
                row.style.paddingLeft = (8 + depth * 16) + 'px';
                row.draggable = true;
                row.dataset.nodeId = node.id;

                const main = document.createElement('div');
                main.className = 'tree-row-main';

                const caret = document.createElement('span');
                caret.className = 'tree-caret';
                caret.textContent = node.type === 'folder' ? (node.expanded ? '▾' : '▸') : '';

                const icon = document.createElement('span');
                icon.className = 'tree-icon';
                icon.textContent = getFileIcon(node);

                const nameSpan = document.createElement('span');
                nameSpan.className = 'tree-name';
                nameSpan.textContent = node.name;
                nameSpan.title = getNodePath(node.id);

                main.appendChild(caret);
                main.appendChild(icon);
                main.appendChild(nameSpan);

                const actions = document.createElement('div');
                actions.className = 'tree-row-actions';

                const renBtn = document.createElement('button');
                renBtn.className = 'tree-mini-btn';
                renBtn.textContent = '✏';
                renBtn.title = '名前を変更';
                renBtn.onclick = function(e) {
                    e.stopPropagation();
                    promptRenameNode(node.id);
                };

                const delBtn = document.createElement('button');
                delBtn.className = 'tree-mini-btn del';
                delBtn.textContent = '🗑';
                delBtn.title = '削除';
                delBtn.onclick = function(e) {
                    e.stopPropagation();
                    deleteNode(node.id);
                };

                actions.appendChild(renBtn);
                actions.appendChild(delBtn);

                row.appendChild(main);
                row.appendChild(actions);

                row.onclick = function(e) {
                    e.stopPropagation();
                    if (node.type === 'folder') {
                        node.expanded = !node.expanded;
                        selectedNodeId = node.id;
                        selectedFolderId = node.id;
                        renderSidebarTree();
                    } else {
                        openFileInEditor(node.id);
                    }
                };

                row.addEventListener('dragstart', function(e) {
                    draggingNodeId = node.id;
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', node.id);
                });
                row.addEventListener('dragend', function() {
                    draggingNodeId = null;
                });

                row.addEventListener('dragover', function(e) {
                    e.preventDefault();
                    e.stopPropagation();
                    row.classList.add('drag-over');
                });
                row.addEventListener('dragleave', function() {
                    row.classList.remove('drag-over');
                });
                row.addEventListener('drop', function(e) {
                    e.preventDefault();
                    e.stopPropagation();
                    row.classList.remove('drag-over');
                    const destFolderId = node.type === 'folder' ? node.id : folderNode.id;

                    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                        importFilesToFolder(e.dataTransfer.files, destFolderId);
                        return;
                    }
                    const srcId = draggingNodeId || e.dataTransfer.getData('text/plain');
                    if (srcId) {
                        moveNodeToFolder(srcId, destFolderId);
                    }
                    draggingNodeId = null;
                });

                treeRoot.appendChild(row);

                if (node.type === 'folder' && node.expanded) {
                    renderChildren(node, depth + 1);
                }
            }
        }

        renderChildren(rootNode, 0);
    }

    function bindTreeRootEvents() {
        const treeRoot = document.getElementById('file-tree-root');
        if (!treeRoot || treeRoot.dataset.bound === '1') return;
        treeRoot.dataset.bound = '1';

        treeRoot.addEventListener('click', function(e) {
            if (e.target === treeRoot) {
                selectedNodeId = 'root';
                selectedFolderId = 'root';
                renderSidebarTree();
            }
        });

        treeRoot.addEventListener('dragover', function(e) {
            e.preventDefault();
            treeRoot.classList.add('drag-over-root');
        });
        treeRoot.addEventListener('dragleave', function(e) {
            if (e.target === treeRoot) {
                treeRoot.classList.remove('drag-over-root');
            }
        });
        treeRoot.addEventListener('drop', function(e) {
            e.preventDefault();
            treeRoot.classList.remove('drag-over-root');
            if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                importFilesToFolder(e.dataTransfer.files, 'root');
                return;
            }
            const srcId = draggingNodeId || e.dataTransfer.getData('text/plain');
            if (srcId) {
                moveNodeToFolder(srcId, 'root');
            }
            draggingNodeId = null;
        });
    }

    // ==========================================
    // ユーザー操作コマンド（作成・リネーム・削除・開閉）
    // ==========================================

    function toggleSidebar(forceState) {
        const sb = document.getElementById('file-sidebar');
        const btn = document.getElementById('btn-toggle-sidebar');
        if (!sb) return;
        isSidebarOpen = (typeof forceState === 'boolean') ? forceState : !isSidebarOpen;
        if (isSidebarOpen) {
            sb.classList.remove('collapsed');
            if (btn) btn.classList.add('active');
        } else {
            sb.classList.add('collapsed');
            if (btn) btn.classList.remove('active');
        }
        if (typeof editorUpdateCallbacks !== 'undefined' && editorUpdateCallbacks['code']) {
            editorUpdateCallbacks['code']();
        }
    }

    function promptNewFile() {
        const folderPath = getNodePath(selectedFolderId);
        const label = folderPath ? ('/' + folderPath + '/') : '/';
        const input = prompt('新規ファイル名 (.casic または .txt) を入力してください\n作成先: ' + label, 'sub.casic');
        if (input === null) return;
        let name = input.trim();
        if (!name) return;
        if (name.indexOf('.') === -1) name += '.casic';
        try {
            const node = createTextFileNode(selectedFolderId, name, '');
            renderSidebarTree();
            openFileInEditor(node.id);
            notifyStorageChanged();
        } catch (e) {
            alert(e.message);
        }
    }

    function promptNewFolder() {
        const folderPath = getNodePath(selectedFolderId);
        const label = folderPath ? ('/' + folderPath + '/') : '/';
        const input = prompt('新規フォルダ名を入力してください\n作成先: ' + label, 'assets');
        if (input === null) return;
        const name = input.trim();
        if (!name) return;
        try {
            const node = createFolderNode(selectedFolderId, name);
            selectedNodeId = node.id;
            selectedFolderId = node.id;
            renderSidebarTree();
            notifyStorageChanged();
        } catch (e) {
            alert(e.message);
        }
    }

    function promptRenameNode(nodeId) {
        const info = findNodeAndParent(nodeId);
        if (!info || !info.parent) return;
        const node = info.node;
        const input = prompt('新しい名前を入力してください', node.name);
        if (input === null) return;
        const newName = input.trim();
        if (!newName || newName === node.name) return;
        if (node.type === 'folder' && /[\\/.\s]/.test(newName)) {
            alert('フォルダ名に空白・ドット(.)・スラッシュ(/, \\)は使用できません');
            return;
        }
        if (node.type === 'file' && /[\\/]/.test(newName)) {
            alert('ファイル名に / や \\ は使用できません');
            return;
        }
        if (hasSiblingWithName(info.parent, newName, node.id)) {
            alert('同じ名前のファイルまたはフォルダが既に存在します: ' + newName);
            return;
        }
        node.name = newName;
        if (node.type === 'file' && isEditableKind(node.assetKind)) {
            node.assetKind = getExt(newName) === 'casic' ? 'casic' : 'text';
        }
        sortChildren(info.parent);
        if (activeFileId === node.id || (node.type === 'folder' && activeFileId && isDescendant(node.id, activeFileId))) {
            const act = findNodeById(activeFileId);
            if (act) {
                updateEditorHeaderForNode(act);
                if (!isEditableKind(act.assetKind)) renderAssetPreview(act);
            }
        }
        renderFileTabs();
        renderSidebarTree();
        if (typeof syncMainFunctions === 'function') syncMainFunctions();
        notifyStorageChanged();
    }

    function deleteNode(nodeId) {
        const info = findNodeAndParent(nodeId);
        if (!info || !info.parent) return;
        const node = info.node;
        const path = getNodePath(nodeId);
        if (!confirm('"' + path + '" を削除しますか？')) return;

        const removedFileIds = collectSubtreeFileIds(node);
        for (let i = 0; i < removedFileIds.length; i++) {
            const f = findNodeById(removedFileIds[i]);
            if (f && f.objectUrl) {
                try { URL.revokeObjectURL(f.objectUrl); } catch (e) {}
            }
        }

        const idx = info.parent.children.indexOf(node);
        if (idx !== -1) info.parent.children.splice(idx, 1);

        if (selectedFolderId === nodeId || !findNodeById(selectedFolderId)) {
            selectedFolderId = info.parent.id;
        }
        if (selectedNodeId === nodeId || !findNodeById(selectedNodeId)) {
            selectedNodeId = info.parent.id;
        }

        for (let i = 0; i < removedFileIds.length; i++) {
            if (openTabIds.indexOf(removedFileIds[i]) !== -1) {
                closeFileTab(removedFileIds[i]);
            }
        }
        renderSidebarTree();
        if (typeof syncMainFunctions === 'function') syncMainFunctions();
        notifyStorageChanged();
    }

    function triggerImportPicker() {
        const inp = document.getElementById('vfs-import-input');
        if (inp) inp.click();
    }

    function handlePickerFiles(fileList) {
        importFilesToFolder(fileList, selectedFolderId || 'root');
    }

    // ==========================================
    // プロジェクト走査・アセット解決API
    // ==========================================

    function getAllCasicFiles() {
        saveActiveEditorContent();
        const result = [];
        function walk(folder, folderSegs) {
            if (!folder.children) return;
            for (let i = 0; i < folder.children.length; i++) {
                const c = folder.children[i];
                if (c.type === 'folder') {
                    walk(c, folderSegs.concat([c.name]));
                } else if (c.type === 'file' && c.assetKind === 'casic') {
                    const folderPath = folderSegs.join('/');
                    const nsPrefix = folderSegs.map(toCasicKey).join('.');
                    result.push({
                        id: c.id,
                        name: c.name,
                        path: folderPath ? (folderPath + '/' + c.name) : c.name,
                        folderPath: folderPath,
                        namespacePrefix: nsPrefix,
                        content: String(c.content || '')
                    });
                }
            }
        }
        walk(rootNode, []);
        return result;
    }

    function getEntryCasicFile() {
        const all = getAllCasicFiles();
        if (all.length === 0) return null;
        const rootMain = all.find(f => f.folderPath === '' && f.name.toLowerCase() === 'main.casic');
        if (rootMain) return rootMain;
        const active = all.find(f => f.id === activeFileId);
        if (active) return active;
        return all[0];
    }

    function getActiveCasicFile() {
        saveActiveEditorContent();
        if (activeFileId) {
            const node = findNodeById(activeFileId);
            if (node && node.type === 'file' && node.assetKind === 'casic') {
                const all = getAllCasicFiles();
                const hit = all.find(f => f.id === activeFileId);
                if (hit) return hit;
            }
        }
        return getEntryCasicFile();
    }

    function getActiveFileNode() {
        return activeFileId ? findNodeById(activeFileId) : null;
    }

    function getAllAssetNodesForExport() {
        saveActiveEditorContent();
        const out = [];
        function walk(folder, prefix) {
            if (!folder.children) return;
            for (let i = 0; i < folder.children.length; i++) {
                const c = folder.children[i];
                const p = prefix ? (prefix + '/' + c.name) : c.name;
                if (c.type === 'folder') {
                    walk(c, p);
                } else {
                    out.push({
                        id: c.id,
                        name: c.name,
                        path: p,
                        assetKind: c.assetKind,
                        content: c.content,
                        dataUrl: c.dataUrl || null,
                        bytes: c.bytes || null,
                        mimeType: c.mimeType || 'application/octet-stream',
                        fontFamily: c.fontFamily || null
                    });
                }
            }
        }
        walk(rootNode, '');
        return out;
    }

    function getAllTextsMap() {
        const assets = getAllAssetNodesForExport();
        const map = {};
        for (let i = 0; i < assets.length; i++) {
            const a = assets[i];
            if (isEditableKind(a.assetKind)) {
                map[a.path.toLowerCase()] = String(a.content || '');
            }
        }
        return map;
    }

    function initDefaultProject(initialMainCode) {
        bindTreeRootEvents();
        if (rootNode.children.length === 0) {
            const mainNode = createTextFileNode('root', 'main.casic', initialMainCode || '');
            openFileInEditor(mainNode.id);
        } else {
            renderSidebarTree();
            renderFileTabs();
        }
    }

    return {
        initDefaultProject,
        toggleSidebar,
        promptNewFile,
        promptNewFolder,
        promptRenameNode,
        deleteNode,
        triggerImportPicker,
        handlePickerFiles,
        importFilesToFolder,
        openFileInEditor,
        closeFileTab,
        saveActiveEditorContent,
        renderSidebarTree,
        renderFileTabs,
        findNodeById,
        findNodeByPath,
        getNodePath,
        getFolderPathOfNode,
        normalizeRelPath,
        getAllCasicFiles,
        getEntryCasicFile,
        getActiveCasicFile,
        getActiveFileNode,
        getAllAssetNodesForExport,
        getAllTextsMap,
        exportCodeSnapshot,
        exportProjectForPackage,
        replaceCodeFiles,
        replaceAllProjectFiles
    };
})();

// ==========================================
// ルート相対パスによるアセット解決（既存エンジン・コマンド互換API）
// ==========================================

function getImportedImage(rawPath) {
    const node = casicFs.findNodeByPath(rawPath, true);
    if (!node || node.type !== 'file' || node.assetKind !== 'image') return null;
    const p = casicFs.getNodePath(node.id);
    return {
        img: node.img,
        url: node.objectUrl || node.dataUrl,
        dataUrl: node.dataUrl,
        path: p,
        key: p.toLowerCase()
    };
}

function getImportedAudio(rawPath) {
    const node = casicFs.findNodeByPath(rawPath, true);
    if (!node || node.type !== 'file' || node.assetKind !== 'audio') return null;
    const p = casicFs.getNodePath(node.id);
    return {
        url: node.objectUrl || node.dataUrl,
        dataUrl: node.dataUrl,
        path: p,
        key: p.toLowerCase()
    };
}

function getImportedText(rawPath) {
    const node = casicFs.findNodeByPath(rawPath, true);
    if (!node || node.type !== 'file') return '';
    if (node.assetKind === 'casic' || node.assetKind === 'text') {
        casicFs.saveActiveEditorContent();
        return String(node.content || '');
    }
    return '';
}

function resolveCasicFontFamily(rawFontName) {
    const raw = cleanText(rawFontName || '');
    if (!raw) return 'sans-serif';
    const lower = raw.toLowerCase();
    if (lower === 'sans-serif' || lower === 'monospace' || lower === 'serif' || lower === 'cursive') {
        return lower;
    }
    if (lower === 'pixel' || lower === 'dotgothic16') {
        return '"DotGothic16", sans-serif';
    }
    if (lower === 'marugo' || lower === 'zen maru gothic') {
        return '"Zen Maru Gothic", sans-serif';
    }

    let node = casicFs.findNodeByPath(raw, true);
    if (!node) {
        const tryExts = ['.ttf', '.otf', '.woff2', '.woff'];
        for (let i = 0; i < tryExts.length; i++) {
            node = casicFs.findNodeByPath(raw + tryExts[i], true);
            if (node) break;
        }
    }
    if (node && node.type === 'file' && node.assetKind === 'font' && node.fontFamily) {
        return '"' + node.fontFamily + '", sans-serif';
    }
    return raw;
}