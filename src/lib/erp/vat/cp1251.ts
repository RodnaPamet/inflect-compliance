/** Windows-1251, the encoding the period files must have (Inflect Business P17.2). Pure. */

const DECODE: readonly string[] = (() => {
    const decoder = new TextDecoder('windows-1251');
    return Array.from({ length: 256 }, (_, byte) => decoder.decode(Uint8Array.of(byte)));
})();

/** 0x98 is undefined in the code page, and control characters never belong in a field. */
const ENCODE: ReadonlyMap<string, number> = new Map(
    DECODE.flatMap((char, byte): [string, number][] => (byte < 0x20 || byte === 0x7f || byte === 0x98 ? [] : [[char, byte]])),
);

/** Characters with a plain twin in the code page, written as that twin. */
const TWINS: Readonly<Record<string, string>> = { '\u2212': '-', '\u2011': '-', '\u2010': '-', '\u202f': ' ', '\u2009': ' ', '\t': ' ', '\n': ' ', '\r': ' ' };

function plain(text: string): string {
    return Array.from(text.normalize('NFC'), (c) => TWINS[c] ?? c).join('');
}

/** The characters of a text the code page cannot hold, each once. */
export function unencodable(text: string): string[] {
    return [...new Set(Array.from(plain(text)).filter((c) => !ENCODE.has(c)))];
}

/** A field's text as the code page writes it. An unknown character becomes `?`; callers refuse such a text first. */
export function fieldText(text: string): string {
    return Array.from(plain(text), (c) => (ENCODE.has(c) ? c : '?')).join('').replace(/ {2,}/g, ' ').trim();
}

/** Encodes text already limited to the code page, CR and LF allowed between records. */
export function encodeCp1251(text: string): Uint8Array {
    const out = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i += 1) {
        const c = text[i];
        const byte = c === '\r' ? 0x0d : c === '\n' ? 0x0a : ENCODE.get(c);
        if (byte === undefined) throw new RangeError(`character ${i} is not in windows-1251`);
        out[i] = byte;
    }
    return out;
}

export function decodeCp1251(bytes: Uint8Array): string {
    let out = '';
    for (const byte of bytes) out += DECODE[byte];
    return out;
}
