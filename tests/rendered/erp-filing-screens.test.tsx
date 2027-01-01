/**
 * The filings screens (Inflect Business P19): the year's filings, the decision
 * whether the company owes them, and one packet with its submissions.
 *
 *   1. The calendar names what is late, what comes next and the one next step,
 *      and an undecided filing leads to its decision rather than to a packet.
 *   2. A decision goes out with the facts, the position the rules gave and the
 *      document behind it. The same input sent again is one decision.
 *   3. A packet offers only what the server offers. An approval names the
 *      version, the content and every warning; a stale one reads it again.
 *   4. A receipt never reads as accepted, and nothing says a file was sent.
 *   5. Every code the server can return is a sentence in both languages.
 */
import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';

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

const mockPush = jest.fn();
const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: mockRefresh, back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp/filings',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme' };
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => (path: string) => `/t/acme${path}`,
        useTenantApiUrl: () => apiUrl,
    };
});

const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => mockToast,
}));

const mockSwrStore = new Map<string, unknown>();
const mockMutate = jest.fn(() => Promise.resolve());
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => ({
        data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
        error: undefined,
        isLoading: false,
        isValidating: false,
        mutate: mockMutate,
    }),
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({
        id,
        options,
        selected,
        setSelected,
    }: {
        id: string;
        options: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
    }) => (
        <select data-testid={id} value={selected?.value ?? '__none'} onChange={(e) => setSelected(options.find((o) => o.value === e.target.value) ?? null)}>
            <option value="__none">—</option>
            {options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    ),
}));

