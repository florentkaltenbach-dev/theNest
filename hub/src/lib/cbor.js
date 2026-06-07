// hub/src/lib/cbor.js
//
// Minimal CBOR decoder for WebAuthn attestation objects and COSE public keys.
// Exports: decodeCbor(buf, offset). Depends: nothing.

/**
 * Decode a single CBOR data item. Supports the subset WebAuthn needs:
 * unsigned/negative ints, byte/text strings, arrays, and maps.
 * @param {Buffer} buf - source buffer
 * @param {number} [offset] - byte offset to start decoding at
 * @returns {{ value: any, offset: number }} decoded value and the next offset
 */
export function decodeCbor(buf, offset = 0) {
  const first = buf[offset++];
  const major = first >> 5;
  const info = first & 0x1f;

  let len = info;
  if (info === 24) { len = buf[offset]; offset += 1; }
  else if (info === 25) { len = buf.readUInt16BE(offset); offset += 2; }
  else if (info === 26) { len = buf.readUInt32BE(offset); offset += 4; }
  else if (info === 27) { len = Number(buf.readBigUInt64BE(offset)); offset += 8; }

  switch (major) {
    case 0: return { value: len, offset };       // unsigned integer
    case 1: return { value: -1 - len, offset };   // negative integer
    case 2: {                                     // byte string
      const value = buf.subarray(offset, offset + len);
      return { value, offset: offset + len };
    }
    case 3: {                                     // text string
      const value = buf.toString('utf8', offset, offset + len);
      return { value, offset: offset + len };
    }
    case 4: {                                     // array
      const arr = [];
      for (let i = 0; i < len; i++) {
        const r = decodeCbor(buf, offset);
        arr.push(r.value);
        offset = r.offset;
      }
      return { value: arr, offset };
    }
    case 5: {                                     // map
      const map = new Map();
      for (let i = 0; i < len; i++) {
        const k = decodeCbor(buf, offset); offset = k.offset;
        const v = decodeCbor(buf, offset); offset = v.offset;
        map.set(k.value, v.value);
      }
      return { value: map, offset };
    }
    default:
      throw new Error(`Unsupported CBOR major type ${major}`);
  }
}
