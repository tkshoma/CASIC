// ==========================================
// 純JS製 ZIP アーカイブ生成・展開ユーティリティ (casic-zip.js)
// 生成: Store(無圧縮)方式 / UTF-8ファイル名対応 / CRC-32準拠
// 展開: Store(0) & Deflate(8, DecompressionStream) / CRC-32検証対応
// ==========================================

const casicZip = (function() {
    const crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        }
        crcTable[n] = c >>> 0;
    }

    function crc32(bytes) {
        let crc = 0xffffffff;
        for (let i = 0; i < bytes.length; i++) {
            crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
        }
        return (crc ^ 0xffffffff) >>> 0;
    }

    function toUint8Array(data) {
        if (data instanceof Uint8Array) return data;
        if (data instanceof ArrayBuffer) return new Uint8Array(data);
        return new TextEncoder().encode(String(data ?? ''));
    }

    function getDosDateTime(date) {
        const d = date || new Date();
        const year = Math.max(1980, d.getFullYear());
        const dosTime = ((d.getHours() & 0x1f) << 11) |
                        ((d.getMinutes() & 0x3f) << 5) |
                        ((d.getSeconds() >>> 1) & 0x1f);
        const dosDate = (((year - 1980) & 0x7f) << 9) |
                        (((d.getMonth() + 1) & 0x0f) << 5) |
                        (d.getDate() & 0x1f);
        return { dosTime: dosTime & 0xffff, dosDate: dosDate & 0xffff };
    }

    function buildZipBlob(entries, mimeType) {
        const encoder = new TextEncoder();
        const now = getDosDateTime(new Date());
        const localParts = [];
        const centralParts = [];
        let offset = 0;

        for (let i = 0; i < entries.length; i++) {
            const item = entries[i];
            const cleanPath = String(item.path || '').replace(/^\/+/, '').replace(/\\/g, '/');
            if (!cleanPath) continue;

            const nameBytes = encoder.encode(cleanPath);
            const dataBytes = toUint8Array(item.data);
            const crc = crc32(dataBytes);
            const size = dataBytes.length;

            // Local File Header (30 bytes + filename)
            const localHeader = new Uint8Array(30 + nameBytes.length);
            const lv = new DataView(localHeader.buffer);
            lv.setUint32(0, 0x04034b50, true);
            lv.setUint16(4, 20, true);
            lv.setUint16(6, 0x0800, true);
            lv.setUint16(8, 0, true);
            lv.setUint16(10, now.dosTime, true);
            lv.setUint16(12, now.dosDate, true);
            lv.setUint32(14, crc, true);
            lv.setUint32(18, size, true);
            lv.setUint32(22, size, true);
            lv.setUint16(26, nameBytes.length, true);
            lv.setUint16(28, 0, true);
            localHeader.set(nameBytes, 30);

            localParts.push(localHeader, dataBytes);

            // Central Directory File Header (46 bytes + filename)
            const centralHeader = new Uint8Array(46 + nameBytes.length);
            const cv = new DataView(centralHeader.buffer);
            cv.setUint32(0, 0x02014b50, true);
            cv.setUint16(4, 20, true);
            cv.setUint16(6, 20, true);
            cv.setUint16(8, 0x0800, true);
            cv.setUint16(10, 0, true);
            cv.setUint16(12, now.dosTime, true);
            cv.setUint16(14, now.dosDate, true);
            cv.setUint32(16, crc, true);
            cv.setUint32(20, size, true);
            cv.setUint32(24, size, true);
            cv.setUint16(28, nameBytes.length, true);
            cv.setUint16(30, 0, true);
            cv.setUint16(32, 0, true);
            cv.setUint16(34, 0, true);
            cv.setUint16(36, 0, true);
            cv.setUint32(38, 0, true);
            cv.setUint32(42, offset, true);
            centralHeader.set(nameBytes, 46);

            centralParts.push(centralHeader);
            offset += localHeader.length + size;
        }

        let centralSize = 0;
        for (let i = 0; i < centralParts.length; i++) {
            centralSize += centralParts[i].length;
        }

        // End of Central Directory Record (22 bytes)
        const eocd = new Uint8Array(22);
        const ev = new DataView(eocd.buffer);
        ev.setUint32(0, 0x06054b50, true);
        ev.setUint16(4, 0, true);
        ev.setUint16(6, 0, true);
        ev.setUint16(8, centralParts.length, true);
        ev.setUint16(10, centralParts.length, true);
        ev.setUint32(12, centralSize, true);
        ev.setUint32(16, offset, true);
        ev.setUint16(20, 0, true);

        return new Blob(localParts.concat(centralParts, [eocd]), { type: mimeType || 'application/zip' });
    }

    async function inflateRawBytes(compBytes) {
        if (typeof DecompressionStream === 'undefined') {
            throw new Error('このブラウザは Deflate 圧縮された ZIP の展開に対応していません');
        }
        const ds = new DecompressionStream('deflate-raw');
        const writer = ds.writable.getWriter();
        const writePromise = writer.write(compBytes).then(function() { return writer.close(); });
        const reader = ds.readable.getReader();
        const chunks = [];
        let totalLen = 0;
        while (true) {
            const res = await reader.read();
            if (res.done) break;
            chunks.push(res.value);
            totalLen += res.value.length;
        }
        await writePromise;
        const out = new Uint8Array(totalLen);
        let pos = 0;
        for (let i = 0; i < chunks.length; i++) {
            out.set(chunks[i], pos);
            pos += chunks[i].length;
        }
        return out;
    }

    function sanitizeZipEntryPath(rawPath) {
        const normalized = String(rawPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
        if (!normalized) return '';
        const parts = normalized.split('/');
        const safeParts = [];
        for (let i = 0; i < parts.length; i++) {
            const seg = parts[i];
            if (seg === '' || seg === '.') continue;
            if (seg === '..') {
                throw new Error('ZIP 内に不正なパスが含まれています: ' + rawPath);
            }
            safeParts.push(seg);
        }
        return safeParts.join('/');
    }

    async function parseZipBytes(input) {
        const bytes = toUint8Array(input);
        if (bytes.length < 22) {
            throw new Error('有効な ZIP / .casicp ファイルではありません（ファイルサイズが不足しています）');
        }
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

        // End of Central Directory (0x06054b50) を末尾から探索
        let eocdOffset = -1;
        const minOffset = Math.max(0, bytes.length - 65557);
        for (let i = bytes.length - 22; i >= minOffset; i--) {
            if (view.getUint32(i, true) === 0x06054b50) {
                const commentLen = view.getUint16(i + 20, true);
                if (i + 22 + commentLen === bytes.length) {
                    eocdOffset = i;
                    break;
                }
            }
        }
        if (eocdOffset === -1) {
            throw new Error('有効な ZIP / .casicp ファイルではありません（終端レコードが見つかりません）');
        }

        const entryCount = view.getUint16(eocdOffset + 10, true);
        const cdSize = view.getUint32(eocdOffset + 12, true);
        const cdOffset = view.getUint32(eocdOffset + 16, true);

        if (cdOffset + cdSize > eocdOffset) {
            throw new Error('ZIP ファイルの構造が破損しています（ディレクトリ領域が範囲外です）');
        }

        const decoder = new TextDecoder('utf-8');
        const entries = [];
        let ptr = cdOffset;

        for (let idx = 0; idx < entryCount; idx++) {
            if (ptr + 46 > cdOffset + cdSize) {
                throw new Error('ZIP ファイルの構造が破損しています（エントリヘッダが途中で切れています）');
            }
            if (view.getUint32(ptr, true) !== 0x02014b50) {
                throw new Error('ZIP ファイルのヘッダ署名が不正です');
            }

            const method = view.getUint16(ptr + 10, true);
            const expectedCrc = view.getUint32(ptr + 16, true);
            const compSize = view.getUint32(ptr + 20, true);
            const uncompSize = view.getUint32(ptr + 24, true);
            const nameLen = view.getUint16(ptr + 28, true);
            const extraLen = view.getUint16(ptr + 30, true);
            const commentLen = view.getUint16(ptr + 32, true);
            const localOffset = view.getUint32(ptr + 42, true);

            if (ptr + 46 + nameLen + extraLen + commentLen > cdOffset + cdSize) {
                throw new Error('ZIP エントリ長が破損しています');
            }

            const rawName = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
            ptr += 46 + nameLen + extraLen + commentLen;

            const isDir = rawName.endsWith('/');
            const safePath = sanitizeZipEntryPath(rawName);
            if (!safePath || isDir) continue;

            if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
                throw new Error('ZIP ローカルヘッダが破損しています: ' + safePath);
            }
            const localNameLen = view.getUint16(localOffset + 26, true);
            const localExtraLen = view.getUint16(localOffset + 28, true);
            const dataStart = localOffset + 30 + localNameLen + localExtraLen;
            const dataEnd = dataStart + compSize;

            if (dataEnd > bytes.length) {
                throw new Error('ZIP データ領域が破損しています: ' + safePath);
            }

            const compSlice = bytes.subarray(dataStart, dataEnd);
            let outBytes;
            if (method === 0) {
                outBytes = new Uint8Array(compSlice);
            } else if (method === 8) {
                try {
                    outBytes = await inflateRawBytes(compSlice);
                } catch (e) {
                    throw new Error('ZIP の展開に失敗しました (' + safePath + '): ' + e.message);
                }
            } else {
                throw new Error('未対応の ZIP 圧縮方式 (' + method + ') が含まれています: ' + safePath);
            }

            if (outBytes.length !== uncompSize) {
                throw new Error('ZIP 展開後のサイズが一致しません（ファイル破損）: ' + safePath);
            }
            const actualCrc = crc32(outBytes);
            if (actualCrc !== expectedCrc) {
                throw new Error('ZIP チェックサム(CRC-32)が一致しません（ファイル破損）: ' + safePath);
            }

            entries.push({
                path: safePath,
                bytes: outBytes,
                isDir: false
            });
        }

        return entries;
    }

    function downloadBlob(fileName, blob) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName || 'download.bin';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    function downloadZip(fileName, entries, mimeType) {
        const blob = buildZipBlob(entries, mimeType);
        downloadBlob(fileName || 'casic-project.zip', blob);
    }

    return {
        crc32: crc32,
        buildZipBlob: buildZipBlob,
        parseZipBytes: parseZipBytes,
        downloadBlob: downloadBlob,
        downloadZip: downloadZip
    };
})();