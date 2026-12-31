/**
 * The pure rules of the declaration screens (Inflect Business P24): paths,
 * how near a due day is, what mends a finding, which step a filing takes, and
 * that every code the server can answer with has words in both languages.
 */
import en from '../../../../messages/en.json';
import bg from '../../../../messages/bg.json';
import {
    ATTEMPT_ACTS, actsOf, askedFor, attemptsByForm, codesIn, DECLARATION_ANSWER_SOURCES, declarationListPath, declaredAmountText, DISCARD_CODES_AT, dueStateOf, FINDING_FIX, groupFindings,
    idIn, idsIn, monthApiPath, monthPagePath, outcomesOf, PAYMENT_OUTCOME_VARIANT, peopleInOrder, PERSON_STATE_VARIANT, protocolTypeOf, PROTOCOL_MAX_BYTES, PROTOCOL_TYPES, readyToHandOff,
    recordAnswersProblem,
} from '@/lib/erp/declarations/declarations-ui';
import {
    ATTEMPT_STATUSES, COLUMN_CODES, DECLARATION_BLOCKERS, DECLARATION_DISCARD_CODES, DECLARATION_KINDS, DECLARATION_OUTCOMES, DECLARATION_STATUSES, DECLARATION_WARNINGS, DISPUTE_CLOSE_CODES,
    DISPUTE_OPEN_CODES, FILED_RESULTS, INCREASE_BASES, PAYMENT_CODES, RECORD_CODES,
} from '@/lib/erp/declarations/contract';
import { ERP_OBLIGATION_STATUSES } from '@/lib/erp/payments';
import { DECLARATION_ACQUISITIONS, PROTOCOL_MEDIA_TYPES } from '@/app-layer/usecases/erp/hr/declarations/outcomes';
import { ProtocolBody } from '@/app-layer/schemas/erp/declarations.schemas';
import type { AttemptView } from '@/app-layer/usecases/erp/hr/declarations/attempt-support';
import type { DeclarationDetail, MonthReconciliation } from '@/app-layer/usecases/erp/hr/declarations/views';

const attempt = (over: Partial<AttemptView>) => ({ id: 'a', service: 'NAP_D1', attemptNo: 1, status: 'READY', ...over }) as AttemptView;
const person = (id: string) => ({ employmentId: id, employmentNumber: `HR-${id}`, name: null });

describe('paths', () => {
    it('asks the list only for filters the server takes', () => {
        expect(declarationListPath('b', { kind: 'TAX', month: '2026-07' })).toBe('/erp/hr/declarations?bookId=b&declarationKind=TAX&periodLabel=2026-07');
        expect(declarationListPath('b', { kind: 'NONSENSE', month: '2026-13' })).toBe('/erp/hr/declarations?bookId=b');
    });
    it('names a month to the page and to the API in their own words', () => {
        const of = { bookId: 'b', kind: 'CONTRIBUTIONS', month: '2026-07' } as const;
        expect(monthPagePath(of)).toBe('/erp/hr/declarations/month?book=b&kind=CONTRIBUTIONS&month=2026-07');
        expect(monthApiPath(of)).toBe('/erp/hr/declarations/month?bookId=b&declarationKind=CONTRIBUTIONS&periodLabel=2026-07');
    });
});

describe('a due day', () => {
    const d = { status: 'APPROVED', outcome: null, numbered: false, dueOn: '2026-08-25' } as const;
    it.each([
        ['2026-08-19', 'ON_TIME'],
        ['2026-08-20', 'DUE_SOON'],
        ['2026-08-25', 'DUE_SOON'],
        ['2026-08-26', 'LATE'],
    ])('on %s reads %s', (today, state) => expect(dueStateOf(d, today)).toBe(state));
    it.each([{ numbered: true }, { outcome: 'REJECTED' as const }, { status: 'DISCARDED' as const }])('is over once %o', (over) => expect(dueStateOf({ ...d, ...over }, '2026-09-30')).toBeNull());
});

it('shows the server amount unchanged, a zero included', () => {
    expect(declaredAmountText('1234.50', 'en')).toBe('€1,234.50');
    expect(declaredAmountText('0.00', 'en')).toBe('€0.00');
    expect(declaredAmountText('-3.10', 'en').replace('\u2060', '')).toBe('-€3.10');
});

