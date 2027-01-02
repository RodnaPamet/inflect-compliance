/**
 * What a company paper's evidence may not say about a person (Inflect Business
 * P38): a personal number (ЕГН), or that it is a sick note. Evidence is read by
 * everybody who may read evidence, so an employee's health paper belongs in the
 * employment record, never here.
 *
 * It reads the WORDS that come with the evidence: title, file name, note,
 * address. It never opens the file, and the page says so.
 */
import { textHoldsEgn } from '@/lib/personal-number/egn';

export type PrivateTextKind = 'PERSONAL_NUMBER' | 'SICK_PAPER';

const WORD = '[\\p{L}]*';
const SICK_PAPER = new RegExp(
    [
        // „болничен“ and „болнични“ mean the note; a hospital („болнично заведение“) may well be the company's occupational health service.
        '(?<!\\p{L})болнич(?:ен|ния|ният|ни|ните)(?!\\p{L})(?![\\s_-]+завед)',
        `епикриз${WORD}`,
        `амбулатор${WORD}[\\s_-]+лист${WORD}`,
        `медицинск${WORD}[\\s_-]+(?:бележк${WORD}|удостоверени${WORD}|свидетелств${WORD}|направлени${WORD})`,
        '(?<!\\p{L})(?:телк|лкк)(?!\\p{L})',
        '(?<!\\p{L})sick[\\s_-]*(?:note|paper|certificate|leave(?![\\s_-]*(?:policy|rules|procedure)))',
        '(?<!\\p{L})medical[\\s_-]*(?:note|certificate)',
    ].join('|'),
    'iu',
);

/** What the first of these texts that says too much says, or null. */
export function privateTextIn(texts: ReadonlyArray<string | null | undefined>): PrivateTextKind | null {
    for (const text of texts) {
        if (!text) continue;
        if (textHoldsEgn(text)) return 'PERSONAL_NUMBER';
        if (SICK_PAPER.test(text.normalize('NFC'))) return 'SICK_PAPER';
    }
    return null;
}
