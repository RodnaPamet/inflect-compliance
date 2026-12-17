/**
 * CRM's accounting adapter (Inflect Business P07.2): the Nula readers, the
 * synthetic test company, the capability check and the rule that admits
 * writes. Pure: no database, no network.
 */
import { CrmAccountingLinkState, CrmAccountingProvider } from '@prisma/client';
import {
    ACCOUNTING_RESPONSE_MAX_BYTES,
    AccountingTransportError,
    isExternalCustomerId,
    isExternalItemId,
    type AccountingTransport,
} from '@/lib/crm/accounting/contract';
import { NULA_PATHS, nulaAdapter, numericKey, readCustomer, readInvoiceMatch, readPage, unreachableTransport } from '@/lib/crm/accounting/nula';
import { FIXTURE_CUSTOMER_PAGE_SIZE, fixtureCompany, fixtureTransport } from '@/lib/crm/accounting/fixture';
import {
    CAPABILITY_CHECK_VALID_MS,
    CRM_ACCOUNTING_OPEN_QUESTIONS,
    overallOutcome,
    runCapabilityCheck,
    writesRefusal,
} from '@/lib/crm/accounting/capabilities';
import { accountingAdapterFor } from '@/lib/crm/accounting/resolve';
import { CRM_ACCOUNTING_LINK_KIND_VALUES, CRM_ACCOUNTING_PROVIDER_VALUES } from '@/app-layer/schemas/crm/accounting.schemas';
import { CRM_ACCOUNTING_LINK_KINDS } from '@/app-layer/usecases/crm/accounting-links';
import { CRM_ACCOUNTING_PROVIDERS } from '@/app-layer/usecases/crm/accounting-connections';

const CONNECTION = 'cmaccountingfixture0000001';

describe('the synthetic test company', () => {
    it('is deterministic per connection and differs between connections', () => {
        const a = fixtureCompany(CONNECTION);
        expect(fixtureCompany(CONNECTION)).toEqual(a);
        const b = fixtureCompany('cmaccountingfixture0000002');
        const ids = new Set(a.customers.map((c) => c.id));
        expect(b.customers.some((c) => ids.has(c.id))).toBe(false);
    });

    it('uses only synthetic company numbers and keeps two customers of one name', () => {
        const { customers } = fixtureCompany(CONNECTION);
        expect(customers.every((c) => /^999[0-9]{6}$/.test(c.eik))).toBe(true);
        const names = customers.map((c) => c.name);
        expect(names.filter((n) => n === names[0])).toHaveLength(2);
        expect(new Set(customers.map((c) => c.id)).size).toBe(customers.length);
    });

    it('pages its customers in the documented shape, and a page past the last is not found', async () => {
        const adapter = nulaAdapter(fixtureTransport(CONNECTION));
        const first = await adapter.listCustomers(1);
        expect(first).toMatchObject({ ok: true });
        if (!first.ok) return;
        expect(first.value.records).toHaveLength(FIXTURE_CUSTOMER_PAGE_SIZE);
        expect(first.value).toMatchObject({ page: 1, nextPage: 2, lastPage: 3 });
        const last = await adapter.listCustomers(3);
        expect(last.ok && last.value.nextPage).toBeNull();
        expect(await adapter.listCustomers(4)).toEqual({ ok: false, code: 'NOT_FOUND' });
    });

    it('reads one customer back by id, and an unknown id is not found', async () => {
        const adapter = nulaAdapter(fixtureTransport(CONNECTION));
        const { customers } = fixtureCompany(CONNECTION);
        const read = await adapter.getCustomer(String(customers[3].id));
        expect(read).toEqual({ ok: true, value: { externalId: String(customers[3].id), displayName: customers[3].name, companyNumber: customers[3].eik } });
        expect(await adapter.getCustomer('1')).toEqual({ ok: false, code: 'NOT_FOUND' });
        expect(await adapter.getCustomer('not-a-number')).toEqual({ ok: false, code: 'NOT_FOUND' });
    });

    it('answers an invoice-number lookup with no match', async () => {
        const adapter = nulaAdapter(fixtureTransport(CONNECTION));
        expect(await adapter.findInvoicesByNumber('0000000001')).toEqual({ ok: true, value: { matches: [], answeredInText: false } });
    });
});

