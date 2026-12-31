/**
 * The payment batch screens (Inflect Business P21.4), rendered over one batch
 * with two supplier payments.
 *
 *   1. The header offers one next step, only where the server says so (`can`),
 *      and a sentence says who the batch waits for otherwise.
 *   2. Approving shows who is paid, where, how much and when, and sends the
 *      hash of exactly that. A batch that changed meanwhile, and a step whose
 *      answer never came, are read again and never sent twice.
 *   3. Releasing says nothing reaches a bank from here; taxes go to the
 *      sandbox only.
 *   4. A held payment is explained and never offered again; what the bank says
 *      is recorded under one command id; a failed one goes in a new batch.
 *   5. The form says why an item cannot be paid, sends a new batch again under
 *      the same command id, and names the version when it edits one.
 *   6. A salary batch shows its count and total alone to a reader without
 *      payroll access.
 *   7. Both languages hold every sentence these screens use.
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
            // next-intl is ESM, so the flat plurals these screens use are worked out here.
            v = (v as string).replace(/\{(\w+), plural, one \{([^{}]*)\} other \{([^{}]*)\}\}/g, (_all, p: string, one: string, other: string) =>
                (Number(params?.[p]) === 1 ? one : other).replace('#', String(params?.[p])));
            if (params) for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: mockPush, replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/erp/payments',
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
        useCurrentUserId: () => 'u-ivo',
    };
});

const mockSwrStore = new Map<string, unknown>();
const mockSwrErrors = new Set<string>();
const mockMutate = jest.fn();
const mockListeners = new Set<() => void>();
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const react = jest.requireActual('react') as typeof React;
    return {
        useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
            const [, redraw] = react.useReducer((n: number) => n + 1, 0);
            react.useEffect(() => {
                mockListeners.add(redraw);
                return () => void mockListeners.delete(redraw);
            }, []);
            const mutate = react.useCallback(
                (next?: unknown) => {
                    mockMutate(path, next);
                    if (path && next !== undefined) {
                        mockSwrStore.set(path, next);
                        mockListeners.forEach((l) => l());
                    }
                    return Promise.resolve();
                },
                [path],
            );
            return {
                data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : options?.fallbackData,
                error: path && mockSwrErrors.has(path) ? new Error('refused') : undefined,
                isLoading: false,
                isValidating: false,
                mutate,
            };
        },
    };
});

jest.mock('@/components/ui/user-combobox', () => {
    const members = { data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test' }, { id: 'u-ivo', name: 'Ivo Dimitrov', email: 'ivo@example.test' }, { id: 'u-eva', name: 'Eva Koleva', email: 'eva@example.test' }] };
    return {
        useTenantMembers: () => members,
        UserCombobox: ({ id, onChange, filter }: { id: string; onChange: (id: string | null) => void; filter?: (m: { id: string }) => boolean }) => (
            <select data-testid={id} defaultValue="" onChange={(e) => onChange(e.target.value || null)}>
                <option value="">—</option>
                {members.data.filter((m) => !filter || filter(m)).map((m) => (
                    <option key={m.id} value={m.id}>
                        {m.name}
                    </option>
                ))}
            </select>
        ),
    };
});

const mockApiGet = jest.fn();
jest.mock('@/lib/api-client', () => ({ ...jest.requireActual('@/lib/api-client'), apiGet: (url: string) => mockApiGet(url) }));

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

import fs from 'node:fs';
import path from 'node:path';
import { PaymentBatchClient } from '@/app/t/[tenantSlug]/(app)/erp/payments/[batchId]/PaymentBatchClient';
import { PaymentBatchesClient } from '@/app/t/[tenantSlug]/(app)/erp/payments/PaymentBatchesClient';
import { bankMatchesPath } from '@/lib/erp/bank-match-ui';
import {
    payableItemsPath,
    paymentBatchesPath,
    paymentBatchPath,
    paymentNoticesPath,
    type PayableItemWire,
    type PaymentBatchLineWire,
    type PaymentBatchRow,
    type PaymentBatchWire,
} from '@/lib/erp/payment-ui';
import {
    ERP_BATCH_CANCEL_CODES,
    ERP_BATCH_KINDS,
    ERP_BATCH_RETURN_CODES,
    ERP_BATCH_STATUSES,
    ERP_LINE_REJECT_CODES,
    ERP_LINE_STATES,
    ERP_PAYMENT_CHANNELS,
} from '@/lib/erp/payments';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const NOTHING = { edit: false, submit: false, cancel: false, approve: false, return: false, release: false, export: false, recordNotice: false, channels: [] as string[], settle: false, refresh: false };
const can = (over: Partial<typeof NOTHING>) => ({ ...NOTHING, ...(over.release ? { channels: ['BANK_FILE', 'PROVIDER'] } : {}), ...over }) as PaymentBatchWire['can'];

function line(position: number, over: Partial<PaymentBatchLineWire> = {}): PaymentBatchLineWire {
    return {
        id: `l${position}`, position, openItemId: `oi${position}`, obligationId: null, itemLabel: `INV-${position}`, itemDisputed: false,
        payee: { id: `p${position}`, kind: 'SUPPLIER', name: position === 1 ? 'Doma AD' : 'Elektro OOD', accountTail: position === 1 ? '4321' : '8765', status: 'VERIFIED' },
        amount: position === 1 ? '60.00' : '40.00', remittance: `INV-${position}`, state: 'PREPARED', stateCode: null, retryOfInstructionId: null, retriedByInstructionId: null,
        endToEndRef: `E2E-${position}`, holdOwnerUserId: null, settledAt: null, version: 3, ...over,
    } as unknown as PaymentBatchLineWire;
}
function batch(over: Partial<PaymentBatchWire> = {}): PaymentBatchWire {
    return {
        id: 'pb1', bookId: 'b1', batchNumber: 12, kind: 'SUPPLIER', status: 'PREPARED', revision: 1, version: 5, contentHash: 'hash-of-what-was-shown', currency: 'EUR', total: '100.00',
        lineCount: 2, executionDay: '2026-12-28', bankAccount: { id: 'ba1', label: 'Main account', tail: '1234' }, lines: [line(1), line(2)], preparedByUserIds: ['u-ana'],
        createdAt: '2026-12-20T08:00:00.000Z', createdByUserId: 'u-ana', submittedAt: null, submittedByUserId: null, releasedAt: null, releasedByUserId: null, cancelledAt: null,
        cancelledByUserId: null, cancelCode: null, approvals: [], requiredApprovals: 1, approvalExpiresAt: null, approvalExpired: false, dispatch: null, can: NOTHING, ...over,
    } as unknown as PaymentBatchWire;
}
/** A batch that left, as a file unless told otherwise. */
function sent(lines: PaymentBatchLineWire[], over: Partial<PaymentBatchWire> = {}, dispatch: object = {}): PaymentBatchWire {
    return batch({
        status: 'RELEASED', lines, releasedAt: '2026-12-21T08:00:00.000Z', releasedByUserId: 'u-eva',
        dispatch: {
            channel: 'BANK_FILE', provider: null, state: 'SENT', fileFormat: 'pain.001.001.03', messageRef: 'MSG-12', sentByUserId: 'u-eva', sentAt: '2026-12-21T08:00:00.000Z', answeredAt: null, refusalCode: null,
            ...dispatch,
        } as never,
        ...over,
    });
}
function item(id: string, over: Partial<PayableItemWire> = {}): PayableItemWire {
    return {
        itemId: id, supplierId: 's1', label: `INV-${id}`, dueDay: '2026-12-30', currency: 'EUR', disputed: false, remaining: '80.00',
        payees: [{ id: 'p1', name: 'Doma AD', accountTail: '4321' }], failed: [], ...over,
    } as unknown as PayableItemWire;
}

