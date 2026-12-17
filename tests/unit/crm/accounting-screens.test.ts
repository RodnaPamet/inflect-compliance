/**
 * The accounting screens' pure parts (Inflect Business P07.2b): the API
 * paths of the connections page and finance's links page, each read back by
 * the route's own query schema; the create, change, link and unlink bodies,
 * each accepted by the route's strict body schema; the check results in the
 * order the check runs them; and the rule that keeps one command id for one
 * change, so a lost answer sent again replays the first result.
 */
import {
    CrmAccountingConnectionCreateBody,
    CrmAccountingConnectionListQuery,
    CrmAccountingConnectionUpdateBody,
    CrmAccountingLinkBody,
    CrmAccountingLinkListQuery,
    CrmAccountingProviderRecordsQuery,
    CRM_ACCOUNTING_LINK_KIND_VALUES,
    CRM_ACCOUNTING_PROVIDER_VALUES,
} from '@/app-layer/schemas/crm/accounting.schemas';
import { CRM_ACCOUNTING_LABEL_MAX } from '@/app-layer/usecases/crm/accounting-connections';
import { CRM_ACCOUNTING_CHECK_IDS } from '@/lib/crm/accounting/capabilities';
import {
    ACCOUNTING_LINK_KIND_VALUES,
    ACCOUNTING_PROVIDER_VALUES,
    linkKindOf,
    newAccountingCommandId,
    toWire,
} from '@/lib/crm/accounting/screens';
import {
    CHECK_OUTCOME_VARIANT,
    CONNECTION_LABEL_MAX,
    connectionChangeBody,
    connectionInUse,
    connectionPath,
    CONNECTIONS_LIST_PATH,
    createConnectionBody,
    resultsInCheckOrder,
} from '@/app/t/[tenantSlug]/(app)/admin/crm/accounting/accounting-settings-ui';
import {
    bookPagePath,
    commandFor,
    externalIdProblem,
    LINK_PAGE_SIZE,
    linkBody,
    linkCommandPath,
    linkListPath,
    unlinkBody,
    type LinkDraft,
} from '@/app/t/[tenantSlug]/(app)/crm/finance/accounting/accounting-links-ui';

const queryOf = (path: string) => Object.fromEntries(new URL(path, 'https://x.test').searchParams);

describe('the screens spell the server’s lists', () => {
    it('names the same providers, kinds and label limit as the routes', () => {
        expect([...ACCOUNTING_PROVIDER_VALUES]).toEqual([...CRM_ACCOUNTING_PROVIDER_VALUES]);
        expect([...ACCOUNTING_LINK_KIND_VALUES]).toEqual([...CRM_ACCOUNTING_LINK_KIND_VALUES]);
        expect(CONNECTION_LABEL_MAX).toBe(CRM_ACCOUNTING_LABEL_MAX);
        expect(Object.keys(CHECK_OUTCOME_VARIANT).sort()).toEqual(['BLOCKED', 'FAILED', 'PASSED']);
    });

    it('reads a link kind from the URL as customers unless it names items', () => {
        expect(linkKindOf('ITEM')).toBe('ITEM');
        expect(linkKindOf('CUSTOMER')).toBe('CUSTOMER');
        expect(linkKindOf('item')).toBe('CUSTOMER');
        expect(linkKindOf(null)).toBe('CUSTOMER');
        expect(linkKindOf(undefined)).toBe('CUSTOMER');
    });

    it('mints a command id the link body takes', () => {
        const id = newAccountingCommandId();
        expect(id).toMatch(/^acct-[0-9a-f-]{32,36}$/);
        expect(newAccountingCommandId()).not.toBe(id);
    });

    it('gives a server view the shape the API answers, dates as text', () => {
        const at = new Date('2026-12-14T10:00:00.000Z');
        expect(toWire({ at, nested: [{ at }], n: 1, none: null })).toEqual({
            at: '2026-12-14T10:00:00.000Z',
            nested: [{ at: '2026-12-14T10:00:00.000Z' }],
            n: 1,
            none: null,
        });
    });
});

describe('the connections page', () => {
    it('reads disabled connections too, through the route’s own query', () => {
        expect(CrmAccountingConnectionListQuery.parse(queryOf(CONNECTIONS_LIST_PATH))).toEqual({ includeDisabled: true });
    });

    it('names one connection and its check', () => {
        expect(connectionPath('c 1')).toBe('/admin/crm/accounting-connections/c%201');
        expect(connectionPath('c1', true)).toBe('/admin/crm/accounting-connections/c1/capability-check');
    });

    it('orders the results as the check runs them and invents none', () => {
        const out = resultsInCheckOrder([
            { checkId: 'INVOICE_CREATE', outcome: 'BLOCKED', code: 'NO_AUTHORIZED_TEST_COMPANY' },
            { checkId: 'CUSTOMERS_LIST', outcome: 'PASSED', code: null },
            { checkId: 'ITEMS_LIST', outcome: 'FAILED', code: 'UNEXPECTED_SHAPE' },
        ]);
        expect(out.map((r) => r.checkId)).toEqual(['CUSTOMERS_LIST', 'ITEMS_LIST', 'INVOICE_CREATE']);
        expect(CRM_ACCOUNTING_CHECK_IDS.indexOf('CUSTOMERS_LIST')).toBeLessThan(CRM_ACCOUNTING_CHECK_IDS.indexOf('INVOICE_CREATE'));
    });

    it('builds the create body the route takes, or says what is missing', () => {
        expect(createConnectionBody({ provider: null, connectionLabel: 'Book' })).toEqual({ ok: false, missing: 'provider' });
        expect(createConnectionBody({ provider: 'FIXTURE', connectionLabel: '   ' })).toEqual({ ok: false, missing: 'label' });
        const built = createConnectionBody({ provider: 'FIXTURE', connectionLabel: '  Test book  ' });
        expect(built).toEqual({ ok: true, body: { provider: 'FIXTURE', connectionLabel: 'Test book' } });
        if (built.ok) expect(CrmAccountingConnectionCreateBody.parse(built.body)).toEqual(built.body);
        const long = createConnectionBody({ provider: 'NULA', connectionLabel: 'x'.repeat(200) });
        expect(long.ok && long.body.connectionLabel.length).toBe(CONNECTION_LABEL_MAX);
    });

    it('sends a change with the version on screen, as the route takes it', () => {
        const body = connectionChangeBody({ version: 4 }, { writesEnabled: true });
        expect(body).toEqual({ expectedVersion: 4, writesEnabled: true });
        expect(CrmAccountingConnectionUpdateBody.parse(body)).toEqual(body);
        expect(CrmAccountingConnectionUpdateBody.parse(connectionChangeBody({ version: 1 }, { disabled: true, connectionLabel: 'B' }))).toEqual({
            expectedVersion: 1,
            disabled: true,
            connectionLabel: 'B',
        });
    });

    it('calls a connection in use until it is stopped', () => {
        expect(connectionInUse({ disabledAt: null })).toBe(true);
        expect(connectionInUse({ disabledAt: '2026-12-14T10:00:00.000Z' })).toBe(false);
    });
});

