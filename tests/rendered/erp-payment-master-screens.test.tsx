/**
 * The payees, amounts to pay and payment limits of an ERP book (Inflect
 * Business P21), rendered over one book.
 *
 *   1. A payee's account is judged where it is verified: a different account
 *      on the supplier's last bill and a shared account are warnings, the
 *      whole number is shown, and a call goes to a number already on file.
 *   2. Every step is offered only as the server says (`can`), names the
 *      version on screen, and after a change by somebody else the record is
 *      read again and the person acts again.
 *   3. A form sent again after a lost answer keeps its command id; a changed
 *      one is a new command.
 *   4. A salary names nobody without payroll access, and its amount and day
 *      are said to be withheld, never zero or empty; an accepted declaration
 *      is said to approve nothing.
 *   5. A proposed limit is read beside the one in force, and its proposer may
 *      take it back.
 *   6. Both languages hold every sentence these screens use.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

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
    usePathname: () => '/t/acme/erp/payments/payees',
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
const mockSwrPaths: string[] = [];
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
            if (path) mockSwrPaths.push(path);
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
    const members = { data: [{ id: 'u-ana', name: 'Ana Petrova', email: 'ana@example.test' }, { id: 'u-ivo', name: 'Ivo Dimitrov', email: 'ivo@example.test' }] };
    return { useTenantMembers: () => members };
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
        options?: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
    }) => (
        <select data-testid={id} value={selected?.value ?? '__none'} onChange={(e) => setSelected(options?.find((o) => o.value === e.target.value) ?? null)}>
            <option value="__none">—</option>
            {(options ?? []).map((o) => (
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
import { AddAmountModal } from '@/app/t/[tenantSlug]/(app)/erp/payments/amounts/AddAmountModal';
import { AmountsClient } from '@/app/t/[tenantSlug]/(app)/erp/payments/amounts/AmountsClient';
import { AmountSheet } from '@/app/t/[tenantSlug]/(app)/erp/payments/amounts/AmountSheet';
import { LimitsClient } from '@/app/t/[tenantSlug]/(app)/erp/payments/limits/LimitsClient';
import { LimitSheet } from '@/app/t/[tenantSlug]/(app)/erp/payments/limits/LimitSheet';
import { ProposeLimitModal } from '@/app/t/[tenantSlug]/(app)/erp/payments/limits/ProposeLimitModal';
import { AddPayeeModal } from '@/app/t/[tenantSlug]/(app)/erp/payments/payees/AddPayeeModal';
import { PayeesClient } from '@/app/t/[tenantSlug]/(app)/erp/payments/payees/PayeesClient';
import { PayeeSheet } from '@/app/t/[tenantSlug]/(app)/erp/payments/payees/PayeeSheet';
import { ERP_FILING_SERVICES } from '@/lib/erp/nap-authority';
import {
    amountBody,
    EMPTY_AMOUNT_FORM,
    limitsPath,
    obligationsPath,
    payableReturnsPath,
    payeesPath,
    PAYMENT_LIMIT_STATUSES,
    type LimitWire,
    type ObligationWire,
    type PayeeWire,
} from '@/lib/erp/payment-master-ui';
import { PAYABLE_RETURN_KINDS } from '@/lib/erp/nap-payments';
import {
    ERP_OBLIGATION_KINDS,
    ERP_OBLIGATION_STATUSES,
    ERP_PAYEE_KINDS,
    ERP_PAYEE_REJECT_CODES,
    ERP_PAYEE_RETIRE_CODES,
    ERP_PAYEE_STATUSES,
    ERP_PAYEE_VERIFY_METHODS,
} from '@/lib/erp/payments';
import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

const IBAN = 'BG80BNBG96611020345678';
const book = (prepare = true) => ({ id: 'b1', code: 'MAIN', entityLabel: 'Acme Ltd', status: 'OPEN', prepare });

function payee(over: Partial<PayeeWire> = {}): PayeeWire {
    return {
        id: 'p1', bookId: 'b1', payeeKind: 'SUPPLIER', supplierId: 's1', legalName: 'BORYA OOD', iban: IBAN, ibanTail: '5678', bic: 'BNBGBGSF', status: 'PENDING',
        verifyMethod: null, verifyEvidenceRef: null, rejectCode: null, retireCode: null, billAccount: 'SAME', sharedWithPayees: 0, createdByUserId: 'u-ana',
        createdAt: '2026-03-10T08:00:00.000Z', decidedByUserId: null, decidedAt: null, retiredByUserId: null, retiredAt: null, version: 3, can: { decide: false, retire: false }, ...over,
    } as PayeeWire;
}
function amount(over: Partial<ObligationWire> = {}): ObligationWire {
    return {
        id: 'o1', bookId: 'b1', obligationKind: 'TAX', source: 'DECLARED', sourceKey: 'VAT-2026-03', sourceRevision: 1, label: 'VAT March', redacted: false,
        payee: { id: 'p2', payeeKind: 'TAX_AUTHORITY', legalName: 'NAP SOFIA', ibanTail: '4321', status: 'VERIFIED' }, ledgerAccount: { id: 'a1', code: '453', label: 'VAT payable' },
        amount: '1250.40', currency: 'EUR', dueDay: '2026-04-14', filingId: null, status: 'PROPOSED', inPayments: '200.40', paid: '0.00', remaining: '1050.00', paidOutside: null, createdByUserId: 'u-ana',
        createdAt: '2026-03-10T08:00:00.000Z', decidedByUserId: null, decidedAt: null, withdrawnByUserId: null, withdrawnAt: null, version: 2, can: { decide: false, withdraw: false }, ...over,
    } as ObligationWire;
}
const salary = (over: Partial<ObligationWire> = {}) =>
    amount({
        id: 'o2', obligationKind: 'PAYROLL', sourceKey: null, label: null, redacted: true, payee: null, amount: null, remaining: null, inPayments: null, paid: null, dueDay: null, ...over,
    });
function limit(over: Partial<LimitWire> = {}): LimitWire {
    return {
        id: 'l2', bookId: 'b1', revision: 2, status: 'PROPOSED', bankAccount: { id: 'ba1', label: 'Main account', tail: '1234', currency: 'EUR' }, debtorBic: 'BNBGBGSF',
        instructionMax: '2000.00', batchMax: '6000.00', dayMax: '9000.00', secondApproverFrom: '5000.00', approvalDays: 5, proposedByUserId: 'u-ana',
        createdAt: '2026-03-10T08:00:00.000Z', decidedByUserId: null, decidedAt: null, withdrawnByUserId: null, withdrawnAt: null, version: 1, can: { decide: false, withdraw: false }, ...over,
    } as LimitWire;
}
const inForce = () => limit({ id: 'l1', revision: 1, status: 'IN_FORCE', instructionMax: '1000.00', secondApproverFrom: null, decidedByUserId: 'u-ivo', decidedAt: '2026-01-05T08:00:00.000Z', version: 2 });

function respond(status: number, answer: unknown) {
    return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(answer), text: () => Promise.resolve(JSON.stringify(answer)) } as Response);
}
const refusal = (reason: string, message: string) => respond(409, { error: { code: 'CONFLICT', message, details: { reason } } });

let fetchMock: jest.Mock;
beforeEach(() => {
    mockSwrStore.clear();
    mockSwrErrors.clear();
    mockSwrPaths.length = 0;
    mockMutate.mockClear();
    mockApiGet.mockReset();
    mockApiGet.mockImplementation(() => Promise.resolve({ items: [], nextCursor: null }));
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});

const byId = (id: string) => document.getElementById(id) as HTMLElement;
const click = async (id: string) => {
    await act(async () => {
        fireEvent.click(byId(id));
    });
};
const pick = async (id: string, value: string) => {
    await act(async () => {
        fireEvent.change(screen.getByTestId(id), { target: { value } });
    });
};
const type = (id: string, value: string) => fireEvent.change(byId(id), { target: { value } });
const sentBody = (call = 0) => JSON.parse((fetchMock.mock.calls[call][1] as RequestInit).body as string) as Record<string, unknown>;
const sentTo = (call = 0) => fetchMock.mock.calls[call][0] as string;
const nameOf = (id: string | null) => ({ 'u-ana': 'Ana Petrova', 'u-ivo': 'Ivo Dimitrov' })[id ?? ''] ?? 'a member';
const settle = async () => {
    await act(async () => {});
};

describe('the payees', () => {
    const show = (rows: PayeeWire[], prepare = true, openId: string | null = null) =>
        render(
            <PayeesClient books={[book(prepare)]} payroll={false} initialBookId="b1" initial={{ items: rows, nextCursor: null } as never} initialPath={payeesPath('b1')} serverFilters={{}} initialPayeeId={openId} />,
        );

    it('list the account by its tail, what the last bill says and who shares it', async () => {
        show([payee({ billAccount: 'DIFFERENT', sharedWithPayees: 2 }), payee({ id: 'p9', payeeKind: 'OTHER', supplierId: null, legalName: 'LANDLORD', billAccount: 'NOT_STATED' })]);
        await settle();
        const [, first, second] = within(byId('erp-payment-payees-table')).getAllByRole('row');
        expect(first).toHaveTextContent('BORYA OOD');
        expect(first).toHaveTextContent('•••• 5678');
        expect(first).toHaveTextContent('Different');
        expect(first).toHaveTextContent('2');
        expect(first).not.toHaveTextContent(IBAN);
        expect(second).toHaveTextContent('No bill to compare');
    });

    it('offer adding one only where the book takes it from this person', async () => {
        const { unmount } = show([payee()], true);
        expect(byId('erp-payment-payees-add')).toHaveTextContent('Payee');
        unmount();
        show([payee()], false);
        expect(byId('erp-payment-payees-add')).toBeNull();
        await settle();
    });

    it('open from the address', async () => {
        mockSwrStore.set('/erp/payees/p1', payee());
        show([payee()], true, 'p1');
        await settle();
        expect(byId('erp-payee-iban')).toHaveTextContent('BG80 BNBG 9661 1020 3456 78');
    });
});

describe('a payee', () => {
    const onChanged = jest.fn();
    beforeEach(() => onChanged.mockClear());
    const show = (p: PayeeWire) => {
        mockSwrStore.set('/erp/payees/p1', p);
        return render(<PayeeSheet payeeId="p1" nameOf={nameOf} onClose={jest.fn()} onChanged={onChanged} />);
    };

    it('warns of another account on the last bill and of a shared one', () => {
        show(payee({ billAccount: 'DIFFERENT', sharedWithPayees: 1 }));
        expect(byId('erp-payee-bill-different')).toHaveTextContent('names another account');
        expect(byId('erp-payee-shared')).toBeInTheDocument();
        expect(byId('erp-payee')).toHaveTextContent('A changed account is a new payee, and somebody verifies it again.');
    });

    it('is not verified by whoever entered it, and says why', () => {
        show(payee({ createdByUserId: 'u-ivo' }));
        expect(byId('erp-payee-verify')).toBeNull();
        expect(byId('erp-payee-reject')).toBeNull();
        expect(byId('erp-payee-waiting')).toHaveTextContent('Somebody else must verify a payee you entered.');
    });

    it('is verified by naming how and where the evidence is, at the version on screen', async () => {
        show(payee({ billAccount: 'DIFFERENT', can: { decide: true, retire: false } }));
        await click('erp-payee-verify');
        expect(byId('erp-payee-call-back')).toHaveTextContent('use a number you already had on file. Never use a number from the message that gave the account.');
        expect(byId('erp-payee-step-bill-different')).toBeInTheDocument();
        await click('erp-payee-step-confirm');
        expect(byId('erp-payee-step-error')).toHaveTextContent('Say how you checked the account.');
        await pick('erp-payee-step-code', 'CALL_BACK_KNOWN_NUMBER');
        expect(byId('erp-payee-step-error')).toBeNull();
        await click('erp-payee-step-confirm');
        expect(byId('erp-payee-step-error')).toHaveTextContent('Say where the evidence is kept.');
        expect(fetchMock).not.toHaveBeenCalled();
        type('erp-payee-step-evidence', ' call-note-12 ');
        fetchMock.mockReturnValue(
            respond(200, { payee: payee({ status: 'VERIFIED', verifyMethod: 'CALL_BACK_KNOWN_NUMBER', verifyEvidenceRef: 'call-note-12', decidedByUserId: 'u-ivo', decidedAt: '2026-03-11T08:00:00.000Z', version: 4 }), replayed: false }),
        );
        await click('erp-payee-step-confirm');
        expect(sentTo()).toBe('/api/t/acme/erp/payees/p1/decision');
        expect(sentBody()).toEqual({ expectedVersion: 3, decision: 'VERIFY', verifyMethod: 'CALL_BACK_KNOWN_NUMBER', verifyEvidenceRef: 'call-note-12' });
        expect(byId('erp-payee-notice')).toHaveTextContent('can be paid');
        expect(byId('erp-payee-history')).toHaveTextContent('Verified by Ivo Dimitrov');
        expect(byId('erp-payee-history')).toHaveTextContent('call-note-12');
        expect(onChanged).toHaveBeenCalledTimes(1);
    });

    it('is rejected with a code, and retired with one', async () => {
        show(payee({ can: { decide: true, retire: true } }));
        fetchMock.mockReturnValue(respond(200, { payee: payee({ status: 'REJECTED', rejectCode: 'WRONG_HOLDER', version: 4, can: { decide: false, retire: true } }) }));
        await click('erp-payee-reject');
        await pick('erp-payee-step-code', 'WRONG_HOLDER');
        await click('erp-payee-step-confirm');
        expect(sentBody()).toEqual({ expectedVersion: 3, decision: 'REJECT', rejectCode: 'WRONG_HOLDER' });
        await click('erp-payee-retire');
        await pick('erp-payee-step-code', 'ACCOUNT_CHANGED');
        expect(byId('erp-payee-new-account')).toHaveTextContent('A changed account is a new payee');
        await click('erp-payee-step-confirm');
        expect(sentTo(1)).toBe('/api/t/acme/erp/payees/p1/retire');
        expect(sentBody(1)).toEqual({ expectedVersion: 4, retireCode: 'ACCOUNT_CHANGED' });
    });

    it('is read again when somebody decided it meanwhile, and nothing is sent twice', async () => {
        show(payee({ can: { decide: true, retire: false } }));
        fetchMock.mockReturnValue(refusal('ERP_PAYEE_DECIDED', 'This payee was already decided.'));
        await click('erp-payee-reject');
        await pick('erp-payee-step-code', 'OTHER');
        mockMutate.mockClear();
        await click('erp-payee-step-confirm');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(mockMutate).toHaveBeenCalledWith('/erp/payees/p1', undefined);
        expect(byId('erp-payee-notice')).toHaveTextContent('decide again');
        expect(byId('erp-payee-step-confirm')).toBeNull();
        expect(onChanged).toHaveBeenCalledTimes(1);
    });
});

describe('adding a payee', () => {
    const onDone = jest.fn();
    beforeEach(() => {
        onDone.mockClear();
        mockApiGet.mockImplementation(() => Promise.resolve({ items: [{ id: 's1', legalName: 'Borya OOD' }], nextCursor: null }));
    });
    const show = async (payroll = false) => {
        render(<AddPayeeModal bookId="b1" payroll={payroll} open onClose={jest.fn()} onDone={onDone} />);
        await settle();
    };
    const options = (id: string) => within(screen.getByTestId(id)).getAllByRole('option').map((o) => o.getAttribute('value'));

    it('names an employee only with payroll access', async () => {
        await show();
        expect(options('erp-payee-kind')).toEqual(['__none', 'SUPPLIER', 'TAX_AUTHORITY', 'OTHER']);
    });
    it('offers an employee to a payroll reader', async () => {
        await show(true);
        expect(options('erp-payee-kind')).toContain('EMPLOYEE');
    });

    it('keeps the command id for a lost answer and renews it when the input changes', async () => {
        await show();
        await pick('erp-payee-supplier', 's1');
        expect(byId('erp-payee-name')).toHaveValue('Borya OOD');
        type('erp-payee-new-iban', 'BG80 BNBG 9661 1020 3456 79');
        type('erp-payee-bic', 'BNBGBGSF');
        await click('erp-payee-save');
        expect(byId('erp-payee-add-error')).toHaveTextContent('This IBAN is not valid.');
        expect(fetchMock).not.toHaveBeenCalled();

        type('erp-payee-new-iban', 'BG80 BNBG 9661 1020 3456 78');
        fetchMock.mockRejectedValueOnce(new Error('offline'));
        await click('erp-payee-save');
        expect(byId('erp-payee-add-error')).toHaveTextContent('could not be added');
        fetchMock.mockReturnValueOnce(refusal('ERP_PAYEE_EXISTS', 'This payee already has this account.'));
        await click('erp-payee-save');
        expect(sentTo()).toBe('/api/t/acme/erp/books/b1/payees');
        expect(sentBody(0)).toMatchObject({ payeeKind: 'SUPPLIER', supplierId: 's1', legalName: 'Borya OOD', iban: IBAN, bic: 'BNBGBGSF' });
        expect(sentBody(1).commandId).toBe(sentBody(0).commandId);
        expect(byId('erp-payee-add-error')).toHaveTextContent('This payee already has this account.');

        type('erp-payee-name', 'Borya EOOD');
        fetchMock.mockReturnValueOnce(respond(201, { payee: payee({ id: 'p7' }), replayed: false }));
        await click('erp-payee-save');
        expect(sentBody(2).commandId).not.toBe(sentBody(0).commandId);
        expect(onDone).toHaveBeenCalledWith('p7');
    });
});

describe('the amounts to pay', () => {
    it('say a salary is owed, and that its amount and day are withheld', async () => {
        render(
            <AmountsClient
                books={[book(false)]} payroll={false} initialBookId="b1" initial={{ items: [amount(), salary(), amount({ id: 'o3', status: 'WITHDRAWN' })], nextCursor: null } as never}
                initialPath={obligationsPath('b1')} serverFilters={{}} initialAmountId={null}
            />,
        );
        await settle();
        const [, tax, wage, withdrawn] = within(byId('erp-payment-amounts-table')).getAllByRole('row');
        expect(tax).toHaveTextContent('VAT March');
        expect(tax).toHaveTextContent('NAP SOFIA');
        expect(tax).toHaveTextContent('1,050.00');
        expect(wage).toHaveTextContent('Salary payment');
        // Amount, still to pay and day: withheld, not zero and not empty.
        expect(within(wage).getAllByText('Withheld')).toHaveLength(3);
        expect(wage).not.toHaveTextContent(/[0-9]|Nothing/);
        expect(withdrawn).toHaveTextContent('Nothing');
        expect(byId('erp-payment-amounts-add')).toBeNull();
        expect(document.body).toHaveTextContent('An accepted tax declaration never adds or approves one.');
    });
});

describe('an amount to pay', () => {
    const onChanged = jest.fn();
    const show = (o: ObligationWire) => {
        mockSwrStore.set(`/erp/payment-obligations/${o.id}`, o);
        return render(<AmountSheet amountId={o.id} nameOf={nameOf} onClose={jest.fn()} onChanged={onChanged} />);
    };

    it('hides whom a salary is for, and who entered it', () => {
        show(salary());
        expect(byId('erp-amount-redacted')).toBeInTheDocument();
        for (const figure of ['total', 'remaining', 'in-payments', 'paid']) {
            expect(byId(`erp-amount-${figure}`)).toHaveTextContent('Withheld');
            expect(byId(`erp-amount-${figure}`)).not.toHaveTextContent(/[0-9]/);
        }
        expect(byId('erp-amount')).not.toHaveTextContent('—');
        expect(byId('erp-amount-source')).toBeNull();
        expect(byId('erp-amount-actions')).toBeNull();
        expect(byId('erp-amount-waiting')).toBeNull();
        expect(document.body).not.toHaveTextContent('Ana Petrova');
    });

    it('says an accepted declaration approves nothing, and that an unverified payee is not paid', () => {
        show(amount({ filingId: 'f1', payee: { ...amount().payee, status: 'PENDING' } as ObligationWire['payee'] }));
        expect(byId('erp-amount-filing-note')).toHaveTextContent('Accepting the declaration did not add or approve this amount.');
        expect(byId('erp-amount-payee-unverified')).toBeInTheDocument();
        expect(byId('erp-amount-waiting')).toHaveTextContent('A person who may approve payments decides this.');
    });

    it('is approved by somebody else, at the version on screen', async () => {
        show(amount({ can: { decide: true, withdraw: false } }));
        expect(byId('erp-amount-withdraw')).toBeNull();
        fetchMock.mockReturnValue(respond(200, { obligation: amount({ status: 'APPROVED', decidedByUserId: 'u-ivo', decidedAt: '2026-03-11T08:00:00.000Z', version: 3 }) }));
        await click('erp-amount-approve');
        await click('erp-amount-step-confirm');
        expect(sentTo()).toBe('/api/t/acme/erp/payment-obligations/o1/decision');
        expect(sentBody()).toEqual({ expectedVersion: 2, decision: 'APPROVE' });
        expect(byId('erp-amount-source')).toHaveTextContent('Approved by Ivo Dimitrov');
    });

    it('is withdrawn, and a refusal is shown in the server\'s words', async () => {
        show(amount({ createdByUserId: 'u-ivo', can: { decide: false, withdraw: true } }));
        expect(byId('erp-amount-waiting')).toHaveTextContent('Somebody else must approve what you prepared.');
        fetchMock.mockReturnValueOnce(refusal('ERP_FORBIDDEN_NOW', 'You may not change this amount.'));
        await click('erp-amount-withdraw');
        expect(document.body).toHaveTextContent('The amount will not be paid. Nothing holds it now.');
        await click('erp-amount-step-confirm');
        expect(sentTo()).toBe('/api/t/acme/erp/payment-obligations/o1/withdraw');
        expect(sentBody()).toEqual({ expectedVersion: 2 });
        expect(byId('erp-amount-step-error')).toHaveTextContent('You may not change this amount.');
        // Put into a payment meanwhile: read again, and the person decides again.
        fetchMock.mockReturnValueOnce(refusal('ERP_PAYMENT_OBLIGATION_IN_BATCH', 'A payment on its way still holds some of this amount.'));
        mockMutate.mockClear();
        await click('erp-amount-step-confirm');
        expect(byId('erp-amount-step-confirm')).toBeNull();
        expect(mockMutate).toHaveBeenCalledWith('/erp/payment-obligations/o1', undefined);
    });

    it('part paid, closes only what is left, and says who withdrew it', async () => {
        show(amount({ status: 'APPROVED', inPayments: '500.00', paid: '500.00', remaining: '750.40', decidedByUserId: 'u-ana', decidedAt: '2026-03-11T08:00:00.000Z', can: { decide: false, withdraw: true } }));
        expect(byId('erp-amount-paid')).toHaveTextContent('500.00');
        expect(byId('erp-amount-withdrawn-by')).toBeNull();
        await click('erp-amount-withdraw');
        expect(document.body).toHaveTextContent('What was paid stays recorded as paid');
        fetchMock.mockReturnValueOnce(respond(200, {
            obligation: amount({ status: 'WITHDRAWN', inPayments: '500.00', paid: '500.00', remaining: '0.00', withdrawnByUserId: 'u-ivo', withdrawnAt: '2026-03-12T08:00:00.000Z', version: 3 }),
        }));
        await click('erp-amount-step-confirm');
        expect(byId('erp-amount-withdrawn-by')).toHaveTextContent('Withdrawn by Ivo Dimitrov');
        expect(byId('erp-amount-paid')).toHaveTextContent('500.00');
        expect(byId('erp-amount-remaining')).toHaveTextContent('Nothing');
    });

    it('that seems to be paid already says by what, and to a reader without the bank only that it does', () => {
        const by = (over: Partial<NonNullable<ObligationWire['paidOutside']>>) => ({ code: 'BANK_MATCH' as const, day: null, matchId: null, voucherId: null, voucherNumber: null, ...over });
        const first = show(amount({ status: 'APPROVED', paidOutside: by({ day: '2026-04-10', matchId: 'm1' }) }));
        expect(byId('erp-amount-paid-outside')).toHaveTextContent('This may already be paid. A bank match of');
        expect(byId('erp-amount-paid-outside-match')).toHaveAttribute('href', '/t/acme/erp/bank/matches?match=m1');
        first.unmount();
        const second = show(amount({ status: 'APPROVED', paidOutside: by({}) }));
        expect(byId('erp-amount-paid-outside')).toHaveTextContent('Ask somebody with bank access to check it.');
        expect(byId('erp-amount-paid-outside-match')).toBeNull();
        second.unmount();
        show(amount({ status: 'APPROVED', paidOutside: by({ code: 'CASH_VOUCHER', day: '2026-04-10', voucherId: 'v1', voucherNumber: 12 }) }));
        expect(byId('erp-amount-paid-outside')).toHaveTextContent('Cash voucher 12 of');
    });

    it('is added from the payees, accounts and day a person chose', async () => {
        const onDone = jest.fn();
        mockApiGet.mockImplementation(() => Promise.resolve({ items: [payee({ id: 'p2', payeeKind: 'TAX_AUTHORITY', status: 'VERIFIED', legalName: 'NAP SOFIA' }), payee()], nextCursor: null }));
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=NONE', {
            items: [{ id: 'a1', code: '453', label: 'VAT payable', currency: null, nature: 'CREDIT', restricted: false, requiredDimensions: [] }],
        });
        mockSwrStore.set('/erp/filings?bookId=b1', { items: [{ id: 'f1', service: 'VAT_RETURN', periodLabel: '2026-03' }] });
        render(<AddAmountModal bookId="b1" payroll={false} open onClose={jest.fn()} onDone={onDone} />);
        await settle();
        expect(within(screen.getByTestId('erp-amount-kind')).queryByText('Salary')).toBeNull();
        expect(within(screen.getByTestId('erp-amount-payee-pick')).queryByText(/BORYA/)).toBeNull();
        expect(byId('erp-amount-add-filing-note')).toHaveTextContent('never adds or approves an amount');
        expect(screen.getByTestId('erp-amount-filing')).toHaveTextContent('VAT return 2026-03');
        type('erp-amount-label', 'VAT March');
        await pick('erp-amount-payee-pick', 'p2');
        type('erp-amount-value', '1250.40');
        await pick('erp-amount-due', '2026-04-14');
        await pick('erp-amount-account', 'a1');
        await click('erp-amount-save');
        expect(byId('erp-amount-add-error')).toHaveTextContent('Enter a reference');
        type('erp-amount-source', 'VAT-2026-03');
        fetchMock.mockReturnValue(respond(201, { obligation: amount({ id: 'o9' }) }));
        await click('erp-amount-save');
        expect(sentTo()).toBe('/api/t/acme/erp/books/b1/payment-obligations');
        expect(sentBody()).toMatchObject({
            obligationKind: 'TAX', sourceKey: 'VAT-2026-03', sourceRevision: 1, label: 'VAT March', payeeId: 'p2', ledgerAccountId: 'a1', amount: '1250.40', currency: 'EUR', dueDay: '2026-04-14',
        });
        expect(onDone).toHaveBeenCalledWith('o9');
    });
});

describe('paying a tax to НАП', () => {
    const copied = jest.fn(() => Promise.resolve());
    const toNap = (over: Partial<ObligationWire> = {}) =>
        amount({ status: 'APPROVED', napPayment: { code: '110000', taxpayerId: '831641791', document: { service: 'VAT_RETURN', periodLabel: '2026-03' } }, ...over } as Partial<ObligationWire>);
    const show = (o: ObligationWire) => {
        mockSwrStore.set(`/erp/payment-obligations/${o.id}`, o);
        return render(<AmountSheet amountId={o.id} nameOf={nameOf} onClose={jest.fn()} onChanged={jest.fn()} />);
    };
    beforeEach(() => {
        copied.mockClear();
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copied } });
    });

    it('gives each value to copy, and what is left rather than the whole amount', async () => {
        show(toNap());
        expect(byId('erp-nap-pay-code')).toHaveTextContent('110000 Taxes for the central budget');
        expect(byId('erp-nap-pay-document')).toHaveTextContent('VAT return, 03.2026');
        const values: string[] = [];
        for (const line of ['code', 'taxpayer', 'document', 'amount', 'due']) {
            await act(async () => void fireEvent.click(within(byId(`erp-nap-pay-${line}`) as HTMLElement).getByRole('button')));
            values.push((copied.mock.calls.at(-1) as unknown as [string])[0]);
        }
        expect(values.slice(0, 4)).toEqual(['110000', '831641791', 'VAT return, 03.2026', '1050.00']);
        expect(values[4]).toMatch(/14.*2026/);
        expect(byId('erp-nap-pay-waiting')).toBeNull();
    });

    it('holds no account of the agency, says where to copy it from, and that paying shows no filing', () => {
        show(toNap());
        const panel = byId('erp-nap-pay') as HTMLElement;
        // An account or a bank's code would be wrong on the day it changes: none is printed.
        expect(panel.textContent).not.toMatch(/BG\d{2}[A-Z]{4}|[A-Z]{4}BG[A-Z0-9]{2}/);
        expect(panel).toHaveTextContent("Copy the account from the agency's own page");
        expect(panel).toHaveTextContent('by card in the agency\'s portal, at no fee');
        expect(panel).toHaveTextContent('Paying does not show that the return was filed');
        expect(byId('erp-nap-pay-site')).toHaveAttribute('href', 'https://nra.bg');
        expect(byId('erp-nap-pay-portal')).toHaveAttribute('href', 'https://portal.nra.bg');
    });

    it('says an amount is not approved yet, and that an older one has no code', () => {
        show(toNap({ status: 'PROPOSED', napPayment: { code: null, taxpayerId: '831641791', document: null } } as Partial<ObligationWire>));
        expect(byId('erp-nap-pay-waiting')).toHaveTextContent('Pay it only after that.');
        expect(byId('erp-nap-pay-code')).toHaveTextContent('No code recorded.');
        expect(within(byId('erp-nap-pay-code') as HTMLElement).queryByRole('button')).toBeNull();
        expect(byId('erp-nap-pay-document')).toHaveTextContent('VAT March');
    });

    it.each([
        ['paid in full', { remaining: '0.00' }],
        ['withdrawn', { status: 'WITHDRAWN' }],
        ['in another currency', { currency: 'USD' }],
        ['not a tax', { napPayment: null }],
        ['withheld', { redacted: true, remaining: null, dueDay: null }],
    ] as Array<[string, Partial<ObligationWire>]>)('offers nothing to type for an amount %s', (_what, over) => {
        show(toNap(over));
        expect(byId('erp-amount')).toBeInTheDocument();
        expect(byId('erp-nap-pay')).toBeNull();
    });
});

describe('preparing an amount from a return', () => {
    const offer = (over: Record<string, unknown> = {}) => ({
        kind: 'VAT_RETURN', period: '2026-03', outcome: 'TO_PREPARE', napPaymentCode: '110000', currency: 'EUR', whole: '1250.40', carried: '0.00', amount: '1250.40', dueDay: '2026-04-14',
        sourceKey: 'vat:2026-03', sourceRevision: 1, filingId: 'f1', obligationId: null, ...over,
    });
    const show = async (answer: unknown) => {
        mockApiGet.mockImplementation(() => Promise.resolve({ items: [payee({ id: 'p2', payeeKind: 'TAX_AUTHORITY', status: 'VERIFIED', legalName: 'NAP SOFIA' })], nextCursor: null }));
        mockSwrStore.set('/erp/books/b1/accounts?kind=POSTING&controlKind=NONE', {
            items: [{ id: 'a1', code: '453', label: 'VAT payable', currency: null, nature: 'CREDIT', restricted: false, requiredDimensions: [] }],
        });
        mockSwrStore.set('/erp/filings?bookId=b1', { items: [{ id: 'f1', service: 'VAT_RETURN', periodLabel: '2026-03' }] });
        mockSwrStore.set(payableReturnsPath('b1'), answer);
        render(
            <AmountsClient books={[book()]} payroll={false} initialBookId="b1" initial={{ items: [amount({ id: 'o5' })], nextCursor: null } as never} initialPath={obligationsPath('b1')} serverFilters={{}} initialAmountId={null} />,
        );
        await settle();
        await click('erp-payment-amounts-prepare');
    };

    it('fills the form in, and sends nothing until a person adds it', async () => {
        await show({ bookId: 'b1', items: [offer(), offer({ kind: 'CIT_ADVANCE', period: '2026-Q2', sourceKey: 'cit-advance:2026-Q2', whole: '900.00', carried: '300.00', amount: '600.00', filingId: null })], truncated: false });
        expect(byId('erp-amount-prepare')).toHaveTextContent('Nothing here is marked filed or paid.');
        expect(byId('erp-amount-prepare-cit-advance-2026-Q2')).toHaveTextContent('Corporate tax instalment, quarter 2 of 2026');
        expect(byId('erp-amount-prepare-cit-advance-2026-Q2')).toHaveTextContent(/The return says .*900\.00.*300\.00/);
        expect(byId('erp-amount-prepare-vat-2026-03')).not.toHaveTextContent('The return says');
        await click('erp-amount-prepare-pick-vat-2026-03');
        await settle();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(byId('erp-amount-add-from-return')).toHaveTextContent('Check it against the return');
        // The payee and the account are the person's to choose.
        await click('erp-amount-save');
        expect(byId('erp-amount-add-error')).toHaveTextContent('Choose the payee.');
        await pick('erp-amount-payee-pick', 'p2');
        await pick('erp-amount-account', 'a1');
        fetchMock.mockReturnValue(respond(201, { obligation: amount({ id: 'o9' }) }));
        await click('erp-amount-save');
        expect(sentBody()).toMatchObject({
            obligationKind: 'TAX', sourceKey: 'vat:2026-03', sourceRevision: 1, label: 'VAT, 03.2026', payeeId: 'p2', ledgerAccountId: 'a1', amount: '1250.40', currency: 'EUR',
            dueDay: '2026-04-14', filingId: 'f1', napPaymentCode: '110000',
        });
    });

    it('offers no second amount while one for less stands, and opens that one', async () => {
        await show({ bookId: 'b1', items: [offer({ outcome: 'STANDS_LOWER', carried: '1000.00', amount: '250.40', obligationId: 'o5' })], truncated: false });
        expect(byId('erp-amount-prepare-pick-vat-2026-03')).toBeNull();
        expect(byId('erp-amount-prepare-vat-2026-03')).toHaveTextContent('Withdraw it first');
        mockSwrStore.set('/erp/payment-obligations/o5', amount({ id: 'o5' }));
        await click('erp-amount-prepare-open-vat-2026-03');
        expect(byId('erp-amount')).toBeInTheDocument();
    });

    it('says none only of a whole reading', async () => {
        await show({ bookId: 'b1', items: [], truncated: true });
        expect(byId('erp-amount-prepare-truncated')).toBeInTheDocument();
        expect(byId('erp-amount-prepare-none')).toBeNull();
    });

    it('drops the payment code with the euro, and keeps it off a salary', () => {
        const form = { ...EMPTY_AMOUNT_FORM, label: 'x', sourceKey: 'k', payeeId: 'p', ledgerAccountId: 'a', amount: '1.00', dueDay: '2026-04-14', napPaymentCode: '110000' as const };
        expect(amountBody(form).body).toMatchObject({ napPaymentCode: '110000' });
        expect(amountBody({ ...form, currency: 'USD' }).body).not.toHaveProperty('napPaymentCode');
        expect(amountBody({ ...form, obligationKind: 'PAYROLL' }).body).not.toHaveProperty('napPaymentCode');
        expect(amountBody({ ...form, napPaymentCode: '' }).body).not.toHaveProperty('napPaymentCode');
    });
});

describe('the payment limits', () => {
    it('list the one in force and the one proposed', async () => {
        render(
            <LimitsClient books={[book()]} initialBookId="b1" initial={{ items: [limit(), inForce()], nextCursor: null } as never} initialPath={limitsPath('b1')} serverFilters={{}} initialLimitId={null} />,
        );
        await settle();
        const [, proposed, now] = within(byId('erp-payment-limits-table')).getAllByRole('row');
        expect(proposed).toHaveTextContent('Waiting for approval');
        expect(proposed).toHaveTextContent('5,000.00');
        expect(now).toHaveTextContent('In force');
        expect(now).toHaveTextContent('Never');
        expect(byId('erp-payment-limits-add')).toHaveTextContent('Limit');
    });

    const onOpen = jest.fn();
    const show = (l: LimitWire, others: LimitWire[]) => {
        mockSwrStore.set(`/erp/payment-limits/${l.id}`, l);
        mockSwrStore.set(limitsPath('b1', { bankAccountId: 'ba1' }), { items: [l, ...others], nextCursor: null });
        return render(<LimitSheet limitId={l.id} nameOf={nameOf} onClose={jest.fn()} onChanged={jest.fn()} onOpenLimit={onOpen} />);
    };

    it('show a proposed one beside the one in force, with the versions they replaced', async () => {
        show(limit({ proposedByUserId: 'u-ivo' }), [inForce(), limit({ id: 'l0', revision: 0, status: 'SUPERSEDED' })]);
        expect(byId('erp-limit-figures')).toHaveTextContent('2,000.00');
        expect(byId('erp-limit-figures')).toHaveTextContent('5');
        expect(byId('erp-limit-now-figures')).toHaveTextContent('1,000.00');
        expect(byId('erp-limit-waiting')).toHaveTextContent('Somebody else must approve what you prepared.');
        expect(byId('erp-limit-actions')).toBeNull();
        expect(byId('erp-limit-history')).toHaveTextContent('Replaced');
        await click('erp-limit-open-l0');
        expect(onOpen).toHaveBeenCalledWith('l0');
    });

    it('say when nothing is in force', () => {
        show(limit(), []);
        expect(byId('erp-limit-now')).toHaveTextContent('this account cannot pay yet');
    });

    it('are put in force by somebody else, and read again after a stale refusal', async () => {
        show(limit({ can: { decide: true, withdraw: false } }), [inForce()]);
        expect(byId('erp-limit-withdraw')).toBeNull();
        fetchMock.mockReturnValueOnce(refusal('ERP_STALE_VERSION', 'The payment limit changed.'));
        await click('erp-limit-in-force');
        await click('erp-limit-step-confirm');
        expect(sentTo()).toBe('/api/t/acme/erp/payment-limits/l2/decision');
        expect(sentBody()).toEqual({ expectedVersion: 1, decision: 'IN_FORCE' });
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(byId('erp-limit-notice')).toHaveTextContent('decide again');
        fetchMock.mockReturnValueOnce(respond(200, { limit: limit({ status: 'IN_FORCE', version: 2 }) }));
        await click('erp-limit-in-force');
        await click('erp-limit-step-confirm');
        expect(byId('erp-limit-notice')).toHaveTextContent('The limit is in force.');
    });

    it('are taken back by whoever proposed them', async () => {
        show(limit({ proposedByUserId: 'u-ivo', can: { decide: false, withdraw: true } }), [inForce()]);
        await click('erp-limit-withdraw');
        fetchMock.mockReturnValueOnce(respond(200, { limit: limit({ status: 'WITHDRAWN', proposedByUserId: 'u-ivo', withdrawnByUserId: 'u-ivo', withdrawnAt: '2026-03-11T08:00:00.000Z', version: 2 }) }));
        await click('erp-limit-step-confirm');
        expect(sentTo()).toBe('/api/t/acme/erp/payment-limits/l2/withdraw');
        expect(sentBody()).toEqual({ expectedVersion: 1 });
        expect(byId('erp-limit-notice')).toHaveTextContent('You may propose another.');
        expect(byId('erp-limit-withdrawn-by')).toHaveTextContent('Withdrawn by Ivo Dimitrov');
        expect(byId('erp-limit-withdraw')).toBeNull();
    });

    it('are proposed for an account a payment may leave from, in an order the server takes', async () => {
        const onDone = jest.fn();
        mockSwrStore.set('/erp/books/b1/payment-accounts', { bookId: 'b1', items: [{ id: 'ba1', label: 'Main account', currency: 'EUR', identifierTail: '5678' }] });
        render(<ProposeLimitModal bookId="b1" open onClose={jest.fn()} onDone={onDone} />);
        expect(within(screen.getByTestId('erp-limit-account')).getAllByRole('option')).toHaveLength(2);
        expect(screen.getByTestId('erp-limit-account')).toHaveTextContent('5678');
        await pick('erp-limit-account', 'ba1');
        type('erp-limit-bic', 'BNBGBGSF');
        type('erp-limit-payment', '2000');
        type('erp-limit-batch', '1000');
        type('erp-limit-day', '9000');
        await click('erp-limit-save');
        expect(byId('erp-limit-add-error')).toHaveTextContent('One batch may carry at least one payment');
        type('erp-limit-batch', '6000');
        fetchMock.mockReturnValue(respond(201, { limit: limit({ id: 'l5' }) }));
        await click('erp-limit-save');
        expect(sentTo()).toBe('/api/t/acme/erp/books/b1/payment-limits');
        expect(sentBody()).toMatchObject({ bankAccountId: 'ba1', instructionMax: '2000', batchMax: '6000', dayMax: '9000', secondApproverFrom: null, approvalDays: 5 });
        expect(onDone).toHaveBeenCalledWith('l5');
    });
});

describe('the copy', () => {
    type Tree = { [key: string]: string | Tree };
    const leaves = (tree: Tree, at = ''): string[] => Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [`${at}${k}`] : leaves(v, `${at}${k}.`)));
    const master = (m: unknown) => (m as { modules: { erp: { paymentMaster: Tree } } }).modules.erp.paymentMaster;

    it('is the same set of sentences in both languages', () => {
        expect(leaves(master(bg)).sort()).toEqual(leaves(master(en)).sort());
    });

    it('holds every sentence the screens name', () => {
        const dir = path.resolve(__dirname, '../../src/app/t/[tenantSlug]/(app)/erp/payments');
        const sources = ['payees', 'amounts', 'limits'].flatMap((d) => fs.readdirSync(path.join(dir, d)).map((f) => fs.readFileSync(path.join(dir, d, f), 'utf8')));
        const known = new Set(leaves(master(en)));
        const named = sources.flatMap((s) => [...s.matchAll(/'erp\.paymentMaster\.([\w.]+)'/g)].map((m) => m[1]));
        expect(named.length).toBeGreaterThan(100);
        expect([...new Set(named)].filter((key) => !known.has(key))).toEqual([]);
        // Sentences chosen by a value the server returns, or by the form.
        const byValue = [
            ...ERP_PAYEE_STATUSES.map((v) => `payees.status.${v}`),
            ...ERP_PAYEE_KINDS.map((v) => `payees.kind.${v}`),
            ...ERP_PAYEE_VERIFY_METHODS.map((v) => `payees.method.${v}`),
            ...ERP_PAYEE_REJECT_CODES.map((v) => `payees.rejectCode.${v}`),
            ...ERP_PAYEE_RETIRE_CODES.map((v) => `payees.retireCode.${v}`),
            ...['SAME', 'DIFFERENT', 'NOT_STATED'].map((v) => `payees.bill.${v}`),
            ...['verify', 'reject', 'retire'].flatMap((v) => [`payees.step.${v}`, `payees.stepDesc.${v}`, `payees.done.${v}`]),
            ...['supplier', 'legalName', 'legalNameLong', 'iban', 'bic'].map((v) => `payees.need.${v}`),
            ...ERP_OBLIGATION_STATUSES.flatMap((v) => [`amounts.status.${v}`, `amounts.decided.${v}`]),
            ...ERP_OBLIGATION_KINDS.map((v) => `amounts.kind.${v}`),
            ...ERP_FILING_SERVICES.map((v) => `amounts.service.${v}`),
            ...['approve', 'reject', 'withdraw'].flatMap((v) => [`amounts.step.${v}`, `amounts.stepDesc.${v}`, `amounts.done.${v}`]),
            'amounts.stepDesc.withdrawRest',
            ...['month', 'quarter', 'year'].map((v) => `amounts.period.${v}`),
            ...PAYABLE_RETURN_KINDS.map((v) => `amounts.prepare.name.${v}`),
            ...['code', 'taxpayer', 'document', 'amount', 'due'].flatMap((v) => [`amounts.nap.${v}`, `amounts.nap.copy.${v}`]),
            ...['label', 'payee', 'amount', 'currency', 'ledgerAccount', 'dueDay', 'sourceKey', 'sourceRevision'].map((v) => `amounts.need.${v}`),
            ...PAYMENT_LIMIT_STATUSES.flatMap((v) => [`limits.status.${v}`, `limits.heading.${v}`]),
            ...['inForce', 'reject', 'withdraw'].flatMap((v) => [`limits.step.${v}`, `limits.stepDesc.${v}`, `limits.done.${v}`]),
            ...['bankAccount', 'debtorBic', 'instructionMax', 'batchMax', 'dayMax', 'order', 'secondApproverFrom', 'approvalDays'].map((v) => `limits.need.${v}`),
        ];
        expect(byValue.filter((key) => !known.has(key))).toEqual([]);
    });
});