function respond(status: number, body: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body), text: () => Promise.resolve(JSON.stringify(body)) } as Response);
}
const refuse = (status: number, reason: string, details: object = {}, message = 'The server says no.') => respond(status, { error: { code: 'X', message, details: { reason, ...details } } });

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    mockSwrErrors.clear();
    mockMutate.mockClear();
    mockPush.mockClear();
    mockApiGet.mockReset();
    window.history.replaceState(null, '', '/t/acme/erp/payments');
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});

const sentBody = (call = 0) => JSON.parse(String((fetchMock.mock.calls[call][1] as RequestInit).body)) as Record<string, unknown>;
const sentTo = (call = 0) => String(fetchMock.mock.calls[call][0]);
const byId = (id: string) => document.getElementById(id) as HTMLElement;
async function click(element: HTMLElement) {
    await act(async () => {
        fireEvent.click(element);
    });
}
const type = (id: string, value: string) => fireEvent.change(byId(id), { target: { value } });
const choose = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });
const optionsOf = (id: string) => [...(screen.getByTestId(id) as HTMLSelectElement).options].map((o) => o.value).filter((v) => v && v !== '__none');
const readAgain = (p: string) => mockMutate.mock.calls.some(([at, next]) => at === p && next === undefined);

function show(b: PaymentBatchWire, over: { prepare?: boolean; payroll?: boolean } = {}) {
    return render(<PaymentBatchClient initial={b} prepare={over.prepare ?? true} payroll={over.payroll ?? false} />);
}
const openLine = (position: number) => click(screen.getByTestId(`erp-payment-line-${position}`));

