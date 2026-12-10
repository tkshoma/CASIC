// ==========================================
// 純JS製 ZIP アーカイブ生成ユーティリティ (casic-zip.js)
// Store(無圧縮)方式 / UTF-8ファイル名対応 / CRC-32準拠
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

    function buildZipBlob(entries) {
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
            lv.setUint32(0, 0x04034b50, true);      // signature
            lv.setUint16(4, 20, true);              // version needed (2.0)
            lv.setUint16(6, 0x0800, true);          // UTF-8 flag
            lv.setUint16(8, 0, true);               // compression: 0 (store)
            lv.setUint16(10, now.dosTime, true);
            lv.setUint16(12, now.dosDate, true);
            lv.setUint32(14, crc, true);
            lv.setUint32(18, size, true);
            lv.setUint32(22, size, true);
            lv.setUint16(26, nameBytes.length, true);
            lv.setUint16(28, 0, true);              // extra length
            localHeader.set(nameBytes, 30);

            localParts.push(localHeader, dataBytes);

            // Central Directory File Header (46 bytes + filename)
            const centralHeader = new Uint8Array(46 + nameBytes.length);
            const cv = new DataView(centralHeader.buffer);
            cv.setUint32(0, 0x02014b50, true);      // signature
            cv.setUint16(4, 20, true);              // version made by
            cv.setUint16(6, 20, true);              // version needed
            cv.setUint16(8, 0x0800, true);          // UTF-8 flag
            cv.setUint16(10, 0, true);              // compression: store
            cv.setUint16(12, now.dosTime, true);
            cv.setUint16(14, now.dosDate, true);
            cv.setUint32(16, crc, true);
            cv.setUint32(20, size, true);
            cv.setUint32(24, size, true);
            cv.setUint16(28, nameBytes.length, true);
            cv.setUint16(30, 0, true);              // extra length
            cv.setUint16(32, 0, true);              // comment length
            cv.setUint16(34, 0, true);              // disk number
            cv.setUint16(36, 0, true);              // internal attrs
            cv.setUint32(38, 0, true);              // external attrs
            cv.setUint32(42, offset, true);         // local header offset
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

        return new Blob(localParts.concat(centralParts, [eocd]), { type: 'application/zip' });
    }

    function downloadZip(fileName, entries) {
        const blob = buildZipBlob(entries);
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName || 'casic-project.zip';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    return {
        buildZipBlob: buildZipBlob,
        downloadZip: downloadZip
    };
})();