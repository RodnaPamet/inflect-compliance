/**
 * What the pages of the move to ERP work out in the browser (Inflect Business
 * P27): the server's closed lists written out for a bundle that may not load
 * them, the one next step, what a person may answer, the frozen figures read
 * back without trusting their shape, and readiness that never calls a thing
 * nobody looked at met. Every code has its words in English and Bulgarian.
 */
import { readFileSync } from 'node:fs';
import {
    AREA_RETURN_CODES, AREA_VARIANT, CUTOVER_ABANDON_CODES, CUTOVER_CAPACITIES, CUTOVER_DRILL_CODES, CUTOVER_ENDED_CODES, CUTOVER_ITEM_CODES, CUTOVER_REFUSALS,
    CUTOVER_SERVICES, CUTOVER_STATUSES, CUTOVER_VARIANT, CUTOVER_VIEWS, cutoverNextStep, cutoverRefusalKey, cutoverRefusalNames, cutoverViewOf, cutoverViewsFor,
    FIGURE_LABELS, FIGURE_SECTIONS, figureFacts, isCutoverRef, isEffectRef, isLastNumberText, ITEM_VARIANT, itemAnswersFor, knownOr, LAST_NUMBER_MAX, LIVE_EFFECTS,
    MONTH_START_AREAS, needsMonthStart, openLine, READINESS_VARIANT, readinessRows, SALE_CHANNELS, SALE_NOTE_REASONS, SALE_VAT_RATES, saleLinesOf, settlementsFor,
    UNSETTLED_STATES, unsettledHref, variantIn, type CutoverItem, type CutoverWire, type ReleaseGateWire,
} from '@/lib/erp/cutover/cutover-ui';
import { ERP_AREAS, ERP_AREA_STATES } from '@/lib/erp/cutover/areas';
import {
    ERP_AREA_RETURN_CODES, ERP_CUTOVER_ABANDON_CODES, ERP_CUTOVER_ALL_RETURNED_CODE, ERP_CUTOVER_CAPACITIES, ERP_CUTOVER_CLOSED_CODE, ERP_CUTOVER_DRILLS,
    ERP_CUTOVER_FILING_DRILLS, ERP_CUTOVER_ITEM_CODES, ERP_FIGURE_SECTIONS, ERP_LAST_NUMBER_MAX, ERP_MONTH_START_AREAS, ERP_SERVICE_AREA,
} from '@/lib/erp/cutover/plan';
import { UNSETTLED_EFFECT_KINDS } from '@/lib/erp/cutover/unsettled';
import { ERP_VAT_RATES_BP } from '@/lib/erp/routing';
import { ERP_NOTE_REASONS, ERP_PAYMENT_CHANNELS } from '@/lib/erp/sales';
import { ERP_RELEASE_GATE_CODES, ERP_RELEASE_STILL_OPEN, ERP_RELEASE_STILL_OPEN_WITH_CRM } from '@/lib/erp/release-gate';
import {
    ERP_EFFECT_REFERENCE, ERP_LOST_DOCUMENT_KINDS, ERP_LOST_DOCUMENT_VOIDS, ERP_LOST_EFFECT_KINDS, ERP_LOST_EFFECT_SETTLEMENTS, ERP_RESTORE_CHECK_CODES, ERP_RESTORE_CHECK_KINDS,
} from '@/lib/erp/restore-hold';
import { repoRelativeFiles } from '../../helpers/repo-files';

const sorted = (list: readonly string[]) => [...list].sort();

