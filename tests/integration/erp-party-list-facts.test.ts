/**
 * THE LISTS OF CUSTOMERS AND SUPPLIERS, WITH WHAT A SET OF BOOKS KNOWS OF EACH.
 * Naming a book adds the VAT and company number in force and whether an address
 * is on record there. Without a book the rows are as they always were, and a
 * book of another workspace is not found.
 */
import { prismaTestClient } from '../helpers/db';
import { address } from '../helpers/erp-saft-files';
import { months, saftWorld } from '../helpers/erp-saft-world';
import {
    addErpTaxRegistration, createErpCustomer, createErpSupplier, endErpTaxRegistration, listErpCustomers, listErpSuppliers,
} from '@/app-layer/usecases/erp/master-records';
import { saveErpSaftParty } from '@/app-layer/usecases/erp/saft/profile';

const prisma = prismaTestClient();
jest.setTimeout(300_000);
const s = saftWorld(prisma, 'erppartyfacts');

beforeAll(() => s.w.setUp());
afterAll(async () => {
    await s.tearDown();
    await prisma.$disconnect();
});

const since = (registrationKind: 'VAT' | 'COMPANY', countryCode: string, registrationNumber: string, validFrom = '2026-01-01') =>
    ({ registrationKind, countryCode, registrationNumber, validFrom });

it('says each party’s numbers in force and whether its address is there, for the book named', async () => {
    const book = await s.openBook('PF1', '999999995', months(2026, 1));
    const other = await s.openBook('PF2', '999999988', months(2026, 1));
    const clerk = await s.t.as('clerk');

    const home = await createErpCustomer(clerk, { legalName: 'Списък Първи ЕООД', countryCode: 'BG' });
    await addErpTaxRegistration(clerk, { customerId: home.id }, since('COMPANY', 'BG', '111111113'));
    const old = await addErpTaxRegistration(clerk, { customerId: home.id }, since('VAT', 'BG', '222222226'));
    await endErpTaxRegistration(clerk, old.registration.id, '2026-02-28');
    await addErpTaxRegistration(clerk, { customerId: home.id }, since('VAT', 'BG', '111111113', '2026-03-01'));
    const greek = await createErpCustomer(clerk, { legalName: 'Списък Втори ΑΕ', countryCode: 'GR' });
    await addErpTaxRegistration(clerk, { customerId: greek.id }, since('VAT', 'GR', '123456783'));
    await saveErpSaftParty(clerk, {
        bookId: book.bookId, partyKind: 'CUSTOMER', partyId: home.id, expectedRevision: 0,
        details: { address: address(), identifier: { kind: 'FROM_RECORD', value: null }, related: false },
    });

    const reader = await s.t.as('reader');
    const factsOf = async (bookId: string) =>
        new Map((await listErpCustomers(reader, { q: 'списък', bookId })).items.map((r) => [r.id, r.facts]));
    const here = await factsOf(book.bookId);
    expect(here.get(home.id)).toEqual({ vatNumber: 'BG111111113', companyNumber: '111111113', hasAddress: true });
    expect(here.get(greek.id)).toEqual({ vatNumber: 'EL123456783', companyNumber: null, hasAddress: false });
    // The address is the other book's own question.
    expect((await factsOf(other.bookId)).get(home.id)).toMatchObject({ hasAddress: false, vatNumber: 'BG111111113' });

    // Nothing is added for a caller that names no book.
    const plain = await listErpCustomers(reader, { q: 'списък' });
    expect(plain.items).toHaveLength(2);
    expect(plain.items.every((r) => !('facts' in r))).toBe(true);

    const supplier = await createErpSupplier(clerk, { legalName: 'Списък Доставчик АД', countryCode: 'BG' });
    await addErpTaxRegistration(clerk, { supplierId: supplier.id }, since('VAT', 'BG', '333333339'));
    const suppliers = await listErpSuppliers(reader, { q: 'списък', bookId: book.bookId });
    expect(suppliers.items.map((r) => r.facts)).toEqual([{ vatNumber: 'BG333333339', companyNumber: null, hasAddress: false }]);

    await expect(listErpCustomers(await s.t.as('owner2'), { bookId: book.bookId })).rejects.toMatchObject({ status: 404 });
});