jest.mock('@/components/ui/date-picker/date-picker', () => ({
    DatePicker: ({ id, onChange }: { id: string; onChange: (d: Date | null) => void }) => (
        <input data-testid={id} onChange={(e) => onChange(e.target.value ? new Date(`${e.target.value}T00:00:00`) : null)} />
    ),
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

jest.mock('@/components/ui/user-combobox', () => ({
    UserCombobox: () => null,
    useTenantMembers: () => ({ data: [{ id: 'u-ana', name: 'Ana Ivanova', email: 'ana@example.test' }] }),
}));

import { readFileSync } from 'node:fs';
import { FilingsClient } from '@/app/t/[tenantSlug]/(app)/erp/filings/FilingsClient';
import { PacketPanel } from '@/app/t/[tenantSlug]/(app)/erp/filings/packets/PacketPanel';
import { PacketClient } from '@/app/t/[tenantSlug]/(app)/erp/filings/packets/[packetId]/PacketClient';
import { repoRelativeFiles } from '../helpers/repo-files';
import {
    ERP_AMENDMENT_BASES,
    ERP_ATTEMPT_EVENT_KINDS,
    ERP_PACKET_PART_KINDS,
    ERP_PACKET_WITHDRAW_CODES,
    ERP_SCOPE_DECISIONS,
} from '@/lib/erp/filing/contract';
import { FILING_NEXT_STEPS } from '@/lib/erp/filing/attempt-rules';
import {
    ATTEMPT_STATUS_VARIANT,
    CALENDAR_SERVICES,
    CALENDAR_STANDINGS,
    calendarStanding,
    FILING_REFUSALS,
    FILING_VIEWS,
    filingApproverPath,
    filingAttemptPath,
    filingPacketsPath,
    filingRulesPath,
    filingScopesPath,
    PACKET_STATE_VARIANT,
    rejectionCodesOf,
    SCOPE_STATUS_VARIANT,
    type CalendarRowWire,
    type FilingAttemptDetailWire,
    type FilingCalendarWire,
    type FilingPacketDetailWire,
    type FilingView,
    type NapAuthorityWire,
    type UnresolvedAttemptsWire,
} from '@/lib/erp/filing/filing-ui';
import { FINDING_FAMILIES, FINDING_VALUES, findingKey, NAMED_FINDINGS } from '@/lib/erp/filing/finding-ui';
import { ATTEMPT_ACTIONS, ATTEMPT_CODES, PACKET_STEPS, PACKET_TABS, PACKET_WAITS } from '@/lib/erp/filing/packet-ui';
import { ERP_COMPANY_SIZES, ERP_SAFT_EXEMPT_KINDS, ERP_SCOPE_BASIS_CODES } from '@/lib/erp/filing/scope-rules';

const HASH = 'a'.repeat(64);
const FILE_HASH = 'f'.repeat(64);
const BOOK = { id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd', archived: false };

function filing(over: Partial<CalendarRowWire> = {}): CalendarRowWire {
    return {
        service: 'CIT_ANNUAL_RETURN', datasetKind: 'ANNUAL_RETURN', periodLabel: '2025', position: 'IN_SCOPE', dueDay: '2026-06-30', moved: false, filing: null, packet: null,
        taxPackage: null, attempt: null, ownerUserId: null, correctionDueDay: null, settled: false, changedSinceFiled: false, overdue: false, nextStep: 'PREPARE_PACKET', ...over,
    } as unknown as CalendarRowWire;
}

type Can = FilingPacketDetailWire['can'];
const NOTHING: Can = { continueBuild: false, submit: false, approve: false, returnToPreparer: false, withdraw: false, prepareAttempt: false, correct: false, downloadFiles: true };
const WARNING = { code: 'CIT_CAR_RATE', severity: 'WARNING', subject: 'A-0007', values: { ratePercent: '25' } };
function packet(over: Record<string, unknown> = {}, can: Partial<Can> = {}, rest: Partial<FilingPacketDetailWire> = {}): FilingPacketDetailWire {
    const row = {
        id: 'p1', bookId: 'b1', filingService: 'CIT_ANNUAL_RETURN', datasetKind: 'ANNUAL_RETURN', periodLabel: '2025', revision: 2, packetStatus: 'DRAFT', settledOutcome: null,
        blockerCount: 0, warningCount: 1, findings: [WARNING], warningCodes: ['CIT_CAR_RATE'], acceptedWarnings: [], contentHash: HASH, content: null, closedCode: null,
        files: [{ partKind: 'CIT_SCHEDULE_CSV', pieces: 1, byteLength: 2048, recordCount: 3, sha256: FILE_HASH }], amendmentBasis: null, preparedByUserId: 'u-ana', createdAt: '2026-03-02T08:00:00.000Z',
        approvedAt: null, approvedByUserId: null, approvedAlone: false, submittedAt: null, contributorUserIds: ['u-ana'], version: 6, ...over,
    };
    return {
        packet: row, own: false, revisions: [], filing: null, attempts: [], current: true, deadline: { dueDay: '2026-06-30' }, stopped: null, handoffStopped: null,
        can: { ...NOTHING, ...can }, ...rest,
    } as unknown as FilingPacketDetailWire;
}

function attempt(status: string, can: Partial<FilingAttemptDetailWire['can']>, over: Record<string, unknown> = {}): FilingAttemptDetailWire {
    return {
        attempt: { id: 'a1', attemptNo: 1, status, attemptStatus: status, version: 4, ownerUserId: 'u-ana', incomingNumber: null, receivedAt: null, correctionDueDay: null, ...over },
        events: [], handoffStopped: null, codes: { signingRefused: ['SIGNER_DECLINED'], uncertain: ['PORTAL_NO_ANSWER', 'CONNECTION_LOST'], notSent: ['NOT_IN_PORTAL'], receiptWithdrawn: ['MISTYPED_NUMBER', 'ANOTHER_FILING'] },
        can: { handOff: false, recordSigningRefusal: false, markUncertain: false, recordNotSent: false, recordReceipt: false, withdrawReceipt: false, recordAcceptance: false, recordRejection: false, changeOwner: false, ...can },
    } as unknown as FilingAttemptDetailWire;
}

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}
const refuse = (reason: string) => respond(409, { error: { code: 'CONFLICT', message: 'Refused by the server.', details: { reason } } });

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    window.history.replaceState(null, '', '/t/acme/erp/filings');
    for (const mock of [mockPush, mockRefresh, mockMutate, mockToast.error, mockToast.success]) mock.mockClear();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});

function sent(call = 0): { url: string; body: Record<string, unknown> } {
    const [url, init] = fetchMock.mock.calls[call] as [string, RequestInit];
    return { url, body: JSON.parse(String(init.body)) as Record<string, unknown> };
}
const byId = (id: string) => document.getElementById(id);
async function press(id: string) {
    const button = byId(id);
    if (!button) throw new Error(`No #${id} on the page`);
    await act(async () => {
        fireEvent.click(button);
    });
}
const choose = (id: string, value: string) => act(async () => void fireEvent.change(screen.getByTestId(id), { target: { value } }));
const type = (id: string, value: string) => act(async () => void fireEvent.change(byId(id) ?? screen.getByTestId(id), { target: { value } }));

function renderFilings(rows: CalendarRowWire[], view: FilingView = 'calendar', unresolved: unknown[] = [], reopenFiling = true) {
    return render(
        <FilingsClient
            books={[BOOK]}
            initialBookId="b1"
            initialYear="2026"
            years={['2026', '2025']}
            today="2026-05-12"
            initialView={view}
            serverFilters={{}}
            calendar={{ rows, can: { prepareAttempt: false, reopenFiling } } as unknown as FilingCalendarWire}
            unresolved={{ rows: unresolved, truncated: false } as unknown as UnresolvedAttemptsWire}
            userId="u-me"
        />,
    );
}
const AUTHORITY = { id: 'n1', representativeRef: 'POA-14', validTo: '2027-01-31' } as unknown as NapAuthorityWire;
function renderPacket(detail: FilingPacketDetailWire) {
    return render(<PacketClient detail={detail} company="Acme Ltd" currency="EUR" authorities={[AUTHORITY]} userId="u-me" />);
}

describe('the calendar of a year', () => {
    it('says what is late and what comes next, and counts the submissions that wait', () => {
        renderFilings([filing({ service: 'SAF_T', datasetKind: 'MONTHLY', periodLabel: '2026-03', dueDay: '2026-04-30', overdue: true }), filing()], 'calendar', [{ id: 'x' }]);
        expect(screen.getByTestId('erp-filings-kpi-overdue')).toHaveTextContent('1');
        expect(screen.getByTestId('erp-filings-kpi-next')).toHaveTextContent('Annual tax return, Article 92, 2025');
        expect(screen.getByTestId('erp-filings-kpi-unresolved')).toHaveTextContent('1');
        expect(screen.getByTestId('erp-filings-calendar-table')).toHaveTextContent('March 2026');
    });

    it('leads an undecided filing to its decision, and any other to where its step is done', async () => {
        mockSwrStore.set(filingScopesPath('b1', 'SAF_T'), { rows: [], nextCursor: null, can: { propose: true, approve: false } });
        renderFilings([filing(), filing({ service: 'SAF_T', datasetKind: 'MONTHLY', periodLabel: '2026-03', position: 'UNDECIDED', nextStep: 'DECIDE_SCOPE' })]);
        await press('erp-filings-step-CIT_ANNUAL_RETURN-2025');
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/filings/corporate-tax?book=b1&year=2025');
        await press('erp-filings-step-SAF_T-2026-03');
        expect(screen.getByTestId('erp-filings-decisions-table')).toBeInTheDocument();
        expect(window.location.search).toContain('view=decisions');
    });

    it('opens a filing again that was marked not required and is owed, naming the version on screen', async () => {
        const row = filing({ nextStep: 'REOPEN_FILING', filing: { id: 'o1', status: 'NOT_REQUIRED', deadline: '2026-06-30', filingReference: null, version: 4 } });
        const { unmount } = renderFilings([row], 'calendar', [], false);
        expect(byId('erp-filings-step-CIT_ANNUAL_RETURN-2025')).toBeNull();
        unmount();
        renderFilings([row]);
        await press('erp-filings-step-CIT_ANNUAL_RETURN-2025');
        fetchMock.mockImplementationOnce(() => refuse('ERP_FILING_SCOPE_NOT_APPROVED')).mockImplementation(() => respond(200, {}));
        await press('erp-filing-reopen-confirm');
        expect(byId('erp-filing-reopen-confirm')).not.toBeNull();
        await press('erp-filing-reopen-confirm');
        expect(sent(1)).toEqual({ url: '/api/t/acme/erp/filings/o1/outcome', body: { outcome: 'OPEN', expectedVersion: 4 } });
        expect(byId('erp-filing-reopen-confirm')).toBeNull();
        expect(mockToast.success).toHaveBeenCalledTimes(1);
    });

    it('offers no step where there is none to take', () => {
        renderFilings([filing({ settled: true, nextStep: 'NONE' }), filing({ service: 'SAF_T', periodLabel: '2026-04', nextStep: 'WAIT_FOR_PERIOD_END' })]);
        expect(document.querySelectorAll('[id^="erp-filings-step-"]')).toHaveLength(0);
    });

    it('says a filed month changed since, leads to where that is seen, and does not count it as late', async () => {
        renderFilings([filing({ service: 'VIES_RETURN', datasetKind: null, periodLabel: '2026-04', settled: true, changedSinceFiled: true, nextStep: 'CHECK_CHANGED' })]);
        const table = screen.getByTestId('erp-filings-calendar-table');
        expect(table).toHaveTextContent('Changed since it was filed');
        expect(table).toHaveTextContent('Check whether it needs to be filed again');
        expect(screen.getByTestId('erp-filings-kpi-overdue')).not.toHaveTextContent('1');
        await press('erp-filings-step-VIES_RETURN-2026-04');
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/tax?book=b1&period=2026-04&view=returns');
    });

    it('says on an accepted packet that something was posted since, and on any other nothing', () => {
        const accepted = { packetStatus: 'APPROVED', settledOutcome: 'ACCEPTED' };
        const { unmount } = renderPacket(packet(accepted, { correct: true }, { changedSinceFiled: true }));
        expect(byId('erp-packet-changed')).toHaveTextContent('Check whether it needs to be filed again');
        unmount();
        renderPacket(packet(accepted, {}, { changedSinceFiled: false }));
        expect(byId('erp-packet-changed')).toBeNull();
    });

    it('never calls a filing done or not owed late', () => {
        expect(calendarStanding(filing({ changedSinceFiled: true, overdue: true }))).toBe('OVERDUE');
        expect(calendarStanding(filing({ settled: true, overdue: true }))).toBe('DONE');
        expect(calendarStanding(filing({ position: 'OUT_OF_SCOPE', overdue: true }))).toBe('NOT_OWED');
        expect(calendarStanding(filing({ position: 'UNDECIDED' }))).toBe('TO_DECIDE');
    });
});

describe('the decision whether a filing is owed', () => {
    async function openDecision() {
        mockSwrStore.set(filingScopesPath('b1'), { rows: [], nextCursor: null, can: { propose: true, approve: false } });
        renderFilings([], 'decisions');
        await press('erp-scope-new');
        await choose('erp-scope-service', 'CIT_ANNUAL_RETURN');
        await choose('erp-scope-activity-2026', 'ACTIVE');
    }

    it('asks for the document behind it before anything is sent', async () => {
        await openDecision();
        await press('erp-scope-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        await type('erp-scope-proof', 'MEMO-3');
        await type('erp-scope-hash', 'not a hash');
        await press('erp-scope-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends the facts with the position the rules gave, and the same input again as one decision', async () => {
        await openDecision();
        await type('erp-scope-proof', ' MEMO-3 ');
        await type('erp-scope-hash', HASH.toUpperCase());
        fetchMock.mockRejectedValueOnce(new TypeError('offline')).mockImplementation(() => respond(201, { id: 's1' }));
        await press('erp-scope-confirm');
        expect(byId('erp-scope-confirm')).not.toBeNull();
        await press('erp-scope-confirm');
        const [first, again] = [sent(0), sent(1)];
        expect(first.url).toBe('/api/t/acme/erp/filings/scope');
        expect(first.body).toMatchObject({ bookId: 'b1', scopeDecision: 'IN_SCOPE', basisCode: 'CIT_COMPANY', proofRef: 'MEMO-3', proofSha256: HASH });
        expect(first.body.facts).toMatchObject({ service: 'CIT_ANNUAL_RETURN', years: [{ year: 2026, hadActivity: true }] });
        expect(again.body).toEqual(first.body);
    });
});

describe('the setup of the filings', () => {
    it('lets only the owner change who approves, naming the revision on screen', async () => {
        const setting = { bookId: 'b1', secondApprover: true, revision: 3, history: [], can: { change: false } };
        mockSwrStore.set(filingApproverPath('b1'), setting);
        const { unmount } = renderFilings([], 'setup');
        expect(byId('erp-filings-approver-edit')).toBeNull();
        unmount();
        mockSwrStore.set(filingApproverPath('b1'), { ...setting, can: { change: true } });
        renderFilings([], 'setup');
        await press('erp-filings-approver-edit');
        fetchMock.mockImplementation(() => respond(200, {}));
        await press('erp-filings-approver-change-confirm');
        expect(sent()).toEqual({ url: '/api/t/acme/erp/filings/approver-setting', body: { bookId: 'b1', secondApprover: false, expectedRevision: 3 } });
    });

    it('records an accountant’s answer about exactly the rules on screen', async () => {
        mockSwrStore.set(filingRulesPath('b1', 'SAF_T', '2026'), {
            bookId: 'b1', service: 'SAF_T', periodLabel: '2026', version: 'bg-saft/1', hash: HASH, approved: false, reviews: [], can: { review: true },
        });
        renderFilings([], 'setup');
        await press('erp-filings-rules-review-SAF_T');
        await press('erp-filings-review-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        await choose('erp-filings-review-outcome', 'APPROVED');
        await type('erp-filings-review-opinion', 'OPINION-2');
        fetchMock.mockImplementation(() => respond(201, {}));
        await press('erp-filings-review-confirm');
        expect(sent().body).toEqual({ bookId: 'b1', service: 'SAF_T', periodLabel: '2026', rulesetHash: HASH, reviewOutcome: 'APPROVED', opinionRef: 'OPINION-2' });
    });
});

describe('the packets of a period', () => {
    const PATH = filingPacketsPath('b1', 'CIT_ANNUAL_RETURN', '2025');
    const panel = (canPrepare = true) => render(<PacketPanel tenantSlug="acme" bookId="b1" service="CIT_ANNUAL_RETURN" periodLabel="2025" canPrepare={canPrepare} blockedNote="Close the year first" />);

    it('prepares one in as many steps as the server needs, naming each version', async () => {
        mockSwrStore.set(PATH, { rows: [], nextCursor: null, can: { prepare: true } });
        fetchMock
            .mockImplementationOnce(() => respond(201, { id: 'p1', version: 1, packetStatus: 'BUILDING' }))
            .mockImplementationOnce(() => respond(200, { id: 'p1', version: 2, packetStatus: 'BUILDING' }))
            .mockImplementationOnce(() => respond(200, { id: 'p1', version: 3, packetStatus: 'DRAFT' }));
        panel();
        await press('erp-packet-prepare');
        expect(fetchMock).toHaveBeenCalledTimes(3);
        expect(sent(0).body).toMatchObject({ bookId: 'b1', service: 'CIT_ANNUAL_RETURN', periodLabel: '2025' });
        expect([sent(1), sent(2)]).toEqual([1, 2].map((expectedVersion) => ({ url: '/api/t/acme/erp/filings/packets/p1/continue', body: { expectedVersion } })));
        expect(mockToast.success).toHaveBeenCalledTimes(1);
    });

    it('asks again under the same command when no answer came', async () => {
        mockSwrStore.set(PATH, { rows: [], nextCursor: null, can: { prepare: true } });
        fetchMock.mockRejectedValueOnce(new TypeError('offline')).mockImplementation(() => respond(201, { id: 'p1', version: 1, packetStatus: 'DRAFT' }));
        panel();
        await press('erp-packet-prepare');
        await press('erp-packet-prepare');
        expect(sent(1).body.commandId).toBe(sent(0).body.commandId);
    });

    it('says why none may be prepared, and offers no second one beside an open one', () => {
        mockSwrStore.set(PATH, { rows: [], nextCursor: null, can: { prepare: true } });
        const { unmount } = panel(false);
        expect(byId('erp-packet-prepare')).toBeNull();
        expect(screen.getByText('Close the year first')).toBeInTheDocument();
        unmount();
        mockSwrStore.set(PATH, { rows: [packet().packet], nextCursor: null, can: { prepare: true } });
        panel();
        expect(byId('erp-packet-prepare')).toBeNull();
        expect(byId('erp-packet-2')).toHaveAttribute('href', '/t/acme/erp/filings/packets/p1');
    });
});

describe('one packet', () => {
    it('offers only the steps the server offers', () => {
        const { unmount } = renderPacket(packet());
        expect(PACKET_STEPS.filter((s) => byId(`erp-packet-${s}`))).toEqual([]);
        unmount();
        renderPacket(packet({}, { submit: true, withdraw: true }));
        expect(PACKET_STEPS.filter((s) => byId(`erp-packet-${s}`))).toEqual(['submit', 'withdraw']);
    });

    it('approves the content on screen, and only once every warning is accepted', async () => {
        renderPacket(packet({ packetStatus: 'PENDING_APPROVAL' }, { approve: true, returnToPreparer: true }));
        await press('erp-packet-approve');
        await press('erp-packet-approve-form-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        await press('erp-packet-accept-CIT_CAR_RATE');
        fetchMock.mockImplementation(() => respond(200, {}));
        await press('erp-packet-approve-form-confirm');
        expect(sent()).toEqual({
            url: '/api/t/acme/erp/filings/packets/p1/decision',
            body: { decision: 'APPROVE', expectedVersion: 6, contentHash: HASH, acceptedWarnings: ['CIT_CAR_RATE'] },
        });
        expect(mockRefresh).toHaveBeenCalled();
    });

    it('keeps a refusal in the dialog, and reads the packet again when it changed', async () => {
        renderPacket(packet({}, { submit: true }));
        await press('erp-packet-submit');
        fetchMock.mockImplementationOnce(() => refuse('ERP_FILING_PACKET_BLOCKED')).mockImplementationOnce(() => refuse('ERP_STALE_VERSION'));
        await press('erp-packet-step-confirm');
        expect(byId('erp-packet-step-confirm')).not.toBeNull();
        expect(mockRefresh).not.toHaveBeenCalled();
        await press('erp-packet-step-confirm');
        expect(byId('erp-packet-step-confirm')).toBeNull();
        expect(mockRefresh).toHaveBeenCalledTimes(1);
        expect(mockToast.error).toHaveBeenCalledTimes(1);
    });

    it('shows a finding as a sentence with the record it is about', () => {
        renderPacket(packet());
        expect(screen.getByTestId('finding-CIT_CAR_RATE')).toHaveTextContent('A-0007');
        expect(document.body.textContent).not.toMatch(/CIT_CAR_RATE|ERP_/);
        expect([findingKey('DOUBT_TAX_DIFFERS'), findingKey('INVOICE_NET_DIFFERS'), findingKey('SOMETHING_NEW')]).toEqual(['DOUBT', 'DIFFERS', 'generic']);
    });

    it('says why an approved packet cannot be handed off yet', () => {
        const { unmount } = renderPacket(packet({ packetStatus: 'APPROVED' }, { prepareAttempt: true }));
        expect(byId('erp-packet-no-handoff')).toBeNull();
        unmount();
        // The server names the reason, the switch included: the page adds none of its own.
        renderPacket(packet({ packetStatus: 'APPROVED' }, { prepareAttempt: true }, { handoffStopped: 'ERP_FILING_DISPATCH_PAUSED' }));
        expect(byId('erp-packet-no-handoff')).toHaveTextContent('switched off');
        expect(byId('erp-packet-no-handoff')?.textContent).not.toMatch(/ERP_/);
    });

    it('shows figures that НАП is told in writing as such, and offers no submission of them', () => {
        renderPacket(packet({ packetStatus: 'APPROVED', amendmentBasis: 'WRITTEN_NOTICE' }, {}, { handoffStopped: 'ERP_FILING_DISPATCH_PAUSED' }));
        expect(byId('erp-packet-wait')).toHaveTextContent('in writing');
        expect(byId('erp-packet-no-handoff')).toBeNull();
        expect(byId('erp-packet-prepareAttempt')).toBeNull();
    });

    it('gives each file its own checksum beside the one that was approved', async () => {
        renderPacket(packet());
        fireEvent.click(screen.getByRole('tab', { name: 'Files (1)' }));
        expect(byId('erp-packet-files')).toHaveTextContent(FILE_HASH);
        expect(byId('erp-packet-files')).toHaveTextContent(HASH);
    });
});

describe('a submission', () => {
    const waiting = (d: FilingAttemptDetailWire) => {
        mockSwrStore.set(filingAttemptPath('a1'), d);
        renderPacket(packet({ packetStatus: 'APPROVED' }, {}, { attempts: [d.attempt] as unknown as FilingPacketDetailWire['attempts'] }));
    };

    it('reads a receipt as received and never as accepted', () => {
        waiting(attempt('RECEIVED', { recordAcceptance: true, recordRejection: true }, { incomingNumber: 'NRA-1' }));
        const card = screen.getByTestId('attempt-1');
        expect(card).toHaveTextContent('NRA-1');
        expect(ATTEMPT_STATUS_VARIANT.RECEIVED).not.toBe(ATTEMPT_STATUS_VARIANT.ACCEPTED);
        expect(byId('erp-attempt-1-decision')).not.toBeNull();
        expect(byId('erp-attempt-1-receipt')).toBeNull();
    });

    it('records a rejection with the codes as written and the day to correct it by', async () => {
        waiting(attempt('RECEIVED', { recordAcceptance: true, recordRejection: true }));
        await press('erp-attempt-1-decision');
        await choose('erp-attempt-outcome', 'REJECTED');
        await type('erp-attempt-at-day', '2026-05-11');
        await type('erp-attempt-at-time', '10:30');
        await press('erp-attempt-decision-form-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        await type('erp-attempt-notice', HASH);
        await type('erp-attempt-codes', 'R 14\nR 15;R 14');
        await type('erp-attempt-correct-by', '2026-05-18');
        fetchMock.mockImplementation(() => respond(200, {}));
        await press('erp-attempt-decision-form-confirm');
        expect(sent().url).toBe('/api/t/acme/erp/filings/attempts/a1/processing-decision');
        expect(sent().body).toMatchObject({ expectedVersion: 4, outcome: 'REJECTED', noticeSha256: HASH, rejectionCodes: ['R 14', 'R 15'], correctionDueDay: '2026-05-18' });
        expect(rejectionCodesOf(' ; \n')).toEqual([]);
    });

    it('asks which reason an unclear submission has, from the server’s own list', async () => {
        waiting(attempt('DISPATCHING', { markUncertain: true, recordReceipt: true }));
        await press('erp-attempt-1-uncertain');
        await press('erp-attempt-uncertain-form-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        await choose('erp-attempt-code', 'CONNECTION_LOST');
        fetchMock.mockImplementation(() => respond(200, {}));
        await press('erp-attempt-uncertain-form-confirm');
        expect(sent()).toMatchObject({ url: '/api/t/acme/erp/filings/attempts/a1/uncertain', body: { expectedVersion: 4, code: 'CONNECTION_LOST' } });
    });

    it('takes a mistyped number off for a listed reason and with what shows the mistake', async () => {
        waiting(attempt('RECEIVED', { withdrawReceipt: true, recordAcceptance: true }, { incomingNumber: 'NRA-1' }));
        await press('erp-attempt-1-receiptWithdrawn');
        await choose('erp-attempt-code', 'MISTYPED_NUMBER');
        await press('erp-attempt-receiptWithdrawn-form-confirm');
        expect(fetchMock).not.toHaveBeenCalled();
        await type('erp-attempt-evidence', HASH);
        fetchMock.mockImplementation(() => respond(200, {}));
        await press('erp-attempt-receiptWithdrawn-form-confirm');
        expect(sent()).toMatchObject({
            url: '/api/t/acme/erp/filings/attempts/a1/receipt-withdrawal', body: { expectedVersion: 4, code: 'MISTYPED_NUMBER', acquisition: 'PORTAL', evidenceSha256: HASH },
        });
    });

    it.each([['READY', 0], ['DISPATCHING', 1]])('asks what shows a refused signature only once the file was handed off (%s)', async (status, asked) => {
        waiting(attempt(status, { recordSigningRefusal: true }));
        await press('erp-attempt-1-signingRefused');
        await choose('erp-attempt-code', 'SIGNER_DECLINED');
        expect(document.querySelectorAll('#erp-attempt-evidence')).toHaveLength(asked);
        fetchMock.mockImplementation(() => respond(200, {}));
        await press('erp-attempt-signingRefused-form-confirm');
        expect(fetchMock).toHaveBeenCalledTimes(1 - asked);
        if (!asked) return;
        await type('erp-attempt-evidence', HASH);
        await press('erp-attempt-signingRefused-form-confirm');
        expect(sent().body).toMatchObject({ code: 'SIGNER_DECLINED', evidenceSha256: HASH });
    });

    it('is prepared for the chosen authority and person', async () => {
        renderPacket(packet({ packetStatus: 'APPROVED' }, { prepareAttempt: true }));
        await press('erp-packet-prepareAttempt');
        fetchMock.mockImplementation(() => respond(201, { id: 'a1' }));
        await press('erp-attempt-prepare-confirm');
        expect(sent()).toMatchObject({ url: '/api/t/acme/erp/filings/attempts', body: { packetId: 'p1', authorityId: 'n1', ownerUserId: 'u-me' } });
    });
});

describe('the words of the filing screens', () => {
    const catalogue = (locale: string) =>
        (JSON.parse(readFileSync(`messages/${locale}.json`, 'utf8')) as { modules: { erp: { filings: Record<string, unknown> } } }).modules.erp.filings;
    const flat = (node: unknown, path = ''): Array<[string, string]> =>
        typeof node === 'string' ? [[path, node]] : Object.entries(node as Record<string, unknown>).flatMap(([k, v]) => flat(v, path ? `${path}.${k}` : k));
    const LISTS: Record<string, readonly string[]> = {
        refusal: [...FILING_REFUSALS, 'generic'],
        finding: [...NAMED_FINDINGS, ...FINDING_FAMILIES],
        findingValue: FINDING_VALUES,
        view: FILING_VIEWS,
        service: CALENDAR_SERVICES,
        standing: CALENDAR_STANDINGS,
        nextStep: FILING_NEXT_STEPS,
        // Stopped says the refusal itself, and closed says why it was closed.
        wait: PACKET_WAITS.filter((w) => w !== 'STOPPED' && w !== 'CLOSED'),
        packetState: Object.keys(PACKET_STATE_VARIANT),
        attemptStatus: Object.keys(ATTEMPT_STATUS_VARIANT),
        scopeStatus: Object.keys(SCOPE_STATUS_VARIANT),
        attemptEvent: ERP_ATTEMPT_EVENT_KINDS,
        attemptCode: ATTEMPT_CODES,
        amendmentBasis: ERP_AMENDMENT_BASES,
        file: ERP_PACKET_PART_KINDS,
        withdrawCode: ERP_PACKET_WITHDRAW_CODES,
        closedCode: [...ERP_PACKET_WITHDRAW_CODES, 'RETURNED', 'SOURCE_CHANGED'],
        decision: ERP_SCOPE_DECISIONS,
        scopeBasis: Object.values(ERP_SCOPE_BASIS_CODES).flat(),
        'facts.size': ERP_COMPANY_SIZES,
        'facts.exempt': ERP_SAFT_EXEMPT_KINDS,
        'packet.tab': PACKET_TABS,
        'packet.step': PACKET_STEPS,
        'attempt.step': ATTEMPT_ACTIONS,
        'attempt.done': [...ATTEMPT_ACTIONS, 'prepare'],
        'attempt.means': Object.keys(ATTEMPT_STATUS_VARIANT),
        'attempt.confirm': ATTEMPT_ACTIONS.flatMap((a) => ['title', 'description', 'confirm'].map((part) => `${a}.${part}`)),
    };

    it.each(['en', 'bg'])('has a sentence for every code the server can return (%s)', (locale) => {
        const words = new Map(flat(catalogue(locale)));
        const missing = Object.entries(LISTS).flatMap(([group, codes]) => codes.map((code) => `${group}.${code}`).filter((key) => !words.get(key)));
        expect(missing).toEqual([]);
        expect([...words].filter(([, text]) => /—|ERP_|\b[A-Z]+_[A-Z_]+\b/.test(text))).toEqual([]);
    });

    it('says the same things in both languages, and every key the screens name exists', () => {
        const en = new Map(flat(catalogue('en')));
        const bg = new Map(flat(catalogue('bg')));
        expect([...bg.keys()].sort()).toEqual([...en.keys()].sort());
        const holes = (text: string) => [...new Set([...text.matchAll(/\{(\w+)[},]/g)].map((m) => m[1]))].sort().join();
        expect([...en].filter(([key, text]) => holes(text) !== holes(bg.get(key) ?? '')).map(([key]) => key)).toEqual([]);
        const sources = repoRelativeFiles().filter((f) => /\(app\)\/erp\/filings\/.*\.tsx?$/.test(f) && !/\/(corporate-tax|saft)\//.test(f));
        expect(sources.length).toBeGreaterThan(30);
        const named = sources.flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/'(?:modules\.)?erp\.filings\.([\w.-]+)'/g)].map((m) => m[1]));
        expect(named.length).toBeGreaterThan(150);
        expect([...new Set(named)].filter((key) => ![...en.keys()].some((k) => k === key || k.startsWith(`${key}.`)))).toEqual([]);
    });

    /** The server's own files, read as text: their usecases need a database to load. */
    it('covers every refusal the filings answer with', () => {
        const text = repoRelativeFiles().filter((f) => /^src\/(app-layer\/usecases|lib)\/erp\/filing\//.test(f) && !f.endsWith('-ui.ts')).map((f) => readFileSync(f, 'utf8')).join('\n');
        const reasons = [...new Set([...text.matchAll(/reason: '(ERP_[A-Z_]+)'/g)].map((m) => m[1]))];
        expect(reasons.length).toBeGreaterThan(20);
        expect(reasons.filter((r) => !(FILING_REFUSALS as readonly string[]).includes(r))).toEqual([]);
    });
});