describe('the list of batches', () => {
    const BOOKS = [{ id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd', prepare: true }];
    const row = batch() as unknown as PaymentBatchRow;
    const listPath = paymentBatchesPath('b1', {});
    const list = (books = BOOKS) =>
        render(<PaymentBatchesClient books={books} initialBookId="b1" initial={{ items: [row], nextCursor: null } as never} initialPath={listPath} serverFilters={{}} payroll={false} />);

    it('shows a batch and opens it on its own page', async () => {
        list();
        expect(screen.getByText('Main account')).toBeInTheDocument();
        await click(screen.getByText('Main account'));
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/payments/pb1');
    });

    it('offers a new batch only to somebody who may prepare one in this book', () => {
        list([{ ...BOOKS[0], prepare: false }]);
        expect(byId('erp-payment-batch-new')).toBeNull();
    });

    describe('a new batch', () => {
        const itemsPath = payableItemsPath('b1', 'EUR', 'SUPPLIER');
        async function openForm(items: PayableItemWire[]) {
            mockSwrStore.set('/erp/books/b1/payment-accounts', { bookId: 'b1', items: [{ id: 'ba1', label: 'Main account', identifierTail: '1234', currency: 'EUR' }] });
            mockSwrStore.set(itemsPath, { items, nextCursor: null });
            list();
            await click(byId('erp-payment-batch-new'));
            choose('erp-payment-form-account', 'ba1');
        }

        it('does not offer salaries without payroll access', async () => {
            await openForm([]);
            expect(optionsOf('erp-payment-form-kind')).toEqual(['SUPPLIER', 'TAX']);
        });

        it('says why an item cannot be paid and lets nobody choose it', async () => {
            await openForm([item('oi1'), item('oi2', { payees: [] }), item('oi3', { disputed: true }), item('oi4', { remaining: '0.00' })]);
            const blocked = en.modules.erp.payments.form.blocked;
            const items = screen.getAllByTestId('erp-payment-form-item');
            expect(items[0]).toHaveTextContent('80.00');
            for (const [i, why] of [[1, blocked.NO_PAYEE], [2, blocked.DISPUTED], [3, blocked.IN_PAYMENTS]] as const) {
                expect(items[i]).toHaveTextContent(why);
                expect(byId(`erp-payment-item-oi${i + 1}`)).toBeDisabled();
            }
            expect(byId('erp-payment-item-oi1')).not.toBeDisabled();
        });

        it('says an amount seems to be paid already once it is chosen, and still lets it be paid', async () => {
            const outside = { code: 'BANK_MATCH', day: null, matchId: null, voucherId: null, voucherNumber: null };
            await openForm([item('oi1', { paidOutside: outside as never }), item('oi2', { paidOutside: { ...outside, code: 'CASH_VOUCHER', voucherNumber: 7 } as never }), item('oi3')]);
            expect(document.body).not.toHaveTextContent('This may already be paid');
            for (const id of ['oi1', 'oi2', 'oi3']) await click(byId(`erp-payment-item-${id}`));
            const notices = document.querySelectorAll('[id^="erp-payment-outside-"]');
            expect([...notices].map((n) => n.textContent)).toEqual([expect.stringContaining('a bank match paid exactly'), expect.stringContaining('cash voucher 7 paid exactly')]);
            expect(byId('erp-payment-form-save')).not.toBeDisabled();
        });

        it('refuses more than what is left before anything is sent', async () => {
            await openForm([item('oi1')]);
            await click(byId('erp-payment-item-oi1'));
            type('erp-payment-amount-oi1', '80.01');
            await click(byId('erp-payment-form-save'));
            expect(byId('erp-payment-form-error')).toHaveTextContent(en.modules.erp.payments.form.need.tooMuch);
            expect(fetchMock).not.toHaveBeenCalled();
        });

        it('sends the same thing again under the same command id, and opens the batch', async () => {
            await openForm([item('oi1', { payees: [{ id: 'p1', name: 'Doma AD', accountTail: '4321' }, { id: 'p9', name: 'Doma AD', accountTail: '9999' }] as never })]);
            await click(byId('erp-payment-item-oi1'));
            await click(byId('erp-payment-form-save'));
            // Two verified accounts: the person chooses, nothing is chosen for them.
            expect(byId('erp-payment-form-error')).toHaveTextContent(en.modules.erp.payments.form.need.payee);
            choose('erp-payment-payee-oi1', 'p9');
            fetchMock.mockRejectedValueOnce(new TypeError('offline'));
            await click(byId('erp-payment-form-save'));
            expect(byId('erp-payment-form-error')).toHaveTextContent(en.modules.erp.payments.form.lostAnswer);
            fetchMock.mockImplementationOnce(() => respond(201, { batch: batch({ id: 'pb9' }) }));
            await click(byId('erp-payment-form-save'));
            expect(sentTo()).toBe('/api/t/acme/erp/books/b1/payment-batches');
            expect(sentBody(0)).toMatchObject({ batchKind: 'SUPPLIER', bankAccountId: 'ba1', lines: [{ openItemId: 'oi1', payeeId: 'p9', amount: '80.00', remittance: 'INV-oi1' }] });
            expect(sentBody(0).commandId).toBeTruthy();
            expect(sentBody(1)).toEqual(sentBody(0));
            expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/payments/pb9');
        });
    });
});

describe('the next step', () => {
    const steps = ['submit', 'approve', 'release', 'edit'];
    it.each([
        ['submit', batch({ can: can({ edit: true, submit: true, cancel: true }) })],
        ['approve', batch({ status: 'SUBMITTED', can: can({ approve: true, return: true }) })],
        // Somebody who approved and prepared nothing sends it too.
        ['release', batch({ status: 'APPROVED', can: can({ release: true }) })],
        ['edit', batch({ status: 'APPROVED', approvalExpired: true, can: can({ edit: true, cancel: true }) })],
    ])('is to %s, and nothing else beside it', (step, b) => {
        show(b);
        expect(steps.filter((s) => byId(`erp-payment-${s}`))).toEqual([step]);
    });

    it('is nobody’s here when the person prepared the batch, and says who it waits for', () => {
        show(batch({ status: 'SUBMITTED', preparedByUserIds: ['u-ivo'] }));
        expect(steps.filter((s) => byId(`erp-payment-${s}`))).toEqual([]);
        expect(byId('erp-payment-batch-next')).toHaveTextContent(en.modules.erp.payments.next.ownPrepared);
    });

    it('keeps the other steps in the menu, cancelling with its reason', async () => {
        show(batch({ can: can({ edit: true, submit: true, cancel: true }) }));
        await click(screen.getByTestId('action-cluster-more'));
        await click(screen.getByText(en.modules.erp.payments.step.cancel));
        choose('erp-payment-cancel-code', ERP_BATCH_CANCEL_CODES[0]);
        fetchMock.mockImplementationOnce(() => respond(200, { batch: batch({ status: 'CANCELLED' }) }));
        await click(byId('erp-payment-cancel-confirm'));
        expect(sentTo()).toBe('/api/t/acme/erp/payment-batches/pb1/cancel');
        expect(sentBody()).toEqual({ expectedVersion: 5, cancelCode: ERP_BATCH_CANCEL_CODES[0] });
        expect(byId('erp-payment-batch-notice')).toHaveTextContent(en.modules.erp.payments.said.cancelled);
    });

    it('submits with an approver who prepared none of it', async () => {
        show(batch({ can: can({ submit: true }) }));
        await click(byId('erp-payment-submit'));
        expect(optionsOf('erp-payment-approver')).toEqual(['u-eva']);
        choose('erp-payment-approver', 'u-eva');
        fetchMock.mockImplementationOnce(() => respond(200, { batch: batch({ status: 'SUBMITTED', version: 6 }) }));
        await click(byId('erp-payment-submit-confirm'));
        expect(sentTo()).toBe('/api/t/acme/erp/payment-batches/pb1/submit');
        expect(sentBody()).toEqual({ expectedVersion: 5, approverUserId: 'u-eva' });
        expect(byId('erp-payment-batch-status')).toHaveTextContent(en.modules.erp.payments.status.SUBMITTED);
    });
});

describe('approving', () => {
    const waiting = batch({ status: 'SUBMITTED', can: can({ approve: true, return: true }) });

    it('shows who is paid, where, how much and when, and approves exactly that', async () => {
        show(waiting);
        await click(byId('erp-payment-approve'));
        const summary = byId('erp-payment-approve-summary');
        for (const text of ['2 payments', '100.00', '28 Dec 2026', 'Main account', '1234']) expect(summary).toHaveTextContent(text);
        const lines = screen.getAllByTestId('erp-payment-approve-line');
        expect(lines).toHaveLength(2);
        for (const text of ['Doma AD', '4321', '60.00', 'INV-1']) expect(lines[0]).toHaveTextContent(text);
        fetchMock.mockImplementationOnce(() => respond(200, { batch: batch({ status: 'APPROVED' }) }));
        await click(byId('erp-payment-approve-confirm'));
        expect(sentTo()).toBe('/api/t/acme/erp/payment-batches/pb1/decision');
        expect(sentBody()).toEqual({ expectedVersion: 5, decision: 'APPROVE', contentHash: 'hash-of-what-was-shown' });
        expect(byId('erp-payment-batch-notice')).toHaveTextContent(en.modules.erp.payments.said.approved);
    });

    it('sends the hash of what was read, not of what arrived behind the dialog', async () => {
        show(waiting);
        await click(byId('erp-payment-approve'));
        await act(async () => {
            mockSwrStore.set(paymentBatchPath('pb1'), { ...waiting, version: 7, contentHash: 'another', total: '999.00' });
            mockListeners.forEach((l) => l());
        });
        expect(byId('erp-payment-approve-summary')).toHaveTextContent('100.00');
        fetchMock.mockImplementationOnce(() => refuse(409, 'ERP_PAYMENT_CONTENT_CHANGED'));
        await click(byId('erp-payment-approve-confirm'));
        expect(sentBody()).toMatchObject({ expectedVersion: 5, contentHash: 'hash-of-what-was-shown' });
    });

    it.each([
        ['the batch changed', () => refuse(409, 'ERP_PAYMENT_CONTENT_CHANGED'), en.modules.erp.payments.step.stale.changed],
        ['no answer came', () => Promise.reject(new TypeError('offline')), en.modules.erp.payments.step.stale.lostAnswer],
    ])('reads the batch again and asks again when %s', async (_when, answer, said) => {
        show(waiting);
        await click(byId('erp-payment-approve'));
        fetchMock.mockImplementationOnce(answer);
        await click(byId('erp-payment-approve-confirm'));
        expect(byId('erp-payment-approve-confirm')).toBeNull();
        expect(byId('erp-payment-batch-notice')).toHaveTextContent(said);
        expect(readAgain(paymentBatchPath('pb1'))).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('shows any other refusal in the server’s words and stays', async () => {
        show(waiting);
        await click(byId('erp-payment-approve'));
        fetchMock.mockImplementationOnce(() => refuse(403, 'ERP_PAYMENT_LIMIT', {}, 'This is more than you may approve.'));
        await click(byId('erp-payment-approve-confirm'));
        expect(byId('erp-payment-step-error')).toHaveTextContent('This is more than you may approve.');
        expect(readAgain(paymentBatchPath('pb1'))).toBe(false);
    });

    it('sends back with a reason from the list', async () => {
        show(waiting);
        await click(screen.getByTestId('action-cluster-more'));
        await click(screen.getByText(en.modules.erp.payments.step.return));
        await click(byId('erp-payment-return-confirm'));
        expect(fetchMock).not.toHaveBeenCalled();
        expect(optionsOf('erp-payment-return-code')).toEqual([...ERP_BATCH_RETURN_CODES]);
        choose('erp-payment-return-code', ERP_BATCH_RETURN_CODES[0]);
        fetchMock.mockImplementationOnce(() => respond(200, { batch: batch({ revision: 2 }) }));
        await click(byId('erp-payment-return-confirm'));
        expect(sentBody()).toMatchObject({ expectedVersion: 5, decision: 'RETURN', returnCode: ERP_BATCH_RETURN_CODES[0] });
    });
});

describe('releasing', () => {
    it('says nothing reaches a bank from here and asks how to send it', async () => {
        show(batch({ status: 'APPROVED', can: can({ release: true }) }));
        await click(byId('erp-payment-release'));
        expect(byId('erp-payment-release-nothing-leaves')).toHaveTextContent('Nothing reaches a bank from here');
        await click(byId('erp-payment-release-confirm'));
        expect(byId('erp-payment-step-error')).toHaveTextContent(en.modules.erp.payments.step.needChannel);
        await click(byId('erp-payment-release-BANK_FILE'));
        const left = sent([line(1, { state: 'DISPATCHED' })], { can: can({ export: true }) });
        fetchMock.mockImplementationOnce(() => respond(200, { batch: left }));
        await click(byId('erp-payment-release-confirm'));
        expect(sentTo()).toBe('/api/t/acme/erp/payment-batches/pb1/release');
        expect(sentBody()).toEqual({ expectedVersion: 5, channel: 'BANK_FILE' });
        // It opens on how it was sent, and the file is the next step.
        expect(byId('erp-payment-sent-note')).toHaveTextContent(en.modules.erp.payments.sent.uploadByHand);
        expect(byId('erp-payment-file')).toBeInTheDocument();
    });

    it('sends taxes to the sandbox only', async () => {
        show(batch({ kind: 'TAX', status: 'APPROVED', can: can({ release: true, channels: ['PROVIDER'] }) }));
        await click(byId('erp-payment-release'));
        expect(byId('erp-payment-release-BANK_FILE')).toBeNull();
        fetchMock.mockImplementationOnce(() => refuse(409, 'ERP_PAYMENT_ALREADY_RELEASED'));
        await click(byId('erp-payment-release-confirm'));
        expect(sentBody()).toEqual({ expectedVersion: 5, channel: 'PROVIDER', provider: 'SYNTHETIC' });
        expect(readAgain(paymentBatchPath('pb1'))).toBe(true);
    });

    it('asks a provider for news and only reads', async () => {
        show(sent([line(1, { state: 'UNKNOWN', stateCode: 'NO_ANSWER' })], { can: can({ refresh: true }) }, { channel: 'PROVIDER', provider: 'SYNTHETIC', state: 'UNKNOWN' }));
        fetchMock.mockImplementationOnce(() => respond(200, { batch: batch(), asked: true }));
        await click(byId('erp-payment-refresh'));
        expect(sentTo()).toBe('/api/t/acme/erp/payment-batches/pb1/refresh');
        expect(byId('erp-payment-batch-notice')).toHaveTextContent(en.modules.erp.payments.refresh.asked);
    });

    it('reads a refused file here instead of saving it', async () => {
        show(sent([line(1, { state: 'DISPATCHED' })], { can: can({ export: true }) }));
        fetchMock.mockImplementationOnce(() => refuse(403, 'ERP_PAYMENT_EXPORT', {}, 'You may not download this file.'));
        await click(byId('erp-payment-file'));
        expect(sentTo()).toBe('/api/t/acme/erp/payment-batches/pb1/file');
        expect(byId('erp-payment-batch-notice')).toHaveTextContent('You may not download this file.');
        expect(readAgain(paymentBatchPath('pb1'))).toBe(true);
    });

    it('says a file with a failed payment is not sent again, and never asks for it to be uploaded', async () => {
        show(sent([line(1, { state: 'REJECTED', stateCode: 'NO_FUNDS' }), line(2, { state: 'DISPATCHED' })]));
        expect(byId('erp-payment-file')).toBeNull();
        await click(screen.getByRole('tab', { name: en.modules.erp.payments.batch.tabSent }));
        expect(byId('erp-payment-sent-note')).toHaveTextContent(en.modules.erp.payments.sent.fileClosed);
        await click(screen.getByRole('tab', { name: new RegExp(en.modules.erp.payments.batch.tabLines) }));
        await openLine(2);
        expect(byId('erp-payment-line-next')).toHaveTextContent(en.modules.erp.payments.lineNext.waitBank);
    });
});

describe('one payment', () => {
    const held = line(1, { state: 'UNKNOWN', stateCode: 'NO_ANSWER', holdOwnerUserId: 'u-ana' });
    const speak = { can: can({ recordNotice: true }) };

    it('that nobody knows the result of is held, watched by a person and never paid again', async () => {
        show(sent([held], speak));
        await openLine(1);
        expect(byId('erp-payment-line-next')).toHaveTextContent('Do not send it again');
        expect(byId('erp-payment-line-owner')).toHaveTextContent('Ana Petrova');
        expect(byId('erp-payment-line-again')).toBeNull();
    });

    it('says in words why a bank refused it, with the code the bank gave', async () => {
        show(sent([line(1, { state: 'REJECTED', stateCode: 'AC04' }), line(2, { state: 'REJECTED', stateCode: 'ZZ99' })]));
        await openLine(1);
        expect(byId('erp-payment-line-code')).toHaveTextContent(/^The account is closed \(AC04\)$/);
        await openLine(2);
        expect(byId('erp-payment-line-code')).toHaveTextContent('The answer said: ZZ99');
    });

    it('records what the bank says once, however often it is sent', async () => {
        show(sent([held], speak));
        await openLine(1);
        await click(byId('erp-payment-line-notice'));
        choose('erp-payment-notice-state', 'REJECTED');
        type('erp-payment-notice-evidence', 'Letter 77');
        type('erp-payment-notice-time', '00:00');
        await click(byId('erp-payment-notice-confirm'));
        expect(byId('erp-payment-step-error')).toHaveTextContent(en.modules.erp.payments.notice.need.code);
        expect(optionsOf('erp-payment-notice-code')).toEqual([...ERP_LINE_REJECT_CODES]);
        choose('erp-payment-notice-code', 'NO_FUNDS');
        fetchMock.mockRejectedValueOnce(new TypeError('offline'));
        await click(byId('erp-payment-notice-confirm'));
        expect(byId('erp-payment-step-error')).toHaveTextContent(en.modules.erp.payments.notice.lostAnswer);
        fetchMock.mockImplementationOnce(() => respond(200, { outcome: 'APPLIED' }));
        await click(byId('erp-payment-notice-confirm'));
        expect(sentTo()).toBe(`/api/t/acme${paymentNoticesPath('l1')}`);
        expect(sentBody(0)).toMatchObject({ expectedVersion: 3, state: 'REJECTED', code: 'NO_FUNDS', evidenceRef: 'Letter 77' });
        expect(sentBody(1)).toEqual(sentBody(0));
        expect(byId('erp-payment-line-said')).toHaveTextContent(en.modules.erp.payments.noticeAnswer.APPLIED);
        expect(readAgain(paymentBatchPath('pb1'))).toBe(true);
    });

    it('is not spoken for by whoever released it, and says so', async () => {
        show(sent([held], { releasedByUserId: 'u-ivo' }));
        await openLine(1);
        expect(byId('erp-payment-line-notice')).toBeNull();
        expect(byId('erp-payment-line-other-records')).toBeInTheDocument();
    });

    it('is linked to an approved match of money that left, and says what does not fit', async () => {
        mockSwrStore.set(bankMatchesPath('b1', { status: 'APPROVED' }), {
            items: [
                { id: 'k1', currency: 'EUR', cash: '-60.00', entryDay: '2026-12-28', documents: ['INV-1'] },
                { id: 'k2', currency: 'EUR', cash: '60.00', entryDay: '2026-12-28', documents: [] },
                { id: 'k3', currency: 'USD', cash: '-60.00', entryDay: '2026-12-28', documents: [] },
            ],
            nextCursor: null,
        });
        show(sent([line(1, { state: 'ACCEPTED' })], { can: can({ settle: true }) }));
        await openLine(1);
        await click(byId('erp-payment-line-settle'));
        expect(byId('erp-payment-settle-k2')).toBeNull();
        expect(byId('erp-payment-settle-k3')).toBeNull();
        await click(byId('erp-payment-settle-k1'));
        fetchMock.mockImplementationOnce(() => refuse(409, 'ERP_PAYMENT_SETTLEMENT_UNPROVEN', { why: 'OTHER_ACCOUNT' }));
        await click(byId('erp-payment-settle-confirm'));
        expect(sentTo()).toBe('/api/t/acme/erp/payment-instructions/l1/settlement');
        expect(sentBody()).toEqual({ expectedVersion: 3, matchId: 'k1' });
        expect(byId('erp-payment-step-error')).toHaveTextContent(en.modules.erp.payments.settle.why.OTHER_ACCOUNT);
    });

    it('that failed is made again only in a new batch that names it', async () => {
        show(sent([line(1, { state: 'REJECTED', stateCode: 'NO_FUNDS' })]));
        await openLine(1);
        expect(byId('erp-payment-line-code')).toHaveTextContent(en.modules.erp.payments.stateCode.NO_FUNDS);
        await click(byId('erp-payment-line-again'));
        fetchMock.mockImplementationOnce(() => respond(201, { batch: batch({ id: 'pb2' }) }));
        await click(byId('erp-payment-form-save'));
        expect(sentTo()).toBe('/api/t/acme/erp/books/b1/payment-batches');
        expect(sentBody()).toMatchObject({ batchKind: 'SUPPLIER', bankAccountId: 'ba1', lines: [{ openItemId: 'oi1', payeeId: 'p1', amount: '60.00', retryOfInstructionId: 'l1' }] });
        expect(mockPush).toHaveBeenCalledWith('/t/acme/erp/payments/pb2');
    });

    it('that was made again links the batch that did', async () => {
        mockSwrStore.set(paymentNoticesPath('l1'), { payment: null, notices: [] });
        mockSwrStore.set(paymentNoticesPath('l9'), { payment: { batchId: 'pb2', batchNumber: 13 }, notices: [] });
        show(sent([line(1, { state: 'REJECTED', retriedByInstructionId: 'l9' })]));
        await openLine(1);
        expect(byId('erp-payment-line-again')).toBeNull();
        expect(screen.getByTestId('erp-payment-line-link')).toHaveAttribute('href', '/t/acme/erp/payments/pb2');
    });
});

describe('editing', () => {
    it('says it needs approval again and names the version on screen', async () => {
        const approved = batch({ status: 'APPROVED', approvalExpired: true, executionDay: '2999-01-01', can: can({ edit: true }) });
        show(approved);
        await click(byId('erp-payment-edit'));
        expect(byId('erp-payment-form-reapprove')).toBeInTheDocument();
        await click(byId('erp-payment-item-held:l2'));
        type('erp-payment-amount-held:l1', '50');
        fetchMock.mockImplementationOnce(() => refuse(409, 'ERP_STALE_VERSION'));
        await click(byId('erp-payment-form-save'));
        expect(sentTo()).toBe('/api/t/acme/erp/payment-batches/pb1/edit');
        expect(sentBody()).toEqual({ expectedVersion: 5, executionDay: '2999-01-01', lines: [{ openItemId: 'oi1', payeeId: 'p1', amount: '50.00', remittance: 'INV-1' }] });
        expect(byId('erp-payment-form-save')).toBeNull();
        expect(byId('erp-payment-batch-notice')).toHaveTextContent(en.modules.erp.payments.step.stale.changed);
        expect(readAgain(paymentBatchPath('pb1'))).toBe(true);
    });
});

describe('a salary batch', () => {
    it('shows its count and total alone without payroll access', () => {
        show(batch({ kind: 'PAYROLL', status: 'SUBMITTED', lines: null }));
        const said = byId('erp-payment-lines-withheld');
        for (const text of ['2 payments', '100.00', 'payroll access']) expect(said).toHaveTextContent(text);
        expect(screen.queryByTestId('erp-payment-lines-table')).toBeNull();
        expect(document.body).not.toHaveTextContent('Doma AD');
    });

    it('counts one payment as one', async () => {
        const { unmount } = show(batch({ kind: 'PAYROLL', status: 'SUBMITTED', lineCount: 1, lines: null }));
        expect(byId('erp-payment-lines-withheld')).toHaveTextContent('It holds 1 payment for');
        unmount();
        show(batch({ status: 'SUBMITTED', lineCount: 1, lines: [line(1)], can: can({ approve: true }) }));
        await click(byId('erp-payment-approve'));
        expect(byId('erp-payment-approve-summary')).toHaveTextContent(/^1 payment, /);
    });
});

describe('the approvals and history', () => {
    it('names who did what, and an approval that no longer counts', async () => {
        const approval = (id: string, over: object) => ({ id, revision: 1, current: false, decision: 'APPROVE', returnCode: null, approverUserId: 'u-eva', decidedAt: '2026-12-20T10:00:00.000Z', ...over });
        show(
            batch({
                status: 'SUBMITTED', revision: 2, requiredApprovals: 2, submittedAt: '2026-12-20T09:00:00.000Z', submittedByUserId: 'u-ana',
                approvals: [approval('a1', {}), approval('a2', { decision: 'RETURN', returnCode: ERP_BATCH_RETURN_CODES[0], decidedAt: '2026-12-20T11:00:00.000Z' })] as never,
            }),
        );
        await click(screen.getByText(en.modules.erp.payments.batch.tabHistory));
        const h = en.modules.erp.payments.history;
        const rows = screen.getAllByTestId('erp-payment-history-row');
        expect(rows.map((r) => r.querySelector('p')?.textContent)).toEqual([h.RETURN, h.APPROVE, h.submitted, h.created]);
        expect(rows[0]).toHaveTextContent(en.modules.erp.payments.returnCode[ERP_BATCH_RETURN_CODES[0]]);
        expect(rows[0]).not.toHaveTextContent(h.earlier);
        expect(rows[1]).toHaveTextContent(h.earlier);
        expect(rows[1]).toHaveTextContent('Eva Koleva');
        expect(byId('erp-payment-approvals-given')).toHaveTextContent('0 of 2');
    });
});

describe('the copy', () => {
    type Tree = { [key: string]: string | Tree };
    const leaves = (tree: Tree, at = ''): string[] => Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [`${at}${k}`] : leaves(v, `${at}${k}.`)));
    const payments = (m: unknown) => (m as { modules: { erp: { payments: Tree } } }).modules.erp.payments;
    const mine = [
        'page.tsx', 'PaymentBatchesClient.tsx', 'filter-defs.ts', 'BatchFormModal.tsx',
        ...fs.readdirSync(path.resolve(__dirname, '../../src/app/t/[tenantSlug]/(app)/erp/payments/[batchId]')).map((f) => `[batchId]/${f}`),
    ];

    it('is the same set of sentences in both languages', () => {
        expect(leaves(payments(bg)).sort()).toEqual(leaves(payments(en)).sort());
    });

    it('holds every sentence the screens name', () => {
        const dir = path.resolve(__dirname, '../../src/app/t/[tenantSlug]/(app)/erp/payments');
        const known = new Set(leaves(payments(en)));
        const named = mine.flatMap((f) => [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/'erp\.payments\.([\w.]+)'/g)].map((m) => m[1]));
        expect(named.length).toBeGreaterThan(80);
        expect([...new Set(named)].filter((key) => !known.has(key))).toEqual([]);
        // Sentences chosen by a value the server returns.
        const byValue = [
            ...ERP_BATCH_STATUSES.map((v) => `status.${v}`),
            ...ERP_BATCH_KINDS.map((v) => `kind.${v}`),
            ...ERP_LINE_STATES.map((v) => `lineState.${v}`),
            ...ERP_PAYMENT_CHANNELS.flatMap((v) => [`channel.${v}`, `channelDesc.${v}`]),
            ...ERP_BATCH_RETURN_CODES.map((v) => `returnCode.${v}`),
            ...ERP_BATCH_CANCEL_CODES.map((v) => `cancelCode.${v}`),
            ...['NO_FUNDS', 'EDITED_OUT', 'BATCH_CANCELLED', 'PROVIDER_REFUSED', 'NO_ANSWER', 'CONFLICTING_NOTICES', 'PROVIDER_SETTLED', ...ERP_LINE_REJECT_CODES].map((v) => `stateCode.${v}`),
            ...['ACCEPTED', 'REJECTED', 'SETTLED'].map((v) => `noticeState.${v}`),
            ...['APPLIED', 'NO_CHANGE', 'STALE', 'CONFLICT'].map((v) => `noticeAnswer.${v}`),
            ...['NO_CHANGE', 'STALE', 'CONFLICT'].map((v) => `noticeOutcome.${v}`),
            ...['SENDING', 'SENT', 'REFUSED', 'UNKNOWN'].map((v) => `sent.stateOf.${v}`),
            ...['create', 'edit', 'again'].flatMap((v) => [`form.title_${v}`, `form.desc_${v}`, `form.save_${v}`]),
            ...['uploadFile', 'waitProvider', 'held', 'conflict', 'waitStatement', 'providerSettled', 'payAgain', 'madeAgain'].flatMap((v) => [`lineNext.${v}`, `lineNextShort.${v}`]),
            ...['submit', 'returned', 'ownPrepared', 'approve', 'secondApproval', 'otherApproves', 'expired', 'ownPreparedRelease', 'release', 'otherReleases', 'paused'].map((v) => `next.${v}`),
        ];
        expect(byValue.filter((key) => !known.has(key))).toEqual([]);
    });
});
