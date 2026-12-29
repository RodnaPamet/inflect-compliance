/**
 * The id of an audit entry (`src/lib/audit/audit-entry-id.ts`).
 *
 * It was `c` and 24 hexadecimal digits, and 1 in about 5,700 held twelve or more
 * decimal digits in a row that pass the check of a payment card's number. The
 * dashboard and the audit log print those ids, and the first weekly security scan
 * that was signed in reported one of them as a card number, a High (#6891).
 */
import { newAuditEntryId } from '@/lib/audit/audit-entry-id';
import { readFileSync } from 'fs';
import { join } from 'path';

describe('newAuditEntryId', () => {
    it('is a c and 24 letters, so that nothing in it reads as a number', () => {
        const ids = Array.from({ length: 2_000 }, newAuditEntryId);
        expect(ids.filter((id) => !/^c[a-z]{24}$/.test(id))).toEqual([]);
        expect(new Set(ids).size).toBe(ids.length);
    });

    it('uses sixteen letters in every place, which keeps its 96 random bits', () => {
        const ids = Array.from({ length: 2_000 }, newAuditEntryId);
        const perPlace = Array.from({ length: 24 }, (_, at) => new Set(ids.map((id) => id[at + 1])).size);
        expect(perPlace).toEqual(Array.from({ length: 24 }, () => 16));
    });

    it.each(['audit-writer.ts', 'org-audit-writer.ts'])('%s gives every entry such an id', (file) => {
        const source = readFileSync(join(process.cwd(), 'src/lib/audit', file), 'utf8');
        expect(source.match(/const id = [^;]+;/g)).toEqual(['const id = newAuditEntryId();']);
    });
});
