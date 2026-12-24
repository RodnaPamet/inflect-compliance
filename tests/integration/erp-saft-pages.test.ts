/**
 * A month with more customers, entries and receipts than one page holds
 * (Inflect Business P19), against the real database. A page read twice, a
 * row skipped at a boundary or a part joined out of order would all show in
 * a count, a total or a repeated number.
 */
import { prismaTestClient } from '../helpers/db';
import { months, saftWorld } from '../helpers/erp-saft-world';
import { address } from '../helpers/erp-saft-files';
import { listErpSaftParties, saveErpSaftParty } from '@/app-layer/usecases/erp/saft/profile';
import { JOURNAL_PAGE } from '@/app-layer/usecases/erp/saft/sections/journals';
import { PARTY_PAGE } from '@/app-layer/usecases/erp/saft/sections/parties';
import { saftFileName } from '@/lib/erp/saft/file-names';
import { validateSaft } from '@/lib/erp/saft/validator';

const prisma = prismaTestClient();
jest.setTimeout(900_000);
const s = saftWorld(prisma, 'erpsaftpages');
const OWN = '999999995';
const MANY = 507;
/** Setting the month up a few at a time; the entries still queue for the book's lock. */
const AT_ONCE = 6;
async function fewAtOnce<T>(all: readonly T[], act: (one: T) => Promise<unknown>) {
    for (let i = 0; i < all.length; i += AT_ONCE) await Promise.all(all.slice(i, i + AT_ONCE).map(act));
}

afterAll(async () => {
    await s.tearDown();
    await prisma.$disconnect();
});

it('writes every row of a month larger than one page exactly once', async () => {
    expect(Math.max(JOURNAL_PAGE, PARTY_PAGE)).toBeLessThan(MANY);
    await s.w.setUp();
    const book = await s.openBook('SP1', OWN, months(2026, 1));
    const clerk = await s.t.as('clerk');
    let owed = 0;
    await fewAtOnce(Array.from({ length: MANY }, (_, k) => k + 1), async (i) => {
        owed += i * 100 + 1;
        await s.received(book, '2026-01-15', await s.t.customer(`Kunde ${i} GmbH`, 'DE', String(100_000_000 + i)), `${i}.01`);
    });
    for (let cursor: string | undefined, more = true; more;) {
        const page = await listErpSaftParties(clerk, { bookId: book.bookId, partyKind: 'CUSTOMER', limit: 100, cursor });
        await fewAtOnce(page.items, (p) => saveErpSaftParty(clerk, {
            bookId: book.bookId, partyKind: 'CUSTOMER', partyId: p.partyId, expectedRevision: p.revision,
            details: { address: { ...address(), country: 'DE', region: null, city: 'Berlin', street: 'Hauptstrasse' }, identifier: { kind: 'FROM_RECORD', value: null }, related: false },
        }));
        cursor = page.nextCursor ?? undefined;
        more = cursor !== undefined;
    }
    await s.describeCompany(book);
    await s.mapCodes(book);
    await s.closeMonth(book, '2026-01');

    const packet = await s.f.draft(book.bookId, 'SAF_T', '2026-01');
    expect(packet.findings.filter((x) => x.severity === 'BLOCKER')).toEqual([]);
    const bytes = await s.fileOf(packet.id);
    const v = validateSaft(bytes, { datasetKind: 'MONTHLY', periodLabel: '2026-01', taxpayerId: OWN, fileName: saftFileName(OWN, '2026-01') });
    expect(v.status).toBe('VALID');
    expect(v.counts).toMatchObject({ customers: MANY, transactions: MANY, transactionLines: 2 * MANY, payments: MANY, paymentLines: MANY });
    expect(v.totals).toMatchObject({ ledgerDebit: String(owed), ledgerCredit: String(owed) });

    const xml = bytes.toString('utf8');
    const ids = [...xml.matchAll(/<nsSAFT:TransactionID>([^<]+)</g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(MANY);
    const parts = await prisma.erpFilingPacketPart.count({ where: { packetId: packet.id, partKind: 'SAFT_XML' } });
    expect(parts).toBeGreaterThan(1);
});
