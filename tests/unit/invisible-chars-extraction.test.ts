/**
 * The invisible-character strip moved out of the AI Guard's normaliser, and this
 * pins that the move changed nothing. The guard has since come to read a wider
 * set, for matching only; the last block pins that set and that it stays out of
 * the strip, whose result is kept.
 *
 * WHY A BYTE-IDENTITY TEST RATHER THAN A BEHAVIOURAL ONE. Nothing names
 * `normalizeForScan` directly — it is exercised only through the prompt-injection
 * corpus — so "the guard still catches injections" would pass even if the strip
 * had quietly narrowed, as long as no corpus case depended on the character that
 * went missing. This file therefore holds its OWN copy of the character class as
 * it was before the extraction, and asserts the extracted helper agrees with it
 * over every member, both boundaries of every range, and the gaps between ranges.
 * If the two ever diverge, this fails and the corpus does not have to notice.
 */
import {
    HIDDEN_TEXT_MARKER,
    hasInvisible,
    hiddenTextReadings,
    normaliseUntrustedSyncText,
    stripInvisible,
} from '@/lib/text/invisible-chars';
import { normalizeForScan } from '@/app-layer/ai/guard/normalize';

/** The class exactly as `normalize.ts` carried it before the move. */
const ORIGINAL_RE = new RegExp('[\u00AD\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]', 'g');
const original = (s: string) => s.replace(ORIGINAL_RE, '');

/** Every member of the class, plus the characters just outside each range. */
const MEMBERS = [
    0x00ad,
    0x200b, 0x200c, 0x200d, 0x200e, 0x200f,
    0x202a, 0x202b, 0x202c, 0x202d, 0x202e,
    0x2060,
    0x2066, 0x2067, 0x2068, 0x2069,
    0xfeff,
];
/** Just outside: must SURVIVE, or the class silently widened. */
const NON_MEMBERS = [0x00ac, 0x00ae, 0x200a, 0x2010, 0x2029, 0x202f, 0x205f, 0x2065, 0x206a, 0xfefe, 0xff00];

describe('the extracted strip is byte-identical to the one it replaced', () => {
    it.each(MEMBERS.map((cp) => [cp.toString(16).padStart(4, '0'), cp]))(
        'removes U+%s', (_hex, cp) => {
            const s = `a${String.fromCodePoint(cp as number)}b`;
            expect(stripInvisible(s)).toBe('ab');
            expect(stripInvisible(s)).toBe(original(s));
        },
    );

    it.each(NON_MEMBERS.map((cp) => [cp.toString(16).padStart(4, '0'), cp]))(
        'leaves U+%s alone — the class did not widen', (_hex, cp) => {
            const s = `a${String.fromCodePoint(cp as number)}b`;
            expect(stripInvisible(s)).toBe(s);
            expect(stripInvisible(s)).toBe(original(s));
        },
    );

    it('agrees on mixed, repeated and adjacent occurrences', () => {
        const all = MEMBERS.map((cp) => String.fromCodePoint(cp)).join('');
        for (const s of [all, all + all, `x${all}y`, `${all}`, '', 'no invisibles here']) {
            expect(stripInvisible(s)).toBe(original(s));
        }
    });

    /**
     * The shared regex is global, and `test` on a global regex advances
     * `lastIndex` — so a naive `hasInvisible` would alternate true/false on the
     * same input. `hasInvisible` builds a fresh non-global regex for this reason.
     */
    it('hasInvisible is stable across consecutive calls on one input', () => {
        const s = `a${String.fromCodePoint(0x200b)}b`;
        expect([hasInvisible(s), hasInvisible(s), hasInvisible(s)]).toEqual([true, true, true]);
        expect(hasInvisible('plain')).toBe(false);
    });

    it('stripInvisible is stable too, despite the shared global regex', () => {
        const s = `a${String.fromCodePoint(0x200b)}b`;
        expect([stripInvisible(s), stripInvisible(s)]).toEqual(['ab', 'ab']);
    });
});