describe('findings', () => {
    const findings: DeclarationDetail['findings'] = [
        { code: 'IDENTITY_MISSING', severity: 'BLOCKER', liability: null, person: person('1') },
        { code: 'IDENTITY_MISSING', severity: 'BLOCKER', liability: null, person: person('2') },
        { code: 'IDENTITY_MISSING', severity: 'BLOCKER', liability: null, person: person('1') },
        { code: 'PAYROLL_DIFFERS', severity: 'BLOCKER', liability: 'HEALTH_INSURANCE', person: null },
        { code: 'OVERDUE', severity: 'WARNING', liability: null, person: null },
    ];
    it('says each once with everybody it names', () => {
        expect(groupFindings(findings, 'BLOCKER').map((g) => [g.code, g.people.map((p) => p.employmentId), g.liabilities])).toEqual([
            ['IDENTITY_MISSING', ['1', '2'], []],
            ['PAYROLL_DIFFERS', [], ['HEALTH_INSURANCE']],
        ]);
        expect(groupFindings(findings, 'WARNING').map((g) => g.code)).toEqual(['OVERDUE']);
    });
    it('asks the next preparation only for what stopped this one', () => {
        expect(askedFor(findings)).toEqual({ basis: false, permission: false });
        expect(askedFor([{ code: 'PERMISSION_NEEDED', severity: 'BLOCKER', liability: null, person: null }])).toEqual({ basis: false, permission: true });
    });
});

describe('a filing', () => {
    it.each([
        ['READY', ['signingRefused', 'notSent', 'owner']],
        ['DISPATCHING', ['receipt', 'decision', 'uncertain', 'signingRefused', 'notSent', 'owner']],
        ['UNKNOWN', ['receipt', 'decision', 'notSent', 'owner']],
        ['RECEIVED', ['decision', 'receiptWithdrawn', 'owner']],
        ['ACCEPTED', []],
        ['PARTLY_ACCEPTED', []],
        ['REJECTED', []],
        ['NOT_SENT', []],
    ] as const)('takes from %s the steps %j', (status, acts) => expect(actsOf(status)).toEqual(acts));

    it('is accepted in part only record by record, and only after its number', () => {
        expect(outcomesOf(attempt({ status: 'UNKNOWN' }), 5)).toEqual(['REJECTED']);
        expect(outcomesOf(attempt({ status: 'RECEIVED' }), 5)).toContain('PARTLY_ACCEPTED');
        expect(outcomesOf(attempt({ status: 'RECEIVED' }), 1)).not.toContain('PARTLY_ACCEPTED');
        expect(outcomesOf(attempt({ status: 'RECEIVED', service: 'NAP_D6' }), 5)).not.toContain('PARTLY_ACCEPTED');
    });

    it('hands off the newest of each form that waits', () => {
        const all = [
            attempt({ id: 'd1-1', attemptNo: 1, status: 'NOT_SENT' }), attempt({ id: 'd1-2', attemptNo: 2 }),
            attempt({ id: 'd6-1', service: 'NAP_D6' }), attempt({ id: 'd6-2', service: 'NAP_D6', attemptNo: 2, status: 'RECEIVED' }),
        ];
        expect(attemptsByForm(all).map((g) => g.attempts.map((a) => a.id))).toEqual([['d1-2', 'd1-1'], ['d6-2', 'd6-1']]);
        expect(readyToHandOff(all).map((a) => a.id)).toEqual(['d1-2']);
    });

    it('wants one record each way and codes on every refused one', () => {
        expect(recordAnswersProblem(['1', '2'], {})).toBe('oneEachWay');
        expect(recordAnswersProblem(['1', '2'], { 1: { outcome: 'REJECTED', codes: '' } })).toBe('recordCodes');
        expect(recordAnswersProblem(['1', '2'], { 1: { outcome: 'REJECTED', codes: '1207' } })).toBeNull();
        expect(recordAnswersProblem(['1', '2'], { 1: { outcome: 'REJECTED', codes: '1' }, 2: { outcome: 'REJECTED', codes: '2' } })).toBe('oneEachWay');
    });

    it('reads codes and file names as typed', () => {
        expect(codesIn(' 1207, 1311\n1207 ;')).toEqual(['1207', '1311']);
        expect(protocolTypeOf('Protocol.XML')).toBe('application/xml');
        expect(protocolTypeOf('protocol.docx')).toBeNull();
    });
});

