/** What every record of the inventory work needs (Infleqt Audit 7a and 7b): its texts in one form, who made it, and which draws are of one list. */
import type { PrismaTx } from '@/lib/db-context';
import { badRequest } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { canonicalText } from '@/lib/audit-datasets/kinds';
import { fileKeyOf, ofOneList, type ListMark } from '@/lib/audit-inventory/draw';
import type { StoredDraw } from '../repositories/AuditInventoryCountRepository';

/** A name of null: they are no longer there. */
export interface Person {
    id: string;
    name: string | null;
}

/** Text as it is stored: no markup, in its one form. Refused rather than cut. */
export function cleanText(text: string, max: number): string {
    const kept = canonicalText(sanitizePlainText(text));
    if (kept.length > max) throw badRequest('This text is too long.', { reason: 'TEXT_TOO_LONG' });
    return kept;
}

export const cleanOrNull = (text: string | null, max: number) => cleanText(text ?? '', max) || null;

export async function peopleNamed(db: PrismaTx, ids: ReadonlyArray<string | null>): Promise<(id: string) => Person> {
    const people = [...new Set(ids.filter((id) => id !== null))];
    const users = people.length ? await db.user.findMany({ where: { id: { in: people } }, select: { id: true, name: true }, take: people.length }) : [];
    const names = new Map(users.map(({ id, name }) => [id, name]));
    return (id) => ({ id, name: names.get(id) ?? null });
}

export const markOfDraw = ({ datasetHash, dataset }: StoredDraw): ListMark => ({ contentHash: datasetHash!, fileKey: fileKeyOf(dataset!) });

/** The draws of an audit from the list this one was drawn from, itself included. None for a count without a list. */
export function drawsLike(countId: string, draws: readonly StoredDraw[]): StoredDraw[] {
    const own = draws.find(({ id }) => id === countId);
    return own ? ofOneList(markOfDraw(own), draws, markOfDraw) : [];
}