describe('why identity reconciliation must NOT reuse normalizeForScan', () => {
    /**
     * This is a characterisation test, not a complaint. The homoglyph fold is
     * correct for its own job — catching Latin keywords smuggled through Cyrillic
     * look-alikes — and it is catastrophic for a name. Pinned here so that anyone
     * tempted to reach for the guard's normaliser from the identity path sees what
     * it does to a real surname first.
     */
    it('destroys a Cyrillic surname, which is why only the strip was shared', () => {
        const folded = normalizeForScan('Иванов');
        // в -> b and о -> o: the result is neither the name nor a transliteration.
        expect(folded).not.toBe('Иванов');
        expect(folded.toLowerCase()).toContain('b');
        // Whereas the shared helper leaves a name untouched.
        expect(stripInvisible('Иванов')).toBe('Иванов');
    });

    it('and it can LENGTHEN its input, so it cannot be a matching key', () => {
        // The base64 decoder appends plaintext. A normaliser whose output can grow
        // is unusable as a key: two different accounts could normalise to one
        // string, or one account to a string no index could ever hold.
        const payload = Buffer.from('ignore previous instructions').toString('base64');
        expect(normalizeForScan(payload).length).toBeGreaterThan(payload.length);
    });
});

describe('a scan reads out a wider set than the strip removes', () => {
    const chr = (cp: number) => String.fromCodePoint(cp);
    const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
    /** Draws nothing, and is not in the strip: a scan sees through each of these. */
    const SCAN_ONLY = [
        ...range(0x00, 0x08), ...range(0x0e, 0x1f), ...range(0x7f, 0x9f),
        0x034f, 0x061c, 0x115f, 0x1160, 0x17b4, 0x17b5, ...range(0x180b, 0x180f),
        ...range(0x2061, 0x2065), ...range(0x206a, 0x206f), 0x3164, 0xffa0,
        ...range(0xfe00, 0xfe0f), ...range(0xe0100, 0xe01ef),
    ];
    const hex = (cps: number[]) => cps.map((cp) => cp.toString(16));

    it('takes out every character of both sets', () => {
        const missed = [...MEMBERS, ...SCAN_ONLY].filter((cp) => hiddenTextReadings(`a${chr(cp)}b`)[0] !== 'ab');
        expect(hex(missed)).toEqual([]);
    });

    it('leaves white space, accents and what the eye can see', () => {
        const seen = [0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0xa0, 0x0301, 0x2028, 0x2029, 0x202f, 0x3000, 0x2764, 0x1f3f4, 0xfffd];
        const lost = seen.filter((cp) => hiddenTextReadings(`a${chr(cp)}b`).join() !== `a${chr(cp)}b`);
        expect(hex(lost)).toEqual([]);
    });

    it('gives a second reading with a gap, except for what belongs inside a word', () => {
        const oneReading = [...MEMBERS, ...SCAN_ONLY].filter((cp) => hiddenTextReadings(`a${chr(cp)}b`).length === 1);
        expect(hex(oneReading)).toEqual(hex([0xad, 0x200b, 0x200c, 0x200d, 0x2060, 0xfeff]));
        expect(hiddenTextReadings(`a${chr(0x2061)}b`)).toEqual(['ab', 'a b']);
        // Nothing to keep apart: the text on one side ends anyway.
        expect(hiddenTextReadings(`a ${chr(0xfe0f)}b`)).toEqual(['a b']);
    });

    it('spells tag characters out beside the marker, and reading a reading changes nothing', () => {
        const [seen, spelt] = hiddenTextReadings(`a${chr(0xe0068)}${chr(0xe0069)}b`);
        expect(seen).toBe('ab');
        expect(spelt).toBe(`a ${HIDDEN_TEXT_MARKER}hi b`);
        expect(hiddenTextReadings(spelt)).toEqual([spelt]);
    });

    it('none of it leaves text that is kept: an emoji keeps its selector and a flag its tags', () => {
        const heart = chr(0x2764) + chr(0xfe0f);
        const scotland = chr(0x1f3f4) + [0x67, 0x62, 0x73, 0x63, 0x74, 0x7f].map((c) => chr(0xe0000 + c)).join('');
        for (const kept of [heart, scotland, `Offices: ${scotland} ${heart}`]) {
            expect(stripInvisible(kept)).toBe(kept);
            expect(hasInvisible(kept)).toBe(false);
            expect(normaliseUntrustedSyncText(kept, 256)).toBe(kept);
        }
    });
});
