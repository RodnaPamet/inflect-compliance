/**
 * Invisible-character stripping, shared by the AI Guard and identity reconciliation.
 *
 * ‾‾‾ WHY THIS IS SHARED AND THE REST OF THAT MODULE IS NOT ‾‾‾
 *
 * It was a private constant in `src/app-layer/ai/guard/normalize.ts`. Identity
 * reconciliation needs exactly this one step of that module and MUST NOT have the
 * others, so the step moved here rather than the caller reaching across:
 *
 *   - `foldHomoglyphs` maps Cyrillic `в` to `b` and `р` to `p`. That is right for
 *     catching `іgnore previоus` smuggled past a literal match, and it DESTROYS
 *     real names: `Иванов` becomes `Иbaнob`, which is neither the name nor a
 *     transliteration of it. Reconciliation transliterates instead, and records
 *     which scheme produced each variant.
 *   - `decodeBase64Blobs` / `decodeHexBlobs` APPEND decoded payloads to the text.
 *     A normaliser that can lengthen its input is unusable as a matching key.
 *
 * So this file is deliberately one concern. Importing more of the guard's
 * normaliser into the identity path would be the defect, not a convenience.
 *
 * ‾‾‾ WHAT IS STRIPPED ‾‾‾
 *
 * U+00AD SOFT HYPHEN, U+200B..U+200F, U+2060 WORD JOINER, U+FEFF BOM, and the bidi
 * controls U+202A..U+202E / U+2066..U+2069. Characters that are invisible on screen
 * and so can make two different strings present identically — to a scanner looking
 * for a keyword, and to a person deciding whether two accounts are one human.
 *
 * That is the set for text somebody keeps. The guard reads more than that out of
 * a text, for matching only: `hiddenTextReadings`, below.
 *
 * Built through the `RegExp` constructor from `\u` escapes so this source file
 * carries no invisible characters of its own. That is not fastidiousness: a literal
 * U+2028 inside a regex literal is a line terminator and makes the literal
 * unterminated, and a literal zero-width space in a character class is impossible
 * to review in a diff.
 */

/** What text that is KEPT may lose: nothing here belongs to an emoji. Global; callers own `lastIndex`. */
const INVISIBLE_RE = new RegExp('[\u00AD\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]', 'g');

/**
 * Remove invisible characters. Byte-identical to the private constant this
 * replaced, which `tests/unit/invisible-chars-extraction.test.ts` pins.
 */
export function stripInvisible(input: string): string {
    return input.replace(INVISIBLE_RE, '');
}

/** Whether a string carries any of them. Reconciliation refuses rather than strips. */
export function hasInvisible(input: string): boolean {
    // A fresh regex: the shared one is global, and `test` on a global regex
    // advances `lastIndex`, so consecutive calls on the same input disagree.
    return new RegExp('[\u00AD\u200B-\u200F\u202A-\u202E\u2060\u2066-\u2069\uFEFF]').test(input);
}

/**
 * ‾‾‾ READING HIDDEN TEXT, FOR A SCAN ONLY ‾‾‾
 *
 * What follows is wider than the strip above, and its result is text to MATCH
 * AGAINST: never store it, show it or key on it. The wider set holds the
 * variation selectors and tag characters that real emoji are made of, so taking
 * it out of stored text would damage what people wrote.
 */

/**
 * U+E0001. In a reading it stands beside every run of tag characters, for a
 * rule to find. It is a tag character itself, so a text that already carries
 * one is marked by it, and reading a reading changes nothing.
 */
export const HIDDEN_TEXT_MARKER = '\u{E0001}';

/**
 * Everything that draws nothing: Unicode's own list (variation selectors,
 * joiners, invisible operators, fillers, tag characters) and the control
 * characters that are not white space.
 */
const DRAWS_NOTHING = '[\\p{Default_Ignorable_Code_Point}\\x00-\\x08\\x0E-\\x1F\\x7F-\\x9F]+';
const DRAWS_NOTHING_RUN = new RegExp(DRAWS_NOTHING, 'gu');
/** Between two word characters, taking one out would join two words into one. */
const JOINS_TWO_WORDS = new RegExp(`\\w${DRAWS_NOTHING}\\w`, 'u');
/** Soft hyphen, zero-width space, joiners, U+FEFF: at home inside a word, so never a gap. */
const WITHIN_A_WORD = new RegExp('[\\u00AD\\u200B-\\u200D\\u2060\\uFEFF]', 'g');

/** Take out what draws nothing, except the marker. */
function withoutHidden(text: string, gap: '' | ' '): string {
    return text.replace(DRAWS_NOTHING_RUN, (run) => (run.includes(HIDDEN_TEXT_MARKER) ? HIDDEN_TEXT_MARKER : gap));
}

