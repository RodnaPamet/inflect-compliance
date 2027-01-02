/**
 * The employment register and one employment's record (Inflect Business
 * P22.1/P22.2), rendered.
 *
 *   Restricted data  the pay tab, the identity record and the prepared
 *                    record are not on the page, and never asked for, without
 *                    the key; the identity record only once it is asked for.
 *   Next step        a register record offers exactly the steps its `can`
 *                    allows, and no hand-over while handing over is paused.
 *   Ready to work    a hire that may not start says why.
 *   Lost answer      sending again carries the same command id and version.
 *   Stale record     is read again and the person asked again, never retried
 *                    for them.
 *   Refusal          the refused record and the one that answers it are both
 *                    on the page.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params) for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp/hr',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

jest.mock('@/components/ui/user-combobox', () => ({
    useTenantMembers: () => ({ data: [{ id: 'u-bo', name: 'Bo Ivanov', email: 'bo@example.test' }] }),
    UserCombobox: ({ id }: { id: string }) => <span data-testid={id} />,
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({
        id,
        options,
        selected,
        setSelected,
        buttonProps,
    }: {
        id?: string;
        options: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
        buttonProps?: { id?: string };
    }) => (
        <select
            data-testid={id ?? buttonProps?.id}
            value={selected?.value ?? '__none'}
            onChange={(e) => setSelected(options.find((o) => o.value === e.target.value) ?? null)}
        >
            <option value="__none">—</option>
            {options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    ),
}));

jest.mock('@/components/ui/async-combobox', () => ({
    AsyncCombobox: ({ id, onChange }: { id: string; onChange: (o: unknown) => void }) => (
        <button type="button" data-testid={id} onClick={() => onChange({ value: 'p-ana', label: 'Ana Petrova', meta: { hasLiveEmployment: false } })} />
    ),
}));

jest.mock('@/components/ui/date-picker/date-picker', () => {
    const utils = jest.requireActual('@/components/ui/date-picker/date-utils') as typeof import('@/components/ui/date-picker/date-utils');
    return {
        DatePicker: ({ id, value, onChange }: { id: string; value: Date | null; onChange: (d: Date | null) => void }) => (
            <input data-testid={id} value={utils.toYMD(value) ?? ''} onChange={(e) => onChange(utils.parseYMD(e.target.value))} />
        ),
    };
});

const mockPush = jest.fn();
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => mockPush }));

const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => mockToast,
}));

/** What a read of a path returns (a stored value, else the fallback), every path read, and each re-read. */
const mockSwrStore = new Map<string, unknown>();
const mockSwrPaths: string[] = [];
const mockRereads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const { useReducer } = jest.requireActual('react') as typeof import('react');
    return {
        useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
            const [, reread] = useReducer((n: number) => n + 1, 0);
            if (path) mockSwrPaths.push(path);
            const found = path && mockSwrStore.has(path) ? mockSwrStore.get(path) : undefined;
            return {
                data: found !== undefined ? found : options?.fallbackData,
                error: undefined,
                isLoading: false,
                isValidating: false,
                mutate: () => {
                    if (path) mockRereads.push(path);
                    reread();
                    return Promise.resolve();
                },
            };
        },
    };
});

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { EmploymentClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/[employmentId]/EmploymentClient';
import type { EmploymentTab } from '@/app/t/[tenantSlug]/(app)/erp/hr/[employmentId]/tabs';
import { hrListPath } from '@/app/t/[tenantSlug]/(app)/erp/hr/filter-defs';
import { HrRegisterClient } from '@/app/t/[tenantSlug]/(app)/erp/hr/HrRegisterClient';
import type {
    ContractVersionView,
    EmploymentDetail,
    EmploymentEventView,
    EmploymentRow,
    HrAccess,
    PayView,
    RegisterFileState,
    StatutoryView,
    SubmissionView,
} from '@/lib/erp/hr/wire';

// Made up: a valid checksum and nobody's number.
const EGN = '7501010010';
const SHA = 'a'.repeat(64);
const DETAIL = '/erp/hr/employments/e-1';

const ACCESS: HrAccess = {
    view: true,
    manage: true,
    approve: true,
    team: false,
    payroll: true,
    bank: true,
    medical: false,
    handoffOpen: true,
    timeApprovalOpen: true,
};

const NO_STEPS: SubmissionView['can'] = {
    VALIDATE: false,
    HAND_OFF: false,
    RECEIPT: false,
    AWAIT_EVIDENCE: false,
    UNKNOWN: false,
    ACCEPTED: false,
    REJECTED: false,
    EMPLOYEE_COPY: false,
    CANCEL: false,
    APPROVE: false,
};

function submission(over: Partial<SubmissionView> = {}): SubmissionView {
    return {
        id: 's-1',
        attempt: 1,
        submissionKind: 'INITIAL',
        correctsAttempt: null,
        status: 'DRAFT',
        submitBy: '2026-12-31',
        preparedByName: 'Bo Ivanov',
        approvedByName: null,
        approvedAt: null,
        handedOffAt: null,
        portalReference: null,
        receivedOn: null,
        protocolReference: null,
        protocolOn: null,
        protocolSha256: null,
        outcomeCode: null,
        registerRefusalText: null,
        registerRefusalTextWithheld: false,
        remediateBy: null,
        employeeCopyOn: null,
        version: 1,
        can: NO_STEPS,
        ...over,
    };
}

function hire(over: Partial<EmploymentEventView> = {}): EmploymentEventView {
    return {
        id: 'ev-1',
        employmentId: 'e-1',
        employmentNumber: 'E-0001',
        employeeName: 'Ana Petrova',
        eventKind: 'HIRE',
        contractRevision: 1,
        occurredOn: '2026-12-28',
        effectiveOn: '2027-01-04',
        submitBy: '2026-12-31',
        correctBy: null,
        deadlineState: 'DUE_SOON',
        terminationGround: null,
        status: 'OPEN',
        escalationReference: null,
        escalatedAt: null,
        prescriptionNumber: null,
        prescriptionOn: null,
        version: 1,
        submissions: [],
        prepareRefusal: null,
        can: { prepare: false, escalate: false, prescribe: false, cancel: false },
        ...over,
    };
}

const CONTRACT: ContractVersionView = {
    id: 'v-1',
    revision: 1,
    changeKind: 'INITIAL',
    correctsRevision: null,
    corrected: false,
    inForce: true,
    signedOn: '2026-12-28',
    effectiveFrom: '2027-01-04',
    positionTitle: 'Accountant',
    occupationCode: '33133002',
    contractBasis: 'INDEFINITE',
    termEndsOn: null,
    workDays: [1, 2, 3, 4, 5],
    dailyMinutes: 480,
    startMinute: 540,
    breakMinutes: 60,
    annualLeaveDays: 20,
    registerBasis: '001',
    activityCode: '6920',
    workplaceCode: '68134',
    hoursBasis: 'DAY',
    createdAt: '2026-12-28T10:00:00.000Z',
};

const FILE: RegisterFileState = { missing: [], problems: [], obstacle: null, replaces: false, late: false, prescribed: false, canWrite: false };

const MAY_NOTHING: EmploymentDetail['can'] = {
    amend: false,
    correct: false,
    start: false,
    terminate: false,
    end: false,
    cancel: false,
    restrict: false,
    linkAccount: false,
    readPay: false,
    readBank: false,
};

function detail(over: Partial<EmploymentDetail> = {}): EmploymentDetail {
    return {
        id: 'e-1',
        employmentNumber: 'E-0001',
        employeeId: 'p-ana',
        employeeName: 'Ana Petrova',
        positionTitle: 'Accountant',
        status: 'PREPARING',
        scheduledStartOn: '2027-01-04',
        actualStartOn: null,
        endedOn: null,
        restricted: false,
        registeredStartOn: null,
        timeZone: 'Europe/Sofia',
        accountUserId: null,
        accountName: null,
        restrictedAt: null,
        restrictionBasis: null,
        version: 3,
        own: false,
        contracts: [CONTRACT],
        events: [hire()],
        startBlocker: 'NOT_SUBMITTED',
        hasStatutoryRecord: true,
        can: MAY_NOTHING,
        ...over,
    };
}

function row(over: Partial<EmploymentRow> = {}): EmploymentRow {
    return {
        id: 'e-1',
        employmentNumber: 'E-0001',
        employeeId: 'p-ana',
        employeeName: 'Ana Petrova',
        positionTitle: 'Accountant',
        status: 'PREPARING',
        scheduledStartOn: '2027-01-04',
        actualStartOn: null,
        endedOn: null,
        restricted: false,
        nextDeadline: { eventId: 'ev-1', kind: 'HIRE', dueOn: '2026-12-31', state: 'DUE_SOON' },
        ...over,
    };
}

function jsonResponse(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}
const lostAnswer = async (): Promise<Response> => {
    throw new TypeError('Failed to fetch');
};
const STALE = { error: { code: 'CONFLICT', message: 'Changed meanwhile.', details: { reason: 'ERP_STALE_VERSION' } } };

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
let answers: Array<() => Promise<Response>>;
const sent = () =>
    (fetchMock.mock.calls as Array<[string, RequestInit]>).map(([url, init]) => ({ url, method: init.method, body: JSON.parse(String(init.body)) as Record<string, unknown> }));

beforeEach(() => {
    mockSwrStore.clear();
    mockSwrPaths.length = 0;
    mockRereads.length = 0;
    mockPush.mockClear();
    answers = [];
    fetchMock = jest.fn(async () => {
        const next = answers.shift();
        if (!next) throw new Error('no answer left');
        return next();
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    window.history.replaceState(null, '', '/t/acme/erp/hr');
});

afterAll(() => {
    global.fetch = originalFetch;
});

const el = (id: string) => document.getElementById(id);
const text = (id: string) => el(id)?.textContent ?? null;
const type = (id: string, value: string) => fireEvent.change(el(id)!, { target: { value } });
const pickDay = (id: string, day: string) => fireEvent.change(screen.getByTestId(id), { target: { value: day } });
async function click(id: string) {
    await act(async () => {
        fireEvent.click(el(id)!);
        await new Promise((r) => setTimeout(r, 0));
    });
}

function show(d: EmploymentDetail, access: HrAccess = ACCESS, tab: EmploymentTab = 'overview') {
    mockSwrStore.set(DETAIL, d);
    render(<EmploymentClient employmentId="e-1" access={access} initialTab={tab} />);
}

describe('the lists', () => {
    const EMPLOYMENTS = hrListPath('employments', {});
    const DEADLINES = hrListPath('deadlines', {});

    it('shows each employment with its nearest deadline, and opens one', () => {
        mockSwrStore.set(EMPLOYMENTS, { items: [row(), row({ id: 'e-2', employmentNumber: 'E-0002', employeeName: null, restricted: true, nextDeadline: null })], nextCursor: null });
        render(<HrRegisterClient access={ACCESS} initialView="employments" initialFilters={{}} />);
        const table = within(screen.getByTestId('erp-hr-employments-table'));
        expect(table.getAllByText('Ana Petrova').length).toBeGreaterThan(0);
        expect(table.getAllByText('Due soon').length).toBeGreaterThan(0);
        expect(table.getAllByText('Name not available').length).toBeGreaterThan(0);
        expect(table.getAllByText('Restricted').length).toBeGreaterThan(0);
        fireEvent.click(table.getAllByText('Ana Petrova')[0]);
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/hr/e-1');
    });

    it('switches to the open register deadlines and keeps the view in the URL', () => {
        mockSwrStore.set(EMPLOYMENTS, { items: [], nextCursor: null });
        mockSwrStore.set(DEADLINES, { items: [hire({ deadlineState: 'LATE', submissions: [submission({ status: 'RECEIVED' })] })], nextCursor: null });
        render(<HrRegisterClient access={ACCESS} initialView="employments" initialFilters={{}} />);
        fireEvent.click(el('erp-hr-view-deadlines')!);
        const table = within(screen.getByTestId('erp-hr-deadlines-table'));
        expect(table.getAllByText('Late').length).toBeGreaterThan(0);
        expect(table.getAllByText('Received by the register').length).toBeGreaterThan(0);
        expect(window.location.search).toBe('?view=deadlines');
    });

    it('offers a new employment only to somebody who may manage and read pay', () => {
        mockSwrStore.set(EMPLOYMENTS, { items: [], nextCursor: null });
        render(<HrRegisterClient access={{ ...ACCESS, payroll: false }} initialView="employments" initialFilters={{}} />);
        expect(el('erp-hr-new-open')).toBeNull();
        expect(el('erp-hr-create-needs-payroll')).not.toBeNull();
        cleanup();
        render(<HrRegisterClient access={{ ...ACCESS, manage: false }} initialView="employments" initialFilters={{}} />);
        expect(el('erp-hr-new-open')).toBeNull();
        expect(el('erp-hr-create-needs-payroll')).toBeNull();
    });
});

describe('a new employment', () => {
    it('says what is missing, then sends the same employment again under the same key', async () => {
        mockSwrStore.set(hrListPath('employments', {}), { items: [], nextCursor: null });
        mockSwrStore.set('/erp/hr/employers', { authorities: [], books: [{ id: 'b-1', code: 'MAIN', entityLabel: 'Example Ltd' }] });
        render(<HrRegisterClient access={ACCESS} initialView="employments" initialFilters={{}} />);
        await click('erp-hr-new-open');
        await click('erp-hr-new-submit');
        expect(text('erp-hr-new-error')).toBe('Choose the person.');
        fireEvent.click(screen.getByTestId('erp-hr-new-person'));
        pickDay('erp-hr-new-signed', '2026-12-28');
        pickDay('erp-hr-new-effective', '2027-01-04');
        type('erp-hr-new-position', 'Accountant');
        type('erp-hr-new-occupation', '33133002');
        type('erp-hr-new-salary', '1500,50');
        await click('erp-hr-new-submit');
        expect(text('erp-hr-new-error')).toBe('Confirm that this is a private-sector labour contract.');
        expect(sent()).toEqual([]);
        await click('erp-hr-new-profile');

        answers.push(lostAnswer, async () => jsonResponse(200, detail({ id: 'e-9' })));
        await click('erp-hr-new-submit');
        expect(el('erp-hr-new-no-answer')).not.toBeNull();
        expect(text('erp-hr-new-submit')).toBe('Send again');
        await click('erp-hr-new-submit');

        const [first, second] = sent();
        expect(second).toEqual(first);
        expect(first.url).toBe('/api/t/acme/erp/hr/employments');
        expect(first.body).toMatchObject({
            bookId: 'b-1',
            employeeId: 'p-ana',
            profile: 'PRIVATE_SECTOR_LABOUR_CONTRACT',
            contract: { baseSalary: '1500.50', salaryCurrency: 'EUR', workDays: [1, 2, 3, 4, 5], dailyMinutes: 480, startMinute: 540, termEndsOn: null },
        });
        expect(first.body.createKey).toEqual(expect.stringMatching(/^hr-/));
        expect(first.body).not.toHaveProperty('statutory');
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/hr/e-9');
    });
});

describe('restricted data', () => {
    const PAY: PayView = { items: [{ revision: 1, effectiveFrom: '2027-01-04', baseSalary: '1500.00', currency: 'EUR', inForce: true }] };
    const RECORD: StatutoryView = {
        employeeId: 'p-ana',
        statutoryName: 'Ana Petrova Example',
        identifierKind: 'EGN',
        personalIdentifier: EGN,
        bankIban: '••••1234',
        bankIbanMasked: true,
        version: 2,
    };

    it('has no pay tab, and asks for no pay, identity or prepared record, without access to pay', () => {
        mockSwrStore.set(`${DETAIL}/pay`, PAY);
        mockSwrStore.set(`${DETAIL}/statutory`, RECORD);
        const seen = detail({ events: [hire({ submissions: [submission({ status: 'REJECTED', outcomeCode: 'OTHER', registerRefusalTextWithheld: true })] })] });
        // The tab named in the URL is no way in either.
        show(seen, { ...ACCESS, payroll: false, bank: false }, 'pay');
        expect(screen.queryByText('Pay')).toBeNull();
        expect(el('erp-hr-pay')).toBeNull();
        cleanup();
        show(seen, { ...ACCESS, payroll: false, bank: false }, 'register');
        expect(el('erp-hr-record-s-1')).toBeNull();
        expect(text('erp-hr-outcome-s-1')).toContain('Reading it needs access to pay.');
        expect(new Set(mockSwrPaths)).toEqual(new Set([DETAIL]));
        expect(document.body.textContent).not.toContain('1500');
        expect(document.body.textContent).not.toContain(EGN);
    });

    it('shows pay to a payroll reader, and the identity record only once they ask, the account in part', async () => {
        mockSwrStore.set(`${DETAIL}/pay`, PAY);
        mockSwrStore.set(`${DETAIL}/statutory`, RECORD);
        show(detail({ can: { ...MAY_NOTHING, readPay: true } }), { ...ACCESS, bank: false }, 'pay');
        expect(text('erp-hr-pay-versions')).toContain('€1,500.00');
        expect(mockSwrPaths).not.toContain(`${DETAIL}/statutory`);
        expect(document.body.textContent).not.toContain(EGN);
        await click('erp-hr-statutory-show');
        expect(mockSwrPaths).toContain(`${DETAIL}/statutory`);
        expect(text('erp-hr-statutory')).toContain(EGN);
        expect(text('erp-hr-statutory-iban')).toBe('••••1234');
        expect(el('erp-hr-iban-masked')).not.toBeNull();

        // Without the bank key the account is not in the form, and the change does not carry it.
        await click('erp-hr-statutory-edit');
        type('erp-hr-statutory-form-name', 'Ana Petrova Sample');
        answers.push(async () => jsonResponse(200, RECORD));
        await click('erp-hr-statutory-form-submit');
        expect(sent()).toEqual([
            {
                url: '/api/t/acme/erp/hr/employments/e-1/statutory',
                method: 'PUT',
                body: { statutoryName: 'Ana Petrova Sample', identifierKind: 'EGN', personalIdentifier: EGN, expectedVersion: 2 },
            },
        ]);
    });

    it('tells somebody reading their own employment that a colleague changes it, and offers no edit of its record', async () => {
        mockSwrStore.set(`${DETAIL}/pay`, PAY);
        mockSwrStore.set(`${DETAIL}/statutory`, RECORD);
        show(detail({ own: true, can: { ...MAY_NOTHING, readPay: true } }), ACCESS, 'pay');
        expect(text('erp-hr-own')).toContain('This is your own employment');
        expect(text('erp-hr-pay-versions')).toContain('€1,500.00');
        await click('erp-hr-statutory-show');
        expect(text('erp-hr-statutory')).toContain(EGN);
        expect(el('erp-hr-statutory-edit')).toBeNull();
        show(detail());
        expect(document.querySelectorAll('#erp-hr-own')).toHaveLength(1);
    });

    it('sends no pay field with an amendment by somebody who may not read pay', async () => {
        show(detail({ can: { ...MAY_NOTHING, amend: true } }), { ...ACCESS, payroll: false, bank: false });
        await click('erp-hr-open-amend');
        expect(el('erp-hr-contract-salary')).toBeNull();
        pickDay('erp-hr-contract-signed', '2027-02-01');
        pickDay('erp-hr-contract-effective', '2027-02-01');
        answers.push(async () => jsonResponse(200, {}));
        await click('erp-hr-contract-submit');
        const terms = sent()[0].body.terms as Record<string, unknown>;
        expect(terms).toMatchObject({ positionTitle: 'Accountant', signedOn: '2027-02-01' });
        // The codes carry on; the change's own ground is asked for again.
        expect(terms).toMatchObject({ registerBasis: null, activityCode: '6920', workplaceCode: '68134', hoursBasis: 'DAY' });
        expect(terms).not.toHaveProperty('baseSalary');
        expect(terms).not.toHaveProperty('salaryCurrency');
    });
});

describe('ready to work', () => {
    it.each([
        ['NOT_SUBMITTED', 'The register has not been told about the hire yet.'],
        ['NO_PROTOCOL', 'The register has not answered with a protocol yet.'],
        ['REFUSED', 'The register refused the hire. A corrected record is needed first.'],
        ['NO_EMPLOYEE_COPY', 'The person has not been given their copy yet.'],
    ] as const)('says why a person may not start: %s', (startBlocker, sentence) => {
        show(detail({ startBlocker }));
        expect(text('erp-hr-start-blocker')).toContain('Not ready to start work');
        expect(text('erp-hr-start-blocker')).toContain(sentence);
        expect(el('erp-hr-start-ready')).toBeNull();
        expect(el('erp-hr-open-start')).toBeNull();
    });

    it('records the start with the version on screen once nothing holds it', async () => {
        show(detail({ status: 'READY_TO_START', startBlocker: null, registeredStartOn: '2027-01-04', can: { ...MAY_NOTHING, start: true } }));
        expect(el('erp-hr-start-ready')).not.toBeNull();
        await click('erp-hr-open-start');
        answers.push(async () => jsonResponse(200, {}));
        await click('erp-hr-start-submit');
        expect(sent()[0]).toMatchObject({ url: '/api/t/acme/erp/hr/employments/e-1/start', body: { actualStartOn: '2027-01-04', expectedVersion: 3 } });
        expect(mockRereads).toContain(DETAIL);
        expect(el('erp-hr-start')).toBeNull();
    });
});

describe('the register record', () => {
    const offered = (id: string) =>
        Array.from(document.querySelectorAll(`[id^="erp-hr-act-"][id$="-${id}"]`)).map((b) => b.id.replace('erp-hr-act-', '').replace(`-${id}`, ''));
    const withRecord = (s: Partial<SubmissionView>) => detail({ events: [hire({ submissions: [submission(s)] })] });

    it.each<[Array<keyof SubmissionView['can']>]>([[['VALIDATE', 'CANCEL']], [['APPROVE', 'CANCEL']], [['HAND_OFF']], [['ACCEPTED', 'REJECTED', 'AWAIT_EVIDENCE', 'UNKNOWN']], [['EMPLOYEE_COPY']], [[]]])(
        'offers exactly the steps the server allows: %j',
        (steps) => {
            show(withRecord({ can: { ...NO_STEPS, ...Object.fromEntries(steps.map((s) => [s, true])) } }), ACCESS, 'register');
            expect(offered('s-1')).toEqual(steps);
        },
    );

    it('offers no hand-over while handing over is paused', () => {
        show(withRecord({ status: 'APPROVED', can: { ...NO_STEPS, HAND_OFF: true, CANCEL: true } }), { ...ACCESS, handoffOpen: false }, 'register');
        expect(offered('s-1')).toEqual(['CANCEL']);
        expect(document.body.textContent).toContain('Handing records to the register is paused.');
    });

    it('approves on its own route, and takes every other step on the steps route', async () => {
        show(withRecord({ status: 'VALIDATED', version: 2, can: { ...NO_STEPS, APPROVE: true } }), ACCESS, 'register');
        await click('erp-hr-act-APPROVE-s-1');
        answers.push(async () => jsonResponse(200, {}));
        await click('erp-hr-step-submit');
        expect(sent()[0]).toMatchObject({ url: '/api/t/acme/erp/hr/submissions/s-1/approval', body: { expectedVersion: 2 } });
    });

    it('hands over under an authority the server offers', async () => {
        mockSwrStore.set('/erp/hr/employers', { books: [], authorities: [{ id: 'a-1', representativeRef: 'POA-1', validTo: '2027-06-30' }] });
        show(withRecord({ status: 'APPROVED', version: 4, can: { ...NO_STEPS, HAND_OFF: true } }), ACCESS, 'register');
        await click('erp-hr-act-HAND_OFF-s-1');
        await click('erp-hr-step-submit');
        expect(text('erp-hr-step-error')).toBe('Choose under which authority it is filed.');
        const picker = screen.getByTestId('erp-hr-step-authority');
        expect(within(picker).getAllByRole('option').map((o) => o.textContent)).toEqual(['—', 'POA-1']);
        fireEvent.change(picker, { target: { value: 'a-1' } });
        answers.push(async () => jsonResponse(200, {}));
        await click('erp-hr-step-submit');
        expect(sent()).toEqual([{ url: '/api/t/acme/erp/hr/submissions/s-1/steps', method: 'POST', body: { step: 'HAND_OFF', authorityId: 'a-1', expectedVersion: 4 } }]);
    });

    it('records an acceptance with the protocol and the start in the register', async () => {
        show(withRecord({ status: 'RECEIVED', version: 6, can: { ...NO_STEPS, ACCEPTED: true } }), ACCESS, 'register');
        await click('erp-hr-act-ACCEPTED-s-1');
        type('erp-hr-step-protocol', 'PR-77');
        pickDay('erp-hr-step-protocol-day', '2026-12-30');
        type('erp-hr-step-protocol-sha', 'nonsense');
        await click('erp-hr-step-submit');
        expect(text('erp-hr-step-error')).toContain('64 characters');
        type('erp-hr-step-protocol-sha', SHA.toUpperCase());
        answers.push(async () => jsonResponse(200, {}));
        await click('erp-hr-step-submit');
        expect(sent()[0].body).toEqual({
            step: 'ACCEPTED',
            protocolReference: 'PR-77',
            protocolOn: '2026-12-30',
            protocolSha256: SHA,
            registeredStartOn: '2027-01-04',
            expectedVersion: 6,
        });
    });

    it('says what a check found, in words', async () => {
        show(withRecord({ can: { ...NO_STEPS, VALIDATE: true } }), ACCESS, 'register');
        await click('erp-hr-act-VALIDATE-s-1');
        answers.push(async () =>
            jsonResponse(409, { error: { code: 'CONFLICT', message: 'Not complete.', details: { reason: 'ERP_HR_RECORD_PROBLEMS', problems: ['PERSONAL_IDENTIFIER_INVALID', 'NOT_A_CODE'] } } }),
        );
        await click('erp-hr-step-submit');
        expect(text('erp-hr-record-problems')).toBe('The personal number is not valid.');
    });

    it('gives up a handed-over record only for a reason that says it never arrived', async () => {
        show(withRecord({ status: 'DISPATCHING', handedOffAt: '2026-12-29T10:00:00.000Z', can: { ...NO_STEPS, CANCEL: true } }), ACCESS, 'register');
        await click('erp-hr-act-CANCEL-s-1');
        expect(within(screen.getByTestId('erp-hr-step-code')).getAllByRole('option').map((o) => o.getAttribute('value'))).toEqual(['__none', 'NOT_SENT', 'NOT_RECEIVED_BY_PORTAL']);
    });

    it('shows a refused record beside the one that answers it, neither replacing the other', () => {
        show(
            detail({
                startBlocker: 'REFUSED',
                events: [
                    hire({
                        submissions: [
                            submission({ status: 'REJECTED', outcomeCode: 'IDENTIFIER_MISMATCH', registerRefusalText: 'Field 7.', remediateBy: '2027-01-05', protocolReference: 'PR-1' }),
                            submission({ id: 's-2', attempt: 2, submissionKind: 'REMEDIATION', correctsAttempt: 1, status: 'DRAFT', can: { ...NO_STEPS, VALIDATE: true } }),
                        ],
                    }),
                ],
            }),
            ACCESS,
            'register',
        );
        expect(text('erp-hr-submission-s-1')).toContain('Refused');
        expect(text('erp-hr-submission-s-1')).toContain('PR-1');
        expect(text('erp-hr-outcome-s-1')).toContain('The person’s number or name does not match');
        expect(text('erp-hr-outcome-s-1')).toContain('Field 7.');
        expect(text('erp-hr-submission-s-2')).toContain('Record 2, answers the refusal of record 1');
        expect(offered('s-1')).toEqual([]);
        expect(offered('s-2')).toEqual(['VALIDATE']);
    });

    it('prepares a record, and says why it cannot be prepared', async () => {
        show(detail({ events: [hire({ can: { prepare: true, escalate: false, prescribe: false, cancel: false } })] }), ACCESS, 'register');
        answers.push(async () => jsonResponse(200, hire()));
        await click('erp-hr-prepare-ev-1');
        expect(sent()).toEqual([]);
        // Nothing typed asks for nothing: the record is made as it always was.
        await click('erp-hr-prepare-submit');
        expect(sent()).toEqual([{ url: '/api/t/acme/erp/hr/events/ev-1/submissions', method: 'POST', body: {} }]);
        expect(mockRereads).toContain(DETAIL);
        cleanup();
        show(detail({ events: [hire({ prepareRefusal: 'ESCALATION_REQUIRED', can: { prepare: false, escalate: true, prescribe: false, cancel: false } })] }), ACCESS, 'register');
        expect(el('erp-hr-prepare-ev-1')).toBeNull();
        expect(text('erp-hr-prepare-refusal-ev-1')).toContain('Record the reference from the labour inspectorate first.');
        expect(el('erp-hr-escalate-ev-1')).not.toBeNull();
    });

    it('names what the next record is: the first one, or a correction of what was registered', () => {
        const can = { prepare: true, escalate: false, prescribe: false, cancel: false };
        show(detail({ events: [hire({ can }), hire({ id: 'ev-2', status: 'REGISTERED', can })] }), ACCESS, 'register');
        expect(text('erp-hr-prepare-ev-1')).toBe('Prepare record');
        expect(text('erp-hr-prepare-ev-2')).toBe('Prepare correction');
    });

    it('says a record taken for filing was handed over, not that it still can be', () => {
        show(withRecord({ status: 'READY', handedOffAt: '2026-12-29T10:00:00.000Z' }), ACCESS, 'register');
        expect(text('erp-hr-submission-s-1')).toContain('Handed over for filing');
        expect(text('erp-hr-submission-s-1')).not.toMatch(/ready to hand over/i);
    });

    it('warns when the prepared record no longer matches what was prepared', async () => {
        const record = {
            employer: { taxpayerId: '000000000', legalName: 'Example Ltd' },
            person: { statutoryName: 'Ana Petrova Example', identifierKind: 'EGN', personalIdentifier: EGN },
            employmentNumber: 'E-0001',
            occurredOn: '2026-12-28',
            effectiveOn: '2027-01-04',
            contract: null,
            terminationGround: null,
            answersProtocol: null,
        };
        mockSwrStore.set('/erp/hr/submissions/s-1/payload', { record, intact: false, file: FILE, files: [] });
        show(withRecord({}), ACCESS, 'register');
        expect(mockSwrPaths).not.toContain('/erp/hr/submissions/s-1/payload');
        await click('erp-hr-record-s-1');
        expect(text('erp-hr-record')).toContain(EGN);
        expect(el('erp-hr-record-altered')).not.toBeNull();
    });
});

describe('the file for the register', () => {
    const withRecord = (s: Partial<SubmissionView>) => detail({ events: [hire({ submissions: [submission(s)] })] });
    const PAYLOAD = '/erp/hr/submissions/s-1/payload';
    const RECORD = {
        employer: { taxpayerId: '000000000', legalName: 'Example Ltd' },
        person: { statutoryName: 'Ana Petrova Example', identifierKind: 'EGN', personalIdentifier: EGN },
        employmentNumber: 'E-0001',
        occurredOn: '2026-12-28',
        effectiveOn: '2027-01-04',
        contract: null,
        terminationGround: null,
        answersProtocol: null,
    };
    async function open(file: Partial<RegisterFileState>, status: SubmissionView['status'] = 'APPROVED') {
        mockSwrStore.set(PAYLOAD, { record: RECORD, intact: true, file: { ...FILE, canWrite: true, ...file }, files: [] });
        show(withRecord({ status }), ACCESS, 'register');
        await click('erp-hr-record-s-1');
    }
    const WRITE = 'erp-official-write-register';

    it('is written from an approved record with nothing in its way, and read again', async () => {
        await open({});
        answers.push(async () => jsonResponse(201, { id: 'f-1', name: 'ETZ000000000.XML' }));
        answers.push(async () => jsonResponse(404, {}));
        await act(async () => {
            fireEvent.click(el(WRITE)!);
            await new Promise((r) => setTimeout(r, 0));
        });
        expect(fetchMock.mock.calls[0]).toEqual(['/api/t/acme/erp/hr/submissions/s-1/file', expect.objectContaining({ method: 'POST', body: '{}' })]);
        expect(mockRereads).toContain(PAYLOAD);
        expect(document.body.textContent).toContain('is not proof that the record was entered');
    });

    it('names each thing missing and each that does not fit, and offers no file', async () => {
        await open({ missing: ['activityCode', 'endReason'], problems: [{ field: 'workinghours', code: 'BAD_VALUE' }] });
        expect(text('erp-register-file-missing')).toContain('Activity code of the work');
        expect(text('erp-register-file-missing')).toContain('Article of law for the end');
        expect(text('erp-register-file-missing')).toContain('Field working hours, in whole hours: not a value the form takes');
        expect(el(WRITE)).toBeNull();
    });

    it('waits for the prescription once the deadline has passed, then says where the file goes', async () => {
        await open({ late: true });
        expect(text('erp-register-file-late')).toContain('only on a prescription');
        expect(el(WRITE)).toBeNull();
        cleanup();
        await open({ late: true, prescribed: true });
        expect(el('erp-register-file-late')).toBeNull();
        expect(text('erp-register-file-carrier')).toContain('NRA office');
        expect(el(WRITE)).not.toBeNull();
    });

    it('says why a record has no file at all, and that one not yet approved gets it later', async () => {
        await open({ obstacle: 'PRIOR_UNKNOWN' });
        expect(text('erp-register-file-obstacle')).toContain('File the correction by hand.');
        expect(el(WRITE)).toBeNull();
        cleanup();
        await open({ canWrite: false }, 'VALIDATED');
        expect(document.body.textContent).toContain('once somebody else has approved the record');
        expect(el(WRITE)).toBeNull();
    });

    it('takes what the end needs, and refuses half a length of service before it is sent', async () => {
        const ending = hire({ eventKind: 'TERMINATION', terminationGround: 'MUTUAL_AGREEMENT', can: { prepare: true, escalate: false, prescribe: false, cancel: false } });
        show(detail({ events: [ending] }), ACCESS, 'register');
        await click('erp-hr-prepare-ev-1');
        const reason = screen.getByTestId('erp-hr-prepare-reason');
        expect(within(reason).getAllByRole('option').map((o) => o.textContent)).toEqual(['—', '002 · чл. 325, ал. 1, т. 1 КТ']);
        fireEvent.change(reason, { target: { value: '002' } });
        type('erp-hr-prepare-leave', '3');
        type('erp-hr-prepare-service-years', '2');
        type('erp-hr-prepare-service-months', '12');
        await click('erp-hr-prepare-submit');
        expect(text('erp-hr-prepare-error')).toContain('up to 11 months');
        expect(sent()).toEqual([]);
        type('erp-hr-prepare-service-months', '4');
        answers.push(async () => jsonResponse(200, hire()));
        await click('erp-hr-prepare-submit');
        expect(sent()[0].body).toEqual({ end: { reasonCode: '002', usedLeaveDays: 3, serviceTime: '020400' } });
    });

    it('asks why an accepted record changes, with the day, and can forget what the last one said', async () => {
        const can = { prepare: true, escalate: false, prescribe: false, cancel: false };
        show(detail({ events: [hire({ status: 'REGISTERED', can, submissions: [submission({ status: 'ACCEPTED' })] })] }), ACCESS, 'register');
        await click('erp-hr-prepare-ev-1');
        fireEvent.change(screen.getByTestId('erp-hr-prepare-because'), { target: { value: 'GARNISHMENT_RECEIVED' } });
        await click('erp-hr-prepare-submit');
        expect(text('erp-hr-prepare-error')).toContain('Add the day it happened.');
        pickDay('erp-hr-prepare-because-on', '2027-01-04');
        await click('erp-hr-prepare-fresh');
        answers.push(async () => jsonResponse(200, hire()));
        await click('erp-hr-prepare-submit');
        expect(sent()[0].body).toEqual({ names: null, garnishment: null, because: { kind: 'GARNISHMENT_RECEIVED', on: '2027-01-04' } });
    });

    it('records the prescription of a late record with the version on screen', async () => {
        const can = { prepare: false, escalate: false, prescribe: true, cancel: false };
        show(detail({ events: [hire({ deadlineState: 'LATE', can, version: 4 })] }), ACCESS, 'register');
        expect(text('erp-hr-late-ev-1')).toContain('prescription of the labour inspectorate');
        await click('erp-hr-prescribe-ev-1');
        type('erp-hr-prescribe-number', 'PR-17');
        await click('erp-hr-prescribe-submit');
        expect(text('erp-hr-prescribe-error')).toContain('Add the date of the prescription.');
        pickDay('erp-hr-prescribe-day', '2027-01-04');
        answers.push(async () => jsonResponse(200, hire()));
        await click('erp-hr-prescribe-submit');
        expect(sent()).toEqual([
            { url: '/api/t/acme/erp/hr/events/ev-1/prescription', method: 'POST', body: { prescriptionNumber: 'PR-17', prescriptionOn: '2027-01-04', expectedVersion: 4 } },
        ]);
    });

    it('names what is not filed from here', () => {
        show(detail(), ACCESS, 'register');
        expect(text('erp-register-limits')).toContain('The start of work has no record of its own.');
        expect(text('erp-register-limits')).toContain('A management contract is not an employment');
    });
});

describe('sending a change', () => {
    async function openAmendment() {
        show(detail({ can: { ...MAY_NOTHING, amend: true, readPay: true } }));
        await click('erp-hr-open-amend');
        pickDay('erp-hr-contract-signed', '2027-02-01');
        pickDay('erp-hr-contract-effective', '2027-02-01');
        type('erp-hr-contract-position', 'Chief accountant');
    }

    it('sends a change whose answer was lost again under the same id and version, even after a newer read', async () => {
        await openAmendment();
        answers.push(lostAnswer, async () => jsonResponse(200, {}));
        await click('erp-hr-contract-submit');
        expect(text('erp-hr-contract-no-answer')).toContain('it will not be recorded twice');
        // The change did land, and a background read brought the new version onto the page.
        mockSwrStore.set(DETAIL, detail({ version: 4, can: { ...MAY_NOTHING, amend: true, readPay: true } }));
        type('erp-hr-contract-position', 'Chief accountant');
        await click('erp-hr-contract-submit');
        const [first, second] = sent();
        expect(second).toEqual(first);
        expect(first.body.commandId).toEqual(expect.stringMatching(/^hr-/));
        expect(first.body.expectedVersion).toBe(3);
        expect(el('erp-hr-contract')).toBeNull();
    });

    it('reads a stale record again, asks again, and sends the new version only when the person does', async () => {
        await openAmendment();
        answers.push(
            async () => {
                mockSwrStore.set(DETAIL, detail({ version: 5, can: { ...MAY_NOTHING, amend: true, readPay: true } }));
                return jsonResponse(409, STALE);
            },
            async () => jsonResponse(200, {}),
        );
        await click('erp-hr-contract-submit');
        expect(mockRereads).toContain(DETAIL);
        expect(text('erp-hr-contract-stale')).toContain('Check it and confirm once more.');
        expect(sent()).toHaveLength(1);
        await click('erp-hr-contract-submit');
        const [first, second] = sent();
        expect(first.body.expectedVersion).toBe(3);
        expect(second.body.expectedVersion).toBe(5);
        expect(second.body.commandId).not.toBe(first.body.commandId);
    });

    it('stops offering an act the newer record no longer allows', async () => {
        await openAmendment();
        answers.push(async () => {
            mockSwrStore.set(DETAIL, detail({ version: 5, status: 'ENDED' }));
            return jsonResponse(409, STALE);
        });
        await click('erp-hr-contract-submit');
        expect(text('erp-hr-contract-stale')).toContain('no longer available');
        expect((el('erp-hr-contract-submit') as HTMLButtonElement).disabled).toBe(true);
    });

    it('records a termination with its ground, and says what it leaves alone', async () => {
        show(detail({ status: 'ACTIVE', startBlocker: null, can: { ...MAY_NOTHING, terminate: true } }));
        await click('erp-hr-open-terminate');
        expect(text('erp-hr-terminate')).toContain('accounts are not touched');
        pickDay('erp-hr-terminate-occurred', '2027-03-01');
        pickDay('erp-hr-terminate-effective', '2027-03-31');
        fireEvent.change(screen.getByTestId('erp-hr-terminate-ground'), { target: { value: 'MUTUAL_AGREEMENT' } });
        answers.push(async () => jsonResponse(200, {}));
        await click('erp-hr-terminate-submit');
        expect(sent()[0]).toMatchObject({
            url: '/api/t/acme/erp/hr/employments/e-1/termination',
            body: { occurredOn: '2027-03-01', effectiveOn: '2027-03-31', terminationGround: 'MUTUAL_AGREEMENT', expectedVersion: 3 },
        });
    });
});