describe('the Nula readers', () => {
    it('take a numeric key as a number or as digits, and nothing else', () => {
        expect(numericKey(42)).toBe('42');
        expect(numericKey('0042')).toBe('0042');
        expect(numericKey(-1)).toBeNull();
        expect(numericKey(1.5)).toBeNull();
        expect(numericKey('12a')).toBeNull();
        expect(numericKey('1'.repeat(19))).toBeNull();
        expect(isExternalCustomerId('123')).toBe(true);
        expect(isExternalCustomerId('ABC')).toBe(false);
        expect(isExternalItemId('SKU-1.a_b')).toBe(true);
        expect(isExternalItemId('-starts-with-dash')).toBe(false);
    });

    it('refuse a customer whose name is not text, and strip control characters', () => {
        expect(readCustomer({ id: 1, name: 5 })).toBeNull();
        expect(readCustomer({ id: 'x', name: 'A' })).toBeNull();
        expect(readCustomer({ id: 7, name: 'A\u0000B', eik: null })).toEqual({ externalId: '7', displayName: 'A B', companyNumber: null });
    });

    it('refuse a page whose numbers disagree', () => {
        const ok = { current_page: 1, next_page: 2, last_page: 2, data: [] };
        expect(readPage(ok, readCustomer)).toMatchObject({ ok: true });
        expect(readPage({ ...ok, next_page: 3 }, readCustomer)).toEqual({ ok: false, code: 'UNEXPECTED_SHAPE' });
        expect(readPage({ ...ok, next_page: null }, readCustomer)).toEqual({ ok: false, code: 'UNEXPECTED_SHAPE' });
        expect(readPage({ ...ok, current_page: 3 }, readCustomer)).toEqual({ ok: false, code: 'UNEXPECTED_SHAPE' });
        expect(readPage({ ...ok, next_page: '2' }, readCustomer)).toEqual({ ok: false, code: 'UNEXPECTED_SHAPE' });
        expect(readPage({ data: [] }, readCustomer)).toEqual({ ok: false, code: 'UNEXPECTED_SHAPE' });
        expect(readPage({ ...ok, data: [{ id: 'x' }] }, readCustomer)).toEqual({ ok: false, code: 'UNEXPECTED_SHAPE' });
        expect(readPage({ ...ok, data: Array.from({ length: 501 }, (_, i) => ({ id: i })) }, readCustomer)).toEqual({ ok: false, code: 'TOO_LARGE' });
    });

    it('read an invoice match only with a numeric id and a numeric customer when one is named', () => {
        expect(readInvoiceMatch({ id: 9, number: 1001, currency_code: 'eur', customer_id: 5 })).toEqual({
            externalId: '9',
            invoiceNumber: '1001',
            customerExternalId: '5',
            currency: 'EUR',
        });
        expect(readInvoiceMatch({ id: 9, customer_id: 'five' })).toBeNull();
        expect(readInvoiceMatch({ number: '1' })).toBeNull();
    });

    it('report a lookup answered in text as text, never as no invoice', async () => {
        const text = nulaAdapter(fixtureTransport(CONNECTION, { faults: { text: ['invoicesByNumber'] } }));
        expect(await text.findInvoicesByNumber('1')).toEqual({ ok: true, value: { matches: [], answeredInText: true } });
        const jsonString = nulaAdapter(fixtureTransport(CONNECTION, { faults: { body: { invoicesByNumber: 'Invoice not found' } } }));
        expect(await jsonString.findInvoicesByNumber('1')).toEqual({ ok: true, value: { matches: [], answeredInText: true } });
        const two = nulaAdapter(fixtureTransport(CONNECTION, { faults: { body: { invoicesByNumber: { data: [{ id: 1, number: '7' }, { id: 2, number: '7' }] } } } }));
        const answer = await two.findInvoicesByNumber('7');
        expect(answer.ok && answer.value.matches.map((m) => m.externalId)).toEqual(['1', '2']);
    });

    it('map statuses and transport failures to closed codes', async () => {
        const cases: Array<[number, string]> = [[401, 'REFUSED'], [403, 'REFUSED'], [404, 'NOT_FOUND'], [500, 'UNAVAILABLE'], [503, 'UNAVAILABLE'], [302, 'UNEXPECTED_SHAPE'], [418, 'UNEXPECTED_SHAPE']];
        for (const [status, code] of cases) {
            const adapter = nulaAdapter(fixtureTransport(CONNECTION, { faults: { status: { templates: status } } }));
            expect(await adapter.listTemplates()).toEqual({ ok: false, code });
        }
        const busy = nulaAdapter(fixtureTransport(CONNECTION, { faults: { status: { items: 429 } } }));
        expect(await busy.listItems(1)).toEqual({ ok: false, code: 'RATE_LIMITED', retryAfterSeconds: 30 });
        const slow = nulaAdapter(fixtureTransport(CONNECTION, { faults: { transport: { customers: 'TIMEOUT' } } }));
        expect(await slow.listCustomers(1)).toEqual({ ok: false, code: 'TIMEOUT' });
        const broken: AccountingTransport = async () => {
            throw new Error('socket');
        };
        expect(await nulaAdapter(broken).listTemplates()).toEqual({ ok: false, code: 'NOT_REACHABLE' });
    });

    it('refuse an answer over the size bound before reading it', async () => {
        const huge: AccountingTransport = async () => ({ status: 200, text: 'x'.repeat(ACCOUNTING_RESPONSE_MAX_BYTES + 1) });
        expect(await nulaAdapter(huge).listTemplates()).toEqual({ ok: false, code: 'TOO_LARGE' });
    });

    it('refuse a customer read that answers about another customer', async () => {
        const other: AccountingTransport = async () => ({ status: 200, text: JSON.stringify({ data: { id: 2, name: 'B' } }) });
        expect(await nulaAdapter(other).getCustomer('1')).toEqual({ ok: false, code: 'UNEXPECTED_SHAPE' });
    });

    it('only ever send GET requests to the documented paths', async () => {
        const seen: string[] = [];
        const record: AccountingTransport = async (request) => {
            seen.push(`${request.method} ${request.path}`);
            throw new AccountingTransportError('NOT_REACHABLE');
        };
        await runCapabilityCheck(nulaAdapter(record), 'NULA');
        expect(seen.every((s) => s.startsWith('GET /api/v1/'))).toBe(true);
        expect(seen).toContain(`GET ${NULA_PATHS.customers}`);
    });
});