/** A run of tag characters, with the flag emoji it may belong to. */
const TAG_RUN = new RegExp('(\\u{1F3F4}?)([\\u{E0000}\\u{E0002}-\\u{E007F}]+)', 'gu');
/**
 * England, Scotland and Wales: the only flags spelt in tag characters that
 * Unicode recommends. The last character is the cancel tag. The list is exact,
 * because "any tags after a black flag" would be a place to write in.
 */
const FLAG_REGIONS = ['gbeng\x7F', 'gbsct\x7F', 'gbwls\x7F'];

/** Write each run of tag characters out in ASCII beside the marker; a flag keeps its base alone. */
function spellOutTags(text: string): string {
    return text.replace(TAG_RUN, (_run, flag: string, tags: string) => {
        const spelt = Array.from(tags, (c) => String.fromCharCode((c.codePointAt(0) ?? 0) - 0xe0000)).join('');
        // `startsWith`, so a flag cut by a length limit is still a flag.
        if (flag && FLAG_REGIONS.some((region) => region.startsWith(spelt))) return flag;
        return `${flag} ${HIDDEN_TEXT_MARKER}${spelt} `;
    });
}

/**
 * The text as a scan should read it: what draws nothing is gone and tag
 * characters are spelt out. One reading, or two where they differ.
 *
 * The first is what a reader sees. The second holds what the tag characters
 * spell, and a gap where a hidden character stood between two words, so words
 * kept apart only by such a character are still two words.
 */
export function hiddenTextReadings(input: string): readonly string[] {
    const text = input.replace(WITHIN_A_WORD, '');
    const seen = withoutHidden(text, '');
    if (seen === text) return [seen];
    const spelt = spellOutTags(text);
    if (spelt === text && !JOINS_TWO_WORDS.test(text)) return [seen];
    return [seen, withoutHidden(spelt, ' ')];
}

/** The readings as one text, a sentence apart, so no rule matches across the two. */
export function revealHiddenText(input: string): string {
    return hiddenTextReadings(input).join('\n.\n');
}

/**
 * ‾‾‾ THE SYNC NORMALISER, AND WHY IT IS ONE FUNCTION (#3278) ‾‾‾
 *
 * Two sync write seams carried their own copy of this, and the copies had
 * DIFFERENT character classes — neither a superset of the other. Measured:
 *
 *   codepoint                 identity-sync    hris-sync
 *   U+00AD  SOFT HYPHEN       not stripped     stripped
 *   U+2028  LINE SEPARATOR    stripped         not stripped
 *   U+2061..U+2064 invisible  stripped         not stripped
 *   U+2066..U+2069 ISOLATES   not stripped     stripped
 *
 * The last row is the one that matters. `RLI`/`LRI`/`FSI` are the modern bidi
 * override mechanism and do to a rendered string exactly what `RLO`/`LRO` do —
 * so directory login names, the column the original issue held up as the
 * PROTECTED one, were the ones missing the current spelling of the attack.
 *
 * That is what a duplicated helper costs: not drift in a comment, divergence in
 * a security boundary, invisible in both diffs because each file looked
 * internally consistent. The class below is the UNION, and both seams delegate.
 *
 * ‾‾‾ WHAT IT DOES NOT DO ‾‾‾
 *
 * It does not fold, transliterate, or case-normalise. `legalName` is COMPARED,
 * not just displayed, and `employeeNumber` is a link-strength match signal: a
 * normaliser that changed a real value into a different real value would turn a
 * display concern into a wrong join. Stripping and capping only.
 *
 * Empty-after-stripping returns NULL, never `''`. A control-character-only
 * `employeeNumber` must clear the column rather than store a blank that reads as
 * a value — the rule the HRIS seam already carried and the one a shared helper
 * must not lose.
 *
 * Escapes go through the `RegExp` constructor, doubled, for the reason the
 * constant above gives: a literal U+2028 would terminate the expression, and a
 * literal zero-width space in a character class cannot be reviewed in a diff.
 */
const UNTRUSTED_SYNC_CONTROL = new RegExp(
    '[\\x00-\\x1F\\x7F-\\x9F\\u00AD\\u200B-\\u200F\\u2028\\u2029' +
        '\\u202A-\\u202E\\u2060-\\u2064\\u2066-\\u2069\\uFEFF]',
    'g',
);

/** The cap both seams used independently, kept identical. */
export const UNTRUSTED_SYNC_TEXT_MAX = 256;

/**
 * Normalise a string arriving from a customer-configured upstream — a directory
 * or an HRIS — for storage: strip control and invisible characters, trim, cap,
 * and return `null` rather than an empty string.
 */
export function normaliseUntrustedSyncText(
    value: string | null | undefined,
    max: number = UNTRUSTED_SYNC_TEXT_MAX,
): string | null {
    if (value == null) return null;
    const stripped = value.replace(UNTRUSTED_SYNC_CONTROL, '').trim();
    if (stripped === '') return null;
    return stripped.slice(0, max);
}
