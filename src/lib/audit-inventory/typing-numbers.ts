/**
 * WHAT IS TYPED INTO A LINE AND HAS NO SAVE YET (Infleqt Audit 7b), kept on the phone
 * as the waiting numbers are and under the same rule (`waiting-numbers.ts`): ids,
 * codes, figures, the day and the time, and never a name or words. So a call or a
 * locked screen takes nothing with it.
 *
 * One entry for each line. It is never sent: it becomes a waiting number at its Save.
 *
 * Browser only, no React.
 */
import { dropUnsent, isOnlyInPage, keepUnsent, readUnsent, unsentKeys, unsentPrefix } from '@/lib/hooks/unsent-work';
import type { EntryDraft } from './entry-draft';
import type { KnownLine, WaitingScope } from './waiting-numbers';

export interface TypingNumber {
    lineId: string;
    draft: EntryDraft;
    /** What this person knew of the line when they began. */
    knew: KnownLine;
    /** A note or a spot was typed with it and went with the page. */
    wordsLost: boolean;
}
type Stored = Pick<TypingNumber, 'lineId' | 'knew'> & { draft: Omit<EntryDraft, 'spot' | 'note'>; hadWords: boolean };

const prefixOf = (scope: WaitingScope) => unsentPrefix(scope, 'stock-count-typing', scope.countId);

export function keepTyping(scope: WaitingScope, lineId: string, { spot, note, ...draft }: EntryDraft, knew: KnownLine): void {
    keepUnsent(prefixOf(scope) + lineId, JSON.stringify({ lineId, knew: { round: knew.round, parts: knew.parts }, draft, hadWords: spot !== '' || note !== '' } satisfies Stored));
}
export const dropTyping = (scope: WaitingScope, lineId: string) => dropUnsent(prefixOf(scope) + lineId);

/** Of one person in one count, as a page finds them when it opens. */
export function typingIn(scope: WaitingScope): TypingNumber[] {
    return unsentKeys(prefixOf(scope)).flatMap((key) => {
        try {
            const kept = JSON.parse(readUnsent(key) ?? 'null') as Stored | null;
            if (typeof kept?.draft?.typed !== 'string' || !key.endsWith(`:${kept.lineId}`)) return [];
            return [{ lineId: kept.lineId, draft: { ...kept.draft, spot: '', note: '' }, knew: kept.knew, wordsLost: kept.hadWords }];
        } catch {
            return [];
        }
    });
}
/** How many, for a page that only says so. */
export const howManyTyping = (scope: WaitingScope) => unsentKeys(prefixOf(scope)).length;
/** Whether some of these are in the page only: closing it loses them. */
export const isTypingOnlyInPage = (scope: WaitingScope) => isOnlyInPage(prefixOf(scope));
