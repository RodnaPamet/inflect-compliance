/**
 * The payroll routes (Inflect Business P23): each asks its key before the
 * usecase, hands over exactly what a strict body or query says, answers 201
 * for what it made and 200 for a replay, takes a command id from the body or
 * the header, and is kept by no cache. The usecases themselves are proved
 * against the database in `tests/integration/erp-payroll-*.test.ts`.
 */
import { strictMock } from '../../../helpers/strict-mock';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const getTenantCtxMock = jest.fn<any, [unknown, unknown]>();
jest.mock('@/app-layer/context', () => ({
    getTenantCtx: (params: unknown, req: unknown) => getTenantCtxMock(params, req),
}));
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntryOrQueue: jest.fn(async () => ({ recorded: 'chain' as const, auditId: 'audit-x' })),
        appendAuditEntry: jest.fn(async () => ({ id: 'audit-x', entryHash: 'hash-x', previousHash: null })),
    }),
);

const mockCalls: Array<{ fn: string; args: unknown[] }> = [];
let mockReplay = false;
/** Every usecase of one file, answering with its own name. */
const mockUsecases = (file: string, actual: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(
        Object.entries(actual).map(([name, value]) => [
            name,
            typeof value !== 'function' ? value : async (_ctx: unknown, ...args: unknown[]) => {
                mockCalls.push({ fn: `${file}.${name}`, args });
                return { from: name, body: 'a,b', mimeType: 'text/csv', fileName: 'x.csv', replayed: mockReplay, written: !mockReplay, items: [{ outcome: mockReplay ? 'EXISTING' : 'CREATED' }] };
            },
        ]),
    );
jest.mock('@/app-layer/usecases/erp/hr/payroll/rule-reviews', () => mockUsecases('rule-reviews', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/rule-reviews')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/profiles', () => mockUsecases('profiles', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/profiles')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/overtime-agreements', () => mockUsecases('overtime-agreements', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/overtime-agreements')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/overtime-book', () => mockUsecases('overtime-book', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/overtime-book')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/posting-maps', () => mockUsecases('posting-maps', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/posting-maps')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/pay-terms', () => mockUsecases('pay-terms', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/pay-terms')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/components', () => mockUsecases('components', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/components')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/reliefs', () => mockUsecases('reliefs', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/reliefs')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/runs', () => mockUsecases('runs', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/runs')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/run-views', () => mockUsecases('run-views', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/run-views')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/run-decisions', () => mockUsecases('run-decisions', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/run-decisions')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/run-posting', () => mockUsecases('run-posting', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/run-posting')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/verify', () => mockUsecases('verify', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/verify')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/shared-totals', () => mockUsecases('shared-totals', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/shared-totals')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/instructions', () => mockUsecases('instructions', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/instructions')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/instruction-payments', () => mockUsecases('instruction-payments', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/instruction-payments')));
jest.mock('@/app-layer/usecases/erp/hr/payroll/payslips', () => mockUsecases('payslips', jest.requireActual('@/app-layer/usecases/erp/hr/payroll/payslips')));

import { getPermissionsForRole } from '@/lib/permissions';
import { callPayroll, loadPayrollHandlers, payrollRoute, payrollRouteName, PAYROLL_ROUTES, type PayrollRoute, type PayrollRouteKey } from '../../../helpers/erp-payroll-routes';

const ALL_KEYS = [...new Set(PAYROLL_ROUTES.flatMap((r) => r.keys))];
/** An owner's context holding only these of the keys payroll asks. */
function ctx(held: readonly PayrollRouteKey[]) {
    const base = getPermissionsForRole('OWNER');
    const has = (key: PayrollRouteKey) => held.includes(key);
    return {
        requestId: 'req-1', userId: 'user-1', tenantId: 'tenant-A', tenantSlug: 'acme', role: 'OWNER', heldModules: ['ERP'],
        permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: false },
        appPermissions: {
            ...base,
            erp_hr: {
                ...base.erp_hr, view: has('erp_hr.view'), team_view: has('erp_hr.team_view'), payroll_prepare: has('erp_hr.payroll_prepare'),
                payroll_approve: has('erp_hr.payroll_approve'),
            },
            erp_accounting: { ...base.erp_accounting, view: has('erp_accounting.view'), accounting_manage: has('erp_accounting.accounting_manage') },
        },
    };
}
const call = (r: PayrollRoute, over: Omit<Parameters<typeof callPayroll>[1], 'slug'> = {}) => callPayroll(r, { slug: 'acme', ...over });
const table = PAYROLL_ROUTES.map((r) => [payrollRouteName(r), r] as const);
const withBody = table.filter(([, r]) => r.body !== undefined);
const COMMANDS = ['POST profiles', 'POST employments/[employmentId]/components', 'POST runs', 'POST corrections', 'POST runs/[runId]/payments'];

let onDisk: string[] = [];
beforeAll(async () => {
    onDisk = await loadPayrollHandlers();
});
beforeEach(() => {
    mockCalls.length = 0;
    mockReplay = false;
    getTenantCtxMock.mockReset();
    getTenantCtxMock.mockResolvedValue(ctx(ALL_KEYS));
});

it('names every payroll handler on disk, once', () => {
    expect(PAYROLL_ROUTES.map(payrollRouteName).sort()).toEqual(onDisk);
    expect(onDisk.length).toBeGreaterThan(25);
});

describe('each route', () => {
    it.each(table)('%s asks its key before the usecase, and no other', async (_name, r) => {
        getTenantCtxMock.mockResolvedValue(ctx(ALL_KEYS.filter((k) => !r.keys.includes(k))));
        expect((await call(r)).status).toBe(403);
        expect(mockCalls).toEqual([]);
        for (const key of r.keys) {
            getTenantCtxMock.mockResolvedValue(ctx([key]));
            expect((await call(r)).status).toBeLessThan(300);
        }
        expect(mockCalls).toHaveLength(r.keys.length);
    });

    it.each(table)('%s hands over what it was asked, answers what it got, and is not cached', async (_name, r) => {
        const res = await call(r);
        expect(res.status).toBe(r.creates ? 201 : 200);
        expect(res.headers.get('cache-control')).toBe('private, no-store');
        expect(mockCalls).toEqual([{ fn: r.usecase, args: r.args }]);
        if (r.file) return expect([await res.text(), res.headers.get('content-type')]).toEqual(['a,b', 'text/csv']);
        expect(await res.json()).toMatchObject({ from: r.usecase.split('.')[1], replayed: false, written: true, items: [{ outcome: 'CREATED' }] });
    });

    it.each(table)('%s answers 200 for what had already been done', async (_name, r) => {
        mockReplay = true;
        expect((await call(r)).status).toBe(200);
    });
});

describe('what a request may say', () => {
    it.each(withBody)('%s refuses a workspace, a person or a status in its body', async (_name, r) => {
        for (const extra of [{ tenantId: 'tenant-B' }, { preparedByUserId: 'user-2' }, { status: 'APPROVED' }, { totals: {} }]) {
            expect((await call(r, { body: { ...r.body, ...extra } })).status).toBe(400);
        }
        expect(mockCalls).toEqual([]);
    });

    // Amounts to pay for a whole run name no instruction, so nothing in that body is required.
    it.each(withBody.filter(([name]) => name !== 'POST runs/[runId]/payments'))('%s refuses a body with a part missing', async (name, r) => {
        const optional = ['commandId', 'accrualOn', 'note', 'toPeriod', 'acknowledgeIsolated', 'acknowledgeSmallGroup'];
        const required = Object.keys(r.body ?? {}).filter((k) => !optional.includes(k) || name === 'POST components/[componentId]/end');
        expect(required.length).toBeGreaterThan(0);
        for (const field of required) {
            const body = Object.fromEntries(Object.entries(r.body ?? {}).filter(([k]) => k !== field));
            expect([field, (await call(r, { body })).status]).toEqual([field, 400]);
        }
        expect(mockCalls).toEqual([]);
    });

    it.each(table.filter(([, r]) => r.query !== undefined))('%s refuses a query it does not know, and one naming no book', async (_name, r) => {
        expect((await call(r, { query: { ...r.query, tenantId: 'tenant-B' } })).status).toBe(400);
        expect((await call(r, { query: {} })).status).toBe(400);
        expect(mockCalls).toEqual([]);
    });

    it.each([
        ['POST employments/[employmentId]/components', { amount: 100 }],
        ['POST employments/[employmentId]/components', { componentKind: 'GIFT' }],
        ['POST employments/[employmentId]/components', { fromPeriod: '2026-13' }],
        ['POST profiles', { occupationFloors: { '2': 1200 } }],
        ['POST profiles', { occupationFloors: { '10': '1200.00' } }],
        ['POST profiles', { overtimeBp: 50.5 }],
        ['POST rules', { rulesetHash: 'not-a-hash' }],
        ['POST rules', { verdict: 'MAYBE' }],
        ['PUT posting-map', { accounts: { WAGES_EXPENSE: 'account-1' } }],
        ['PUT posting-map', { accounts: { ...(payrollRoute('PUT posting-map').body?.accounts as object), CASH: 'account-1' } }],
        ['POST runs', { paymentOn: '31.07.2026' }],
        ['POST runs', { periodCode: '2026-7' }],
        ['POST runs/[runId]/approve', { resultsHash: 'x' }],
        ['POST runs/[runId]/approve', { acknowledgeIsolated: 'yes' }],
        ['POST runs/[runId]/discard', { discardCode: 'BORED' }],
        ['POST runs/[runId]/submit', { expectedVersion: 0 }],
    ])('%s refuses %j', async (name, change) => {
        const r = payrollRoute(name);
        expect((await call(r, { body: { ...r.body, ...change } })).status).toBe(400);
        expect(mockCalls).toEqual([]);
    });
});

describe('a command id', () => {
    const withoutId = (r: PayrollRoute) => Object.fromEntries(Object.entries(r.body ?? {}).filter(([k]) => k !== 'commandId'));
    const idOf = () => (mockCalls[0].args.at(-1) as { commandId: string }).commandId;

    it.each(COMMANDS)('%s takes it from the header, the body first, and leaves a missing one to the usecase', async (name) => {
        const r = payrollRoute(name);
        const asked: string[] = [];
        for (const request of [
            { body: withoutId(r), headers: { 'Idempotency-Key': 'from-the-header' } },
            { body: r.body, headers: { 'Idempotency-Key': 'from-the-header' } },
            { body: withoutId(r) },
        ]) {
            mockCalls.length = 0;
            await call(r, request);
            asked.push(idOf());
        }
        expect(asked).toEqual(['from-the-header', 'command-0001', '']);
    });

    it('is taken by no other route', () => {
        expect(withBody.filter(([, r]) => 'commandId' in (r.body ?? {})).map(([name]) => name)).toEqual(COMMANDS);
    });
});
