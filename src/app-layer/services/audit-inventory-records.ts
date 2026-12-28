/** What every record of the inventory work needs (Infleqt Audit 7a and 7b): its texts in one form, and who made it. */
import type { PrismaTx } from '@/lib/db-context';
import { badRequest } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { canonicalText } from '@/lib/audit-datasets/kinds';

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