describe('the lists the browser holds are the server\'s', () => {
    it.each([
        ['checklist lines', CUTOVER_ITEM_CODES, ERP_CUTOVER_ITEM_CODES],
        ['services', CUTOVER_SERVICES, Object.keys(ERP_SERVICE_AREA)],
        ['drills', CUTOVER_DRILL_CODES, [...ERP_CUTOVER_DRILLS, ...ERP_CUTOVER_FILING_DRILLS]],
        ['capacities', CUTOVER_CAPACITIES, ERP_CUTOVER_CAPACITIES],
        ['frozen sections', FIGURE_SECTIONS, ERP_FIGURE_SECTIONS],
        ['reasons to give a move up', CUTOVER_ABANDON_CODES, ERP_CUTOVER_ABANDON_CODES],
        ['reasons to give an area back', AREA_RETURN_CODES, ERP_AREA_RETURN_CODES],
        ['ways a move ends', CUTOVER_ENDED_CODES, [...ERP_CUTOVER_ABANDON_CODES, ERP_CUTOVER_CLOSED_CODE, ERP_CUTOVER_ALL_RETURNED_CODE]],
        ['areas that start with a month', MONTH_START_AREAS, ERP_MONTH_START_AREAS],
    ] as const)('%s', (_name, mine, theirs) => {
        expect(sorted(mine)).toEqual(sorted(theirs));
    });

    it('takes the same sales values and the same highest number', () => {
        expect(SALE_VAT_RATES).toEqual(ERP_VAT_RATES_BP);
        expect(SALE_CHANNELS).toEqual(ERP_PAYMENT_CHANNELS);
        expect(SALE_NOTE_REASONS).toEqual(ERP_NOTE_REASONS);
        expect(LAST_NUMBER_MAX).toBe(ERP_LAST_NUMBER_MAX);
    });
});

describe('views and steps', () => {
    it('shows the restore view only while ERP is on hold, and then first', () => {
        expect(cutoverViewsFor(true)[0]).toBe('restore');
        expect(cutoverViewsFor(false)).not.toContain('restore');
        expect(cutoverViewOf('restore', false)).toBe('move');
        expect(cutoverViewOf(null, true)).toBe('restore');
        expect(cutoverViewOf('readiness', true)).toBe('readiness');
        expect(cutoverViewOf('nonsense', false)).toBe('move');
    });

    it('asks for the first of a month only where sales or payroll move', () => {
        expect(needsMonthStart('2026-06-15', ['SALES'])).toBe(true);
        expect(needsMonthStart('2026-06-15', ['STOCK', 'PAYMENTS'])).toBe(false);
        expect(needsMonthStart('2026-06-01', ['PAYROLL'])).toBe(false);
        expect(needsMonthStart('', ['SALES'])).toBe(false);
    });

    const line = (over: Partial<CutoverItem>) => ({ itemStatus: 'OPEN', system: false, mayBeNotNeeded: false, ...over }) as CutoverItem;
    it.each([
        [{}, ['DONE']],
        [{ mayBeNotNeeded: true }, ['DONE', 'NOT_NEEDED']],
        [{ itemStatus: 'DONE' }, ['DONE', 'OPEN']],
        [{ itemStatus: 'NOT_NEEDED', mayBeNotNeeded: true }, ['DONE', 'OPEN']],
        // ERP reads these itself: nobody calls one done, or takes back what ERP found.
        [{ system: true }, []],
        [{ system: true, itemStatus: 'DONE' }, []],
        [{ system: true, mayBeNotNeeded: true }, ['NOT_NEEDED']],
        [{ system: true, itemStatus: 'NOT_NEEDED', mayBeNotNeeded: true }, ['OPEN']],
    ])('offers what the server takes for a line %j', (over, answers) => {
        expect(itemAnswersFor(line(over as Partial<CutoverItem>))).toEqual(answers);
    });

    const move = (cutoverStatus: string, over: Record<string, unknown> = {}, can: Record<string, unknown> = {}) =>
        ({ cutoverStatus, freezeHash: null, open: [], missing: [], areas: [], ...over, can: { freeze: false, sign: [], activate: [], close: false, ...can } }) as unknown as CutoverWire;
    it.each([
        [move('PLANNED', { open: ['DRILL:RESTORE'] }, { freeze: false }), 'checklist'],
        [move('PLANNED', {}, { freeze: true }), 'freeze'],
        [move('PLANNED'), 'freezeWaits'],
        [move('FROZEN'), 'finishFreeze'],
        [move('FROZEN', { freezeHash: 'h', missing: ['OWNER'] }, { sign: ['OWNER'] }), 'sign'],
        [move('FROZEN', { freezeHash: 'h', missing: ['OWNER'] }), 'signWaits'],
        [move('FROZEN', { freezeHash: 'h' }, { activate: ['SALES'] }), 'start'],
        [move('FROZEN', { freezeHash: 'h' }), 'startWaits'],
        [move('ACTIVE', {}, { activate: ['STOCK'], close: true }), 'start'],
        [move('ACTIVE', {}, { close: true }), 'close'],
        [move('ACTIVE', { areas: [{ domainState: 'FROZEN' }] }), 'startWaits'],
        [move('ACTIVE', { areas: [{ domainState: 'NATIVE' }] }), 'closeWaits'],
        [move('CLOSED'), null],
        [move('ABANDONED'), null],
        [move('RETURNED'), null],
    ])('names one next step', (cutover, step) => {
        expect(cutoverNextStep(cutover)).toBe(step);
    });
});