describe('the capability check', () => {
    it('passes on the synthetic test company', async () => {
        const run = await runCapabilityCheck(nulaAdapter(fixtureTransport(CONNECTION)), 'FIXTURE');
        expect(run.outcome).toBe('PASSED');
        expect(run.results.map((r) => r.checkId)).toEqual([
            'CUSTOMERS_LIST',
            'CUSTOMERS_PAGING',
            'CUSTOMER_READ',
            'ITEMS_LIST',
            'TEMPLATES_LIST',
            'INVOICE_LOOKUP',
            'INVOICE_CREATE',
        ]);
        expect(run.results.find((r) => r.checkId === 'INVOICE_CREATE')).toEqual({ checkId: 'INVOICE_CREATE', outcome: 'PASSED', code: 'SYNTHETIC_TEST_COMPANY' });
    });

    it('is blocked for a real provider this deployment does not contact', async () => {
        const run = await runCapabilityCheck(accountingAdapterFor({ id: CONNECTION, provider: 'NULA' }), 'NULA');
        expect(run.outcome).toBe('BLOCKED');
        expect(run.results.find((r) => r.checkId === 'CUSTOMERS_LIST')).toEqual({ checkId: 'CUSTOMERS_LIST', outcome: 'BLOCKED', code: 'NOT_REACHABLE' });
        expect(run.results.find((r) => r.checkId === 'INVOICE_CREATE')).toEqual({ checkId: 'INVOICE_CREATE', outcome: 'BLOCKED', code: 'NO_AUTHORIZED_TEST_COMPANY' });
        expect(CRM_ACCOUNTING_OPEN_QUESTIONS.NULA.length).toBeGreaterThan(0);
        expect(CRM_ACCOUNTING_OPEN_QUESTIONS.FIXTURE).toEqual([]);
    });

    it('fails a book with no customers, overlapping pages, an unstable customer or a lookup in text', async () => {
        const empty = await runCapabilityCheck(
            nulaAdapter(fixtureTransport(CONNECTION, { faults: { body: { customers: { current_page: 1, next_page: null, last_page: 1, data: [] } } } })),
            'FIXTURE',
        );
        expect(empty.outcome).toBe('FAILED');
        expect(empty.results[0]).toEqual({ checkId: 'CUSTOMERS_LIST', outcome: 'FAILED', code: 'NO_CUSTOMERS' });

        const same = { current_page: 1, next_page: 2, last_page: 2, data: [{ id: 1, name: 'A', eik: null }] };
        const overlap: AccountingTransport = async (request) => {
            if (request.path === NULA_PATHS.customers) {
                return { status: 200, text: JSON.stringify(request.query?.page === '2' ? { ...same, current_page: 2, next_page: null } : same) };
            }
            return fixtureTransport(CONNECTION)(request);
        };
        const overlapRun = await runCapabilityCheck(nulaAdapter(overlap), 'FIXTURE');
        expect(overlapRun.results.find((r) => r.checkId === 'CUSTOMERS_PAGING')).toEqual({ checkId: 'CUSTOMERS_PAGING', outcome: 'FAILED', code: 'PAGES_OVERLAP' });

        const company = fixtureCompany(CONNECTION);
        const unstable = await runCapabilityCheck(
            nulaAdapter(fixtureTransport(CONNECTION, { faults: { body: { customer: { data: { ...company.customers[0], name: 'Renamed' } } } } })),
            'FIXTURE',
        );
        expect(unstable.results.find((r) => r.checkId === 'CUSTOMER_READ')).toEqual({ checkId: 'CUSTOMER_READ', outcome: 'FAILED', code: 'CUSTOMER_UNSTABLE' });

        const text = await runCapabilityCheck(nulaAdapter(fixtureTransport(CONNECTION, { faults: { text: ['invoicesByNumber'] } })), 'FIXTURE');
        expect(text.outcome).toBe('FAILED');
        expect(text.results.find((r) => r.checkId === 'INVOICE_LOOKUP')).toEqual({ checkId: 'INVOICE_LOOKUP', outcome: 'FAILED', code: 'ANSWERED_IN_TEXT' });
    });

    it('blocks rather than fails what could not be asked', async () => {
        const busy = await runCapabilityCheck(nulaAdapter(fixtureTransport(CONNECTION, { faults: { status: { items: 429 } } })), 'FIXTURE');
        expect(busy.outcome).toBe('BLOCKED');
        const refused = await runCapabilityCheck(nulaAdapter(fixtureTransport(CONNECTION, { faults: { status: { templates: 403 } } })), 'FIXTURE');
        expect(refused.outcome).toBe('FAILED');
        expect(overallOutcome([])).toBe('BLOCKED');
    });
});

