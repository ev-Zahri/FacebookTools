// Minimalist pure-JS ZIP writer (Store/uncompressed mode)
// Produces 100% standard ZIP files compatible with Windows, macOS, and Linux
(() => {
  const CRC_TABLE = (() => {
    let c;
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      c = n;
      for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      }
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
      crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ bytes[i]) & 0xff];
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function dosDateTime(d = new Date()) {
    const time =
      ((d.getHours() & 0x1f) << 11) |
      ((d.getMinutes() & 0x3f) << 5) |
      ((Math.floor(d.getSeconds() / 2)) & 0x1f);
    const date =
      (((d.getFullYear() - 1980) & 0x7f) << 9) |
      (((d.getMonth() + 1) & 0x0f) << 5) |
      (d.getDate() & 0x1f);
    return { time, date };
  }

  class SimpleZip {
    constructor() {
      this.files = [];
    }

    addFile(filename, content) {
      let dataBytes;
      if (typeof content === "string") {
        dataBytes = new TextEncoder().encode(content);
      } else if (content instanceof Uint8Array) {
        dataBytes = content;
      } else if (content instanceof ArrayBuffer) {
        dataBytes = new Uint8Array(content);
      } else {
        dataBytes = new Uint8Array(0);
      }

      const nameBytes = new TextEncoder().encode(filename.replace(/\\/g, "/"));
      this.files.push({
        name: filename,
        nameBytes,
        dataBytes,
        crc: crc32(dataBytes),
        size: dataBytes.length,
      });
    }

    buildBlob() {
      const { time, date } = dosDateTime();
      const localHeaders = [];
      const centralHeaders = [];
      let currentOffset = 0;

      for (const f of this.files) {
        const localHeader = new Uint8Array(30 + f.nameBytes.length);
        const lv = new DataView(localHeader.buffer);

        lv.setUint32(0, 0x04034b50, true); // Local header signature
        lv.setUint16(4, 20, true); // Version needed to extract
        lv.setUint16(6, 0x0800, true); // General purpose flag: UTF-8
        lv.setUint16(8, 0, true); // Compression: Store (0)
        lv.setUint16(10, time, true);
        lv.setUint16(12, date, true);
        lv.setUint32(14, f.crc, true);
        lv.setUint32(18, f.size, true); // Compressed size
        lv.setUint32(22, f.size, true); // Uncompressed size
        lv.setUint16(26, f.nameBytes.length, true);
        lv.setUint16(28, 0, true); // Extra field length
        localHeader.set(f.nameBytes, 30);

        localHeaders.push(localHeader, f.dataBytes);

        // Central Directory Header
        const centralHeader = new Uint8Array(46 + f.nameBytes.length);
        const cv = new DataView(centralHeader.buffer);

        cv.setUint32(0, 0x02014b50, true); // Central header signature
        cv.setUint16(4, 20, true); // Version made by
        cv.setUint16(6, 20, true); // Version needed
        cv.setUint16(8, 0x0800, true); // General purpose: UTF-8
        cv.setUint16(10, 0, true); // Compression: Store (0)
        cv.setUint16(12, time, true);
        cv.setUint16(14, date, true);
        cv.setUint32(16, f.crc, true);
        cv.setUint32(20, f.size, true);
        cv.setUint32(24, f.size, true);
        cv.setUint16(28, f.nameBytes.length, true);
        cv.setUint16(30, 0, true); // Extra length
        cv.setUint16(32, 0, true); // Comment length
        cv.setUint16(34, 0, true); // Disk start
        cv.setUint16(36, 0, true); // Internal attributes
        cv.setUint32(38, 0, true); // External attributes
        cv.setUint32(42, currentOffset, true); // Relative offset of local header
        centralHeader.set(f.nameBytes, 46);

        centralHeaders.push(centralHeader);

        currentOffset += localHeader.length + f.dataBytes.length;
      }

      const centralStart = currentOffset;
      let centralSize = 0;
      for (const ch of centralHeaders) centralSize += ch.length;

      // End of Central Directory Record (22 bytes)
      const eocd = new Uint8Array(22);
      const ev = new DataView(eocd.buffer);
      ev.setUint32(0, 0x06054b50, true); // EOCD signature
      ev.setUint16(4, 0, true); // Disk number
      ev.setUint16(6, 0, true); // Start disk
      ev.setUint16(8, this.files.length, true); // Records on this disk
      ev.setUint16(10, this.files.length, true); // Total records
      ev.setUint32(12, centralSize, true); // Central directory size
      ev.setUint32(16, centralStart, true); // Offset of start of central directory
      ev.setUint16(20, 0, true); // Comment length

      const allParts = [...localHeaders, ...centralHeaders, eocd];
      return new Blob(allParts, { type: "application/zip" });
    }
  }

  window.SimpleZip = SimpleZip;
})();