it('puts whoever still needs something first', () => {
    const people = (['ACCEPTED', 'NOT_ACCEPTED', 'REFUSED', 'CHANGED_SINCE'] as const).map((state) => ({ ...person(state), state, acceptedReference: null, resultCodes: [] })) satisfies MonthReconciliation['people'];
    expect(peopleInOrder(people).map((p) => p.state)).toEqual(['REFUSED', 'CHANGED_SINCE', 'NOT_ACCEPTED', 'ACCEPTED']);
});

it('reads the ids a refusal names and nothing else', () => {
    expect(idsIn({ obligationIds: ['a', 3, 'b'] }, 'obligationIds')).toEqual(['a', 'b']);
    expect(idsIn(null, 'obligationIds')).toEqual([]);
    expect(idIn({ declarationId: 'd' }, 'declarationId')).toBe('d');
    expect(idIn({ declarationId: 4 }, 'declarationId')).toBeNull();
});

describe('the lists the server holds too', () => {
    it('are the same', () => {
        expect(DECLARATION_ANSWER_SOURCES).toEqual(DECLARATION_ACQUISITIONS);
        expect(PROTOCOL_TYPES).toEqual(PROTOCOL_MEDIA_TYPES);
        // The largest protocol offered still fits the body the route takes.
        expect(ProtocolBody.shape.contentBase64.safeParse('A'.repeat(Math.ceil(PROTOCOL_MAX_BYTES / 3) * 4)).success).toBe(true);
    });
    it('offers every reason for putting one aside at some point of its life', () => {
        expect(new Set(Object.values(DISCARD_CODES_AT).flat())).toEqual(new Set(DECLARATION_DISCARD_CODES));
    });
});

describe.each([['en', en], ['bg', bg]])('every code has words in %s', (_, catalogue) => {
    const root: unknown = catalogue.modules.erp;
    const text = (key: string) => key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], root);
    const cases: Array<[string, readonly string[]]> = [
        ['declarations.finding', [...DECLARATION_BLOCKERS, ...DECLARATION_WARNINGS]],
        ['declarations.status', DECLARATION_STATUSES], ['declarations.outcome', DECLARATION_OUTCOMES], ['declarations.result', FILED_RESULTS],
        ['declarations.discard.code', DECLARATION_DISCARD_CODES], ['declarations.kind', DECLARATION_KINDS], ['declarations.kindLong', DECLARATION_KINDS],
        ['declarations.monthView.how', DECLARATION_KINDS], ['declarations.monthView.noneDesc', DECLARATION_KINDS], ['declarations.prepare.monthHint', DECLARATION_KINDS],
        ['declarations.prepare.basisOption', INCREASE_BASES], ['declarations.records.codeOf', RECORD_CODES], ['declarations.columns.code', COLUMN_CODES], ['declarations.columns.what', COLUMN_CODES],
        ['declarations.columns.payment', PAYMENT_CODES], ['declarations.filing.status', ATTEMPT_STATUSES], ['declarations.filing.means', ATTEMPT_STATUSES],
        ['declarations.dispute.openCode', DISPUTE_OPEN_CODES], ['declarations.dispute.closeCode', DISPUTE_CLOSE_CODES],
        ['declarations.monthView.state', Object.keys(PERSON_STATE_VARIANT)], ['declarations.payments.outcome', Object.keys(PAYMENT_OUTCOME_VARIANT)],
        ['declarations.payments.result', ['PROPOSED', 'EXISTING', 'ACCOUNT_NOT_PAYABLE', 'COVERED', 'NOTHING_DUE', 'OVERPAID']],
        ['filings.attempt.step', ATTEMPT_ACTS], ['filings.attempt.done', ATTEMPT_ACTS], ['taxPackage.acquisition', DECLARATION_ANSWER_SOURCES],
        ['paymentMaster.amounts.status', ERP_OBLIGATION_STATUSES],
    ];
    it.each(cases)('%s', (key, codes) => expect(codes.filter((c) => typeof text(`${key}.${c}`) !== 'string')).toEqual([]));
});

it('sends the reader somewhere for every finding, or says it all in its sentence', () => {
    expect(Object.keys(FINDING_FIX).sort()).toEqual([...DECLARATION_BLOCKERS, ...DECLARATION_WARNINGS].sort());
});