describe('frozen figures', () => {
    it('reads every section it knows', () => {
        expect(figureFacts('numbering', { series: [{ prefix: '', last: 41, count: 40, voided: 1 }], floors: [{ floorNumber: 5000 }] })).toEqual([
            { label: 'series', value: '41' }, { label: 'numbersGiven', value: '40' }, { label: 'numbersVoided', value: '1' }, { label: 'numberFloor', value: '5000' },
        ]);
        expect(figureFacts('sources', { posted: [{ count: 2 }, { count: 3 }], routed: [] })).toEqual([{ label: 'postedSources', value: '5' }, { label: 'routedSources', value: '0' }]);
        expect(figureFacts('openItems', [{ kind: 'RECEIVABLE', currency: 'EUR', openMinor: '12000', unallocatedMinor: '-5' }])).toEqual([
            { label: 'receivable', value: '12000', currency: 'EUR' }, { label: 'receivableUnallocated', value: '-5', currency: 'EUR' },
        ]);
        expect(figureFacts('tax', [{ code: '4532', balanceMinor: '700' }])).toEqual([{ label: 'taxBalance', value: '700', currency: 'EUR', name: '4532' }]);
        expect(figureFacts('ledger', { posted: 9, last: 'J-9' })).toHaveLength(2);
    });

    it('shows nothing for a value it cannot read, and never a money amount that is not one', () => {
        for (const section of FIGURE_SECTIONS) for (const bad of [null, undefined, 'x', 7, [], {}, [null], { series: 'x' }]) expect(figureFacts(section, bad)).toEqual([]);
        expect(figureFacts('tax', [{ code: '4532', balanceMinor: '7.5' }, { code: '4531', balanceMinor: { a: 1 } }])).toEqual([]);
    });
});