describe('finance’s links page', () => {
    it('names a page of the book, which the route’s query reads back', () => {
        const path = bookPagePath('c1', 'ITEM', 3);
        expect(path).toBe('/crm/finance/accounting/c1/provider-records?kind=ITEM&page=3');
        expect(CrmAccountingProviderRecordsQuery.parse(queryOf(path))).toEqual({ kind: 'ITEM', page: 3 });
        expect(queryOf(bookPagePath('c1', 'CUSTOMER', 0)).page).toBe('1');
    });

    it('names a page of links, or one record’s link, which the route’s query reads back', () => {
        const page = linkListPath('c1', 'CUSTOMER', { cursor: 'k-9' });
        expect(CrmAccountingLinkListQuery.parse(queryOf(page))).toEqual({ kind: 'CUSTOMER', limit: LINK_PAGE_SIZE, cursor: 'k-9' });
        const one = linkListPath('c1', 'ITEM', { localId: 'prod-1' });
        expect(CrmAccountingLinkListQuery.parse(queryOf(one))).toEqual({ kind: 'ITEM', limit: 1, localId: 'prod-1' });
        expect(linkCommandPath('c 1')).toBe('/crm/finance/accounting/c%201/links');
    });

    it('takes the book’s ids as the server does', () => {
        expect(externalIdProblem('CUSTOMER', '')).toBe('required');
        expect(externalIdProblem('CUSTOMER', ' 1042 ')).toBeNull();
        expect(externalIdProblem('CUSTOMER', '10-42')).toBe('invalid');
        expect(externalIdProblem('ITEM', 'SKU-7.a_b')).toBeNull();
        expect(externalIdProblem('ITEM', '-SKU')).toBe('invalid');
        expect(externalIdProblem('ITEM', 'x'.repeat(65))).toBe('invalid');
    });

    const draft = (over: Partial<LinkDraft> = {}): LinkDraft => ({
        kind: 'CUSTOMER',
        localId: 'acc-1',
        externalId: ' 1042 ',
        expectedLinkId: null,
        ...over,
    });

    it('builds the link body the route takes, or says what is missing', () => {
        expect(linkBody(draft({ localId: null }), 'acct-0000000000')).toEqual({ ok: false, missing: 'record' });
        expect(linkBody(draft({ externalId: ' ' }), 'acct-0000000000')).toEqual({ ok: false, missing: 'required' });
        expect(linkBody(draft({ externalId: 'abc' }), 'acct-0000000000')).toEqual({ ok: false, missing: 'invalid' });
        const built = linkBody(draft({ expectedLinkId: 'link-1' }), 'acct-0000000000');
        expect(built).toEqual({
            ok: true,
            body: { kind: 'CUSTOMER', localId: 'acc-1', externalId: '1042', expectedLinkId: 'link-1', commandId: 'acct-0000000000' },
        });
        if (built.ok) expect(CrmAccountingLinkBody.parse(built.body)).toEqual(built.body);
    });

    it('builds the unlink body: the link on screen, removed', () => {
        const body = unlinkBody('ITEM', { linkId: 'link-2', localId: 'prod-1' }, 'acct-1111111111');
        expect(body).toEqual({ kind: 'ITEM', localId: 'prod-1', externalId: null, expectedLinkId: 'link-2', commandId: 'acct-1111111111' });
        expect(CrmAccountingLinkBody.parse(body)).toEqual(body);
    });

    it('keeps one command id while the change is the same, and mints one when it differs', () => {
        let n = 0;
        const mint = () => `acct-${++n}`;
        const first = commandFor(null, draft(), mint);
        expect(first.id).toBe('acct-1');
        expect(commandFor(first, draft({ externalId: '1042' }), mint)).toBe(first);
        expect(commandFor(first, draft({ externalId: '1043' }), mint).id).toBe('acct-2');
        expect(commandFor(first, draft({ expectedLinkId: 'link-1' }), mint).id).toBe('acct-3');
        expect(commandFor(first, draft({ localId: 'acc-2' }), mint).id).toBe('acct-4');
        expect(commandFor(first, draft({ kind: 'ITEM' }), mint).id).toBe('acct-5');
    });
});
