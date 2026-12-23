/**
 * The columns the rotation sweeps walk are the columns the write path seals.
 *
 * The write path decides column by column, and `encryptedColumns` restates its
 * rule. A column one of them seals and the other leaves out would keep its value
 * under a key a rotation then retires, so this asks the write path itself.
 */
import { Prisma } from '@prisma/client';
import { _internals } from '@/lib/db/encryption-middleware';
import { encryptedColumns, encryptedColumnsOf } from '@/lib/db/encrypted-columns';
import { isSealedEnvelope } from '@/lib/security/encryption';

const listed = encryptedColumns().map((c) => `${c.model}.${c.field}`).sort();

/** Whether a write to one text column stores the value sealed. */
function sealedOnWrite(model: string, field: string): boolean {
    const row: Record<string, unknown> = { [field]: 'plain text' };
    _internals.walkWriteArgument(row, model, null);
    return typeof row[field] === 'string' && isSealedEnvelope(row[field]);
}

test('every text column the write path seals is listed, and no other', () => {
    const sealed = Prisma.dmmf.datamodel.models.flatMap((m) =>
        m.fields
            .filter((f) => f.type === 'String' && sealedOnWrite(m.name, f.name))
            .map((f) => `${m.name}.${f.name}`),
    );
    expect(sealed.length).toBeGreaterThan(200);
    expect(listed).toEqual([...sealed].sort());
});

test('one model at a time gives the same set', () => {
    const byModel = Prisma.dmmf.datamodel.models.flatMap((m) =>
        [...encryptedColumnsOf(m.name)].map((field) => `${m.name}.${field}`),
    );
    expect(byModel.sort()).toEqual(listed);
    expect([...encryptedColumnsOf('NoSuchModel'), ...encryptedColumnsOf(undefined)]).toEqual([]);
});