describe('unconfirmed effects', () => {
    const at = (kind: (typeof UNSETTLED_EFFECT_KINDS)[number]) => unsettledHref('acme', { kind, subjectId: 's/1', bookId: 'b 1' });
    it('links each kind to the page that settles it, and none where ERP has none', () => {
        expect(at('PAYMENT_LINE')).toBe('/t/acme/erp/payments/s%2F1');
        expect(at('FILING_HANDOFF')).toBe('/t/acme/erp/filings?book=b%201');
        expect(at('LOST_EFFECT')).toBe('/t/acme/erp/cutover?view=restore');
        expect(at('EXTERNAL_INVOICE')).toBeNull();
        for (const kind of UNSETTLED_EFFECT_KINDS) if (kind !== 'EXTERNAL_INVOICE') expect(at(kind)).toMatch(/^\/t\/acme\/erp\//);
    });

    it('settles a sales document only by recording it again on its own form', () => {
        expect(settlementsFor('SALES_DOCUMENT')).not.toContain('RECORDED_AGAIN');
        // A payment made again is a second payment.
        expect(settlementsFor('PAYMENT_BATCH')).toEqual(['CONFIRMED_ABSENT', 'SETTLED_OUTSIDE']);
        expect(settlementsFor('FILING')).toContain('RECORDED_AGAIN');
        for (const kind of ERP_LOST_EFFECT_KINDS) for (const s of settlementsFor(kind)) expect(ERP_LOST_EFFECT_SETTLEMENTS).toContain(s);
    });
});

describe('readiness', () => {
    const gate = (codes: string[], facts: Record<string, unknown> = {}, stillOpen: readonly string[] = ERP_RELEASE_STILL_OPEN) =>
        ({ codes, stillOpen, facts: { withCrm: false, payrollMoved: false, lockedCloses: 0, reopenedCloses: 0, parallelMonths: 0, nativeAreas: 0, ...facts } }) as unknown as ReleaseGateWire;
    const stateOf = (g: ReleaseGateWire) => new Map(readinessRows(g).map((r) => [r.code as string, r.state]));

    it('never calls a fault count met before ERP has done anything', () => {
        const states = stateOf(gate(['CUTOVER_NOT_ACTIVE']));
        expect(states.get('CUTOVER_NOT_ACTIVE')).toBe('MISSING');
        for (const code of ['CLOSE_REOPENED', 'VARIANCE_UNEXPLAINED', 'DUPLICATE_DOCUMENT', 'DUPLICATE_SETTLEMENT', 'DUPLICATE_FILING', 'EFFECT_UNSETTLED']) expect(states.get(code)).toBe('NONE_YET');
        for (const code of ['CRM_HANDOFF_MISSING', 'ROLLBACK_DRILL_MISSING', 'PAYROLL_COMPARISON_MISSING']) expect(states.get(code)).toBe('NOT_ASKED');
    });

    it('keeps what people outside ERP decide open, even with every fact met', () => {
        const all = gate([], { withCrm: true, payrollMoved: true, lockedCloses: 1, parallelMonths: 1, nativeAreas: 5 }, [...ERP_RELEASE_STILL_OPEN, ...ERP_RELEASE_STILL_OPEN_WITH_CRM]);
        const states = stateOf(all);
        for (const code of ERP_RELEASE_GATE_CODES) expect(states.get(code)).toBe('MET');
        for (const code of all.stillOpen) expect(states.get(code)).toBe('OUTSIDE');
        expect(readinessRows(gate(['AREA_NOT_MOVED']))[0]).toEqual({ code: 'AREA_NOT_MOVED', state: 'MISSING', outside: false });
    });
});

describe('what a person types', () => {
    it('takes a reference, never a sentence', () => {
        expect(isCutoverRef(' Протокол-7/2026 ')).toBe(true);
        expect(isCutoverRef('signed by Ana')).toBe(false);
        expect(isCutoverRef('')).toBe(false);
        for (const value of ['INV-1', 'a b', '', 'Ф-1', 'x'.repeat(81)]) expect(isEffectRef(value)).toBe(ERP_EFFECT_REFERENCE.test(value));
        expect(isLastNumberText('0')).toBe(true);
        expect(isLastNumberText('12345678901')).toBe(false);
        expect(isLastNumberText('-1')).toBe(false);
    });

    it('sends sales lines in cents, a discount as a minus, and nothing while one is unfinished', () => {
        const typed = (amount: string, label = 'Bolts') => ({ key: 'k', label, amount, vatRateBp: 2000 });
        expect(saleLinesOf([typed('100,10'), typed('-20')])).toEqual([{ label: 'Bolts', netMinor: 10010, vatRateBp: 2000 }, { label: 'Bolts', netMinor: -2000, vatRateBp: 2000 }]);
        for (const bad of [[typed('')], [typed('1.234')], [typed('5', ' ')], [typed('5'), typed('x')], []]) expect(saleLinesOf(bad)).toBeNull();
    });
});

describe('refusals', () => {
    /** Said only to the operator's script, the nightly job or the page that files something, or a fallback no page meets. */
    const NOT_SAID = new Set([
        'ERP_REFUSED', 'ERP_RESTORE_BOOK_UNLISTED', 'ERP_RESTORE_WORKSPACE_NOT_FOUND', 'ERP_AUTHORITY_TASK_KEY_REUSED', 'ERP_HAND_OFF_SETTLED_OUTSIDE', 'ERP_HAND_OFF_LOST_EFFECT',
    ]);
    it('has a sentence for every reason the usecases of these pages give', () => {
        const files = repoRelativeFiles().filter((f) =>
            /^src\/app-layer\/usecases\/erp\/(cutover\/(cutovers|checklist|freeze|signatures|activation|views|support|lost-effects|lost-document|recover-document|unsettled-effects|authority-check)|restore-hold|restore-checks|release-gate)\.ts$/.test(f));
        expect(files.length).toBeGreaterThanOrEqual(14);
        const text = files.map((f) => readFileSync(f, 'utf8')).join('\n');
        const reasons = [...new Set([...text.matchAll(/(action: )?'(ERP_[A-Z_]+)'/g)].filter((m) => !m[1]).map((m) => m[2]))].filter((r) => !NOT_SAID.has(r));
        expect(reasons.length).toBeGreaterThan(25);
        expect(reasons.filter((r) => !(CUTOVER_REFUSALS as readonly string[]).includes(r))).toEqual([]);
    });

    it('names what is in the way, and falls back to one plain sentence', () => {
        expect(cutoverRefusalKey('SOMETHING_NEW')).toBe('generic');
        expect(cutoverRefusalKey(null)).toBe('generic');
        expect(cutoverRefusalNames({ items: ['DRILL:RESTORE', 4] })).toEqual({ of: 'items', codes: ['DRILL:RESTORE'] });
        expect(cutoverRefusalNames({ sections: [], periodCode: '2026-06' })).toEqual({ of: 'month', codes: ['2026-06'] });
        expect(cutoverRefusalNames({ effect: 'FILING' })).toEqual({ of: 'effect', codes: ['FILING'] });
        expect(cutoverRefusalNames({ latest: {} })).toBeNull();
        expect(cutoverRefusalNames(null)).toBeNull();
        expect(openLine('SERVICE_SIGN_OFF:SAF_T')).toEqual({ code: 'SERVICE_SIGN_OFF', subject: 'SAF_T' });
        expect(openLine('BACKUP_RUNNING')).toEqual({ code: 'BACKUP_RUNNING', subject: '' });
        expect(knownOr(CUTOVER_CAPACITIES, 'JANITOR')).toBe('generic');
        expect(variantIn(CUTOVER_VARIANT, 'NEW')).toBe('neutral');
    });
});

describe('the words', () => {
    type Node = { [key: string]: Node | string };
    const erpOf = (locale: string) => (JSON.parse(readFileSync(`messages/${locale}.json`, 'utf8')) as { modules: { erp: Node } }).modules.erp;
    const flat = (node: Node | string, path = ''): Array<[string, string]> => (typeof node === 'string' ? [[path, node]] : Object.entries(node).flatMap(([k, v]) => flat(v, path ? `${path}.${k}` : k)));
    const LISTS: Record<string, readonly string[]> = {
        view: CUTOVER_VIEWS,
        area: ERP_AREAS, areaHint: ERP_AREAS,
        areaState: ERP_AREA_STATES,
        status: [...CUTOVER_STATUSES, 'generic'],
        itemStatus: Object.keys(ITEM_VARIANT),
        endedCode: [...CUTOVER_ENDED_CODES, 'generic'],
        returnCode: [...AREA_RETURN_CODES, 'generic'],
        mismatch: ['ROUTE_STILL_EXTERNAL', 'ROUTE_ALREADY_NATIVE', 'OPEN_EFFECTS_OUTSIDE_ERP'],
        unsettled: UNSETTLED_EFFECT_KINDS,
        unsettledState: [...UNSETTLED_STATES, 'generic'],
        readinessState: Object.keys(READINESS_VARIANT),
        gate: ERP_RELEASE_GATE_CODES, gateHint: ERP_RELEASE_GATE_CODES,
        outside: [...ERP_RELEASE_STILL_OPEN, ...ERP_RELEASE_STILL_OPEN_WITH_CRM], outsideHint: [...ERP_RELEASE_STILL_OPEN, ...ERP_RELEASE_STILL_OPEN_WITH_CRM],
        check: ERP_RESTORE_CHECK_KINDS,
        checkCode: ERP_RESTORE_CHECK_CODES,
        lostKind: ERP_LOST_EFFECT_KINDS, lostNext: ERP_LOST_EFFECT_KINDS, referenceHint: ERP_LOST_EFFECT_KINDS, sourceHint: ERP_LOST_EFFECT_KINDS,
        documentKind: ERP_LOST_DOCUMENT_KINDS,
        voidCode: ERP_LOST_DOCUMENT_VOIDS,
        settlement: ERP_LOST_EFFECT_SETTLEMENTS, settleRule: ERP_LOST_EFFECT_SETTLEMENTS,
        noteWhy: SALE_NOTE_REASONS,
        channel: SALE_CHANNELS,
        item: [...CUTOVER_ITEM_CODES, 'generic'], itemHint: [...CUTOVER_ITEM_CODES, 'generic'],
        drill: [...CUTOVER_DRILL_CODES, 'generic'],
        service: [...CUTOVER_SERVICES, 'generic'],
        section: [...FIGURE_SECTIONS, 'generic'],
        figure: FIGURE_LABELS,
        capacity: [...CUTOVER_CAPACITIES, 'generic'], capacityWho: CUTOVER_CAPACITIES,
        live: [...LIVE_EFFECTS, 'generic'],
        refusal: [...CUTOVER_REFUSALS, 'generic'],
    };

    it.each(['en', 'bg'])('has words for every code (%s)', (locale) => {
        const words = new Map(flat(erpOf(locale).cutover));
        expect(Object.entries(LISTS).flatMap(([group, codes]) => codes.map((c) => `${group}.${c}`)).filter((key) => !words.get(key))).toEqual([]);
        expect([...words].filter(([, text]) => /[—–]|\b[A-Z]+_[A-Z_]+\b|\bnative\b/.test(text))).toEqual([]);
        expect(Object.keys(AREA_VARIANT).sort()).toEqual([...ERP_AREA_STATES].sort());
    });

    it('says the same things in both languages, in Bulgarian without Latin words', () => {
        const en = new Map(flat(erpOf('en').cutover));
        const bg = new Map(flat(erpOf('bg').cutover));
        expect([...bg.keys()].sort()).toEqual([...en.keys()].sort());
        const holes = (text: string) => sorted([...new Set([...text.matchAll(/\b(?:one|other|few|many|zero) \{|\{(\w+)[,}]/g)].flatMap((m) => m[1] ?? []))]).join();
        expect([...en].filter(([key, text]) => holes(text) !== holes(bg.get(key) ?? '')).map(([key]) => key)).toEqual([]);
        // One pass: a plural branch or a placeholder is matched whole, so only the words around it are left.
        const wordsOf = (text: string) => [...text.matchAll(/\b(?:one|other|few|many|zero) \{|\{\w+(?:, plural,|\})|([A-Za-z]{2,})/g)].flatMap((m) => m[1] ?? []);
        const latin = [...bg].flatMap(([key, text]) => wordsOf(text).filter((w) => !['IBAN', 'EUR', 'CSV', 'PDF', 'ERP', 'CRM', 'VIES', 'SAF'].includes(w)).map((w) => `${key}: ${w}`));
        expect(latin).toEqual([]);
        expect([...en].filter(([key, text]) => /(^|\.)no[A-Z]\w*$/.test(key) && !/Desc$/.test(key) && text.endsWith('.')).map(([key]) => key)).toEqual([]);
    });

    it('knows an outcome the restore left uncertain on the pages that show outcomes', () => {
        for (const locale of ['en', 'bg']) {
            const words = new Map(flat(erpOf(locale)));
            for (const key of ['payments.stateCode', 'filings.attemptCode', 'hr.refusalCode']) expect(words.get(`${key}.RESTORE_UNCERTAIN`)).toBeTruthy();
        }
    });
});
