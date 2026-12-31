/**
 * The names in a ZIP's directory, as text.
 *
 * A name marked as UTF-8 is UTF-8. macOS writes UTF-8 without saying so, and
 * older Windows tools write the machine's own code page: for Cyrillic, 866 from
 * Explorer and 1251 from some archivers. One name that is no UTF-8 decides for
 * every unmarked name of the archive, because a short one can happen to be valid
 * UTF-8 by chance.
 *
 * @module lib/archive/zip-names
 */
import { crc32 } from 'node:zlib';

export interface RawZipName {
    readonly bytes: Buffer;
    readonly saysUtf8: boolean;
    /** The entry's extra fields, where some tools repeat the name in UTF-8. */
    readonly extra: Buffer;
}

const UNICODE_PATH_FIELD = 0x7075;

function utf8(bytes: Buffer): string | null {
    try {
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    } catch {
        return null;
    }
}

/** The value of one extra field; a field cut short ends the list. */
export function extraField(extra: Buffer, wanted: number): Buffer | null {
    for (let at = 0; at + 4 <= extra.length;) {
        const end = at + 4 + extra.readUInt16LE(at + 2);
        if (end > extra.length) return null;
        if (extra.readUInt16LE(at) === wanted) return extra.subarray(at + 4, end);
        at = end;
    }
    return null;
}

/** The UTF-8 copy of the name, when it was made for this very name. */
function unicodePath({ bytes, extra }: RawZipName): string | null {
    const field = extraField(extra, UNICODE_PATH_FIELD);
    if (!field || field.length < 6 || field[0] !== 1 || field.readUInt32LE(1) !== crc32(bytes)) return null;
    return utf8(field.subarray(5));
}

/**
 * 866 or 1251, by where the letters lie. А to Я and а to п are 0x80 to 0xAF in
 * 866, where 1251 has signs; А to Я and р to я are 0xC0 to 0xDF and 0xF0 to
 * 0xFF in 1251, where 866 has lines and boxes. The rest mean letters in both.
 */
function codePageOf(names: readonly Buffer[]): 'ibm866' | 'windows-1251' {
    let dos = 0;
    let windows = 0;
    for (const name of names) {
        for (const byte of name) {
            if (byte >= 0x80 && byte <= 0xaf) dos++;
            else if ((byte >= 0xc0 && byte <= 0xdf) || byte >= 0xf0) windows++;
        }
    }
    return windows > dos ? 'windows-1251' : 'ibm866';
}

export function decodeZipNames(names: readonly RawZipName[]): string[] {
    const unmarked = names.filter((name) => !name.saysUtf8).map((name) => name.bytes);
    const legacy = unmarked.some((bytes) => utf8(bytes) === null) ? new TextDecoder(codePageOf(unmarked)) : null;
    return names.map((name) => {
        const text = unicodePath(name) ?? (legacy && !name.saysUtf8 ? legacy.decode(name.bytes) : new TextDecoder('utf-8', { ignoreBOM: true }).decode(name.bytes));
        // Some tools begin every name with `./`.
        return text.replace(/^(?:\.\/)+/, '');
    });
}