describe('turning writes on', () => {
    const now = new Date('2026-12-14T12:00:00Z');
    const passed = { provider: 'FIXTURE' as const, disabledAt: null, capabilityOutcome: 'PASSED', capabilityCheckedAt: new Date(now.getTime() - 60_000) };

    it('is admitted only on the synthetic test company after a recent passing check, while in use', () => {
        expect(writesRefusal(passed, now)).toBeNull();
        expect(writesRefusal({ ...passed, provider: 'NULA' }, now)).toBe('CRM_ACCOUNTING_PROVIDER_UNVERIFIED');
        expect(writesRefusal({ ...passed, disabledAt: now }, now)).toBe('CRM_ACCOUNTING_CONNECTION_DISABLED');
        expect(writesRefusal({ ...passed, capabilityOutcome: 'BLOCKED' }, now)).toBe('CRM_ACCOUNTING_CHECK_REQUIRED');
        expect(writesRefusal({ ...passed, capabilityOutcome: null, capabilityCheckedAt: null }, now)).toBe('CRM_ACCOUNTING_CHECK_REQUIRED');
        expect(
            writesRefusal({ ...passed, capabilityCheckedAt: new Date(now.getTime() - CAPABILITY_CHECK_VALID_MS - 1) }, now),
        ).toBe('CRM_ACCOUNTING_CHECK_STALE');
    });
});

describe('the request values', () => {
    it('match the enums the database holds', () => {
        expect([...CRM_ACCOUNTING_PROVIDER_VALUES].sort()).toEqual(Object.values(CrmAccountingProvider).sort());
        expect(Object.values(CrmAccountingLinkState).sort()).toEqual(['EFFECTIVE', 'RETIRED']);
        expect([...CRM_ACCOUNTING_PROVIDERS]).toEqual([...CRM_ACCOUNTING_PROVIDER_VALUES]);
        expect([...CRM_ACCOUNTING_LINK_KINDS]).toEqual([...CRM_ACCOUNTING_LINK_KIND_VALUES]);
    });

    it('give a real provider no transport but the unreachable one', async () => {
        await expect(unreachableTransport({ method: 'GET', path: '/' })).rejects.toBeInstanceOf(AccountingTransportError);
    });
});
