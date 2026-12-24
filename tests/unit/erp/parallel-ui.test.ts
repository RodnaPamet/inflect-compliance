/**
 * What the trial-month screens share (Inflect Business P27.2): how a line and
 * its amount read, what a person's typing becomes, what a sign-off waits for,
 * when a file is a certificate, and where an exercise stands. The lists the
 * server owns are held equal to it, and every code has words in both languages.
 */
import fs from 'node:fs';
import path from 'node:path';
import { ERP_DRILL_KINDS, ERP_DRILL_OUTCOMES, ERP_FILING_DRILL_KINDS, readDrillMeasures } from '@/lib/erp/cutover/drills';
import { PARALLEL_CAUSES, PARALLEL_CERTIFICATE_CONTRACT, PARALLEL_CHECK_KINDS, PARALLEL_LIABILITIES, parallelLineCodes, readFormerSide } from '@/lib/erp/cutover/parallel';
import {
    causesFor, comparedLines, currenciesIn, DRILL_KIND_VARIANT, DRILL_KINDS_IN_ORDER, DRILL_MEASURE_CODES, DRILL_MEASURES, DRILL_REVIEW_VARIANT, drillKindState, drillMeasureKey, drillMoment,
    formerFigure, formerLinesOf, linesToAsk, OPERATING_DRILL_KINDS, PARALLEL_ABANDON_CODES, PARALLEL_CHECK_VARIANT, PARALLEL_DOCUMENTS, PARALLEL_NAMED_LINES, PARALLEL_PARTS, PARALLEL_REFUSALS,
    PARALLEL_RUN_VARIANT, PARALLEL_VIEWS, PARALLEL_WAITS, parallelCheckState, parallelLineName, parallelLineText, parallelRefusalText, parallelRunsRead, parallelViewOf, readCertificateFile, signOffWaits,
    typedFigure, wholeInput, type DrillsWire, type ParallelCheckWire, type ParallelRunWire,
} from '@/lib/erp/cutover/parallel-ui';
import { ERP_CUTOVER_DRILLS, ERP_CUTOVER_FILING_DRILLS } from '@/lib/erp/cutover/plan';

const CUTOVER = path.resolve(__dirname, '../../../src/app-layer/usecases/erp/cutover');
type Tree = { [key: string]: string | Tree };
const wording = (locale: string): Tree =>
    ((JSON.parse(fs.readFileSync(path.resolve(__dirname, `../../../messages/${locale}.json`), 'utf8')) as Record<string, Record<string, Record<string, Tree>>>).modules.erp.parallel);
const [EN, BG] = [wording('en'), wording('bg')];
const at = (tree: Tree, key: string): unknown => key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Tree)[k] : undefined), tree);
/** The English words, as the pages get them. A key without words fails the test that asked. */
const t = (key: string, values: Record<string, unknown> = {}): string => {
    const text = at(EN, key.replace(/^erp\.parallel\./, ''));
    if (typeof text !== 'string') throw new Error(`No words for ${key}`);
    return Object.entries(values).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), text);
};

const HASH = 'a'.repeat(64);
const SCOPE = ['SALES', 'PURCHASES', 'TRIAL_BALANCE', 'BANK', 'CLOSE'] as const;
const CERTIFICATE = {
    contract: PARALLEL_CERTIFICATE_CONTRACT, runId: 'run12345', periodCode: '2026-10', taxpayerDigest: HASH, scope: SCOPE,
    notInScope: PARALLEL_CHECK_KINDS.filter((k) => !(SCOPE as readonly string[]).includes(k)),
    checks: SCOPE.map((checkKind) => ({ checkKind, revision: 1, checkResult: 'MATCHES', linesCompared: 3, contentHash: HASH, causes: {} })),
    closeRevision: 1, closeFrozenHash: HASH, approvedAlone: false, signedAt: '2026-11-05T10:00:00.000Z',
};
const check = (over: Partial<ParallelCheckWire>) =>
    ({ checkKind: 'SALES', checkResult: 'MATCHES', formerFiguresJson: { lines: [] }, erpFiguresJson: { lines: [] }, variances: [], ...over }) as unknown as ParallelCheckWire;
const line = (lineCode: string, amount: string) => ({ lineCode, amount });

describe('the paths and views', () => {
    it('open on the trial months unless the address names another view', () => {
        expect(PARALLEL_VIEWS.map(parallelViewOf)).toEqual([...PARALLEL_VIEWS]);
        expect([undefined, null, 'ledger'].map(parallelViewOf)).toEqual(['months', 'months', 'months']);
        expect(parallelRunsRead('b1')).toBe('/erp/books/b1/parallel-runs?limit=100');
    });
});

describe('a line in words', () => {
    it('names every line a comparison asks for, a document in another currency too', () => {
        for (const kind of PARALLEL_CHECK_KINDS) for (const code of linesToAsk(kind, kind === 'SALES' || kind === 'PURCHASES' ? ['USD'] : [])) expect(parallelLineName(t, code)).not.toContain('_');
        expect(parallelLineName(t, 'INVOICE.NET')).toBe('Invoices, amount without VAT');
        expect(parallelLineName(t, 'USD.BILL.COUNT')).toBe('USD · Supplier bills, number');
        expect(parallelLineName(t, 'BOX.11')).toBe('Box 11');
        expect(parallelLineName(t, '411-01')).toBe('411-01');
    });
    it('has a name for each line that is not a document, a box or an account, and for no other', () => {
        const others = PARALLEL_CHECK_KINDS.flatMap(parallelLineCodes).filter((c) => !c.startsWith('BOX.') && !(PARALLEL_DOCUMENTS as readonly string[]).includes(c.split('.')[0]));
        expect(new Set(PARALLEL_NAMED_LINES)).toEqual(new Set(others.map((c) => c.replace('.', '_'))));
        expect(PARALLEL_LIABILITIES.every((l) => (PARALLEL_NAMED_LINES as readonly string[]).includes(l))).toBe(true);
    });
    it('prints a count as it is, the VAT share with four places, and money in its own currency', () => {
        expect(parallelLineText('INVOICE.COUNT', '12', 'en')).toBe('12');
        expect(parallelLineText('COEFFICIENT.BP', '8250', 'en')).toBe('0.8250');
        expect(parallelLineText('INVOICE.NET', '120050', 'en')).toMatch(/1,?200\.50/);
        expect(parallelLineText('USD.INVOICE.NET', '100', 'en')).not.toBe(parallelLineText('INVOICE.NET', '100', 'en'));
    });
});

describe('what a person typed', () => {
    it('becomes the figure the server takes, or nothing', () => {
        expect(formerFigure('INVOICE.NET', ' 1250.40 ')).toBe('1250.40');
        expect(formerFigure('INVOICE.NET', '12.345')).toBeNull();
        expect(formerFigure('INVOICE.NET', '')).toBeNull();
        expect(formerFigure('INVOICE.COUNT', '3')).toBe('3');
        expect(formerFigure('INVOICE.COUNT', '3.5')).toBeNull();
        expect(formerFigure('COEFFICIENT.BP', '0.8250')).toBe('8250');
        expect(formerFigure('COEFFICIENT.BP', '1.2')).toBeNull();
    });
    it('is offered again as it was typed, and is accepted as it is offered', () => {
        for (const [code, amount] of [['INVOICE.NET', '-120050'], ['INVOICE.COUNT', '7'], ['COEFFICIENT.BP', '8250']]) {
            const again = formerFigure(code, typedFigure(code, amount));
            expect(again).not.toBeNull();
        }
        expect(typedFigure('INVOICE.NET', '-120050')).toBe('-1200.50');
        expect(typedFigure('COEFFICIENT.BP', '8250')).toBe('0.8250');
    });
    it('covers what the server requires of each comparison that has lines of its own', () => {
        for (const kind of PARALLEL_CHECK_KINDS) {
            const former = linesToAsk(kind, []).map((lineCode, i) => ({ lineCode, figure: i === 0 ? '1' : '0' }));
            if (former.length > 0) expect(readFormerSide(kind, former)).toHaveProperty('lines');
        }
        const both = linesToAsk('SALES', ['USD']).map((lineCode) => ({ lineCode, figure: '1' }));
        expect(readFormerSide('SALES', both)).toHaveProperty('lines');
        expect(both.map((l) => l.lineCode)).not.toContain('USD.VOIDED.COUNT');
        expect(currenciesIn(both.map((l) => l.lineCode))).toEqual(['USD']);
    });
});

describe('both sides of a comparison', () => {
    it('are shown line by line, and a side that says nothing is never a zero', () => {
        const rows = comparedLines(check({
            checkKind: 'BANK', formerFiguresJson: { lines: [line('503', '1000'), line('504', '5')] }, erpFiguresJson: { lines: [line('503', '900')], linesCompared: 2 },
        } as Partial<ParallelCheckWire>));
        expect(rows).toEqual([{ lineCode: '503', former: '1000', erp: '900', difference: '-100' }, { lineCode: '504', former: '5', erp: null, difference: null }]);
    });
    it('are not shown for pay, whose amounts are not kept', () => {
        const pay = check({ checkKind: 'PAYROLL', formerFiguresJson: { linesCompared: 8 }, erpFiguresJson: { linesCompared: 8 } } as Partial<ParallelCheckWire>);
        expect(comparedLines(pay)).toBeNull();
        expect(formerLinesOf(pay)).toEqual([]);
    });
    it('stand as not compared, agreeing, differing, or explained', () => {
        const variances = (...states: string[]) => states.map((varianceStatus) => ({ varianceStatus })) as unknown as ParallelCheckWire['variances'];
        expect(parallelCheckState(undefined)).toBe('MISSING');
        expect(parallelCheckState(check({}))).toBe('MATCHES');
        expect(parallelCheckState(check({ checkResult: 'DIFFERS', variances: variances('EXPLAINED', 'OPEN') }))).toBe('DIFFERS');
        expect(parallelCheckState(check({ checkResult: 'DIFFERS', variances: variances('EXPLAINED') }))).toBe('EXPLAINED');
    });
    it('offer rounding only for one cent of money that is known', () => {
        const offered = (lineCode: string, differenceAmount: string | null) => causesFor({ lineCode, differenceAmount }).includes('ROUNDING');
        expect(offered('INVOICE.VAT', '-1')).toBe(true);
        expect([offered('INVOICE.VAT', '2'), offered('INVOICE.COUNT', '1'), offered('NET_PAY', null)]).toEqual([false, false, false]);
    });
});

describe('what a sign-off waits for', () => {
    const view = (over: Partial<ParallelRunWire>) => ({ gaps: { missing: [], unexplained: [], secondNotSeparate: false }, monthLocked: true, needsAnother: false, ...over }) as unknown as ParallelRunWire;
    it('names everything in the order it is done, and nothing when all is ready', () => {
        expect(signOffWaits(view({}))).toEqual([]);
        const all = signOffWaits(view({ gaps: { missing: ['VAT'], unexplained: ['SALES'], secondNotSeparate: true }, monthLocked: false, needsAnother: true }));
        expect(all.map((w) => w.code)).toEqual(['MISSING', 'UNEXPLAINED', 'SECOND_NOT_SEPARATE', 'MONTH_NOT_LOCKED', 'NEEDS_ANOTHER']);
        for (const w of all) expect(t(`erp.parallel.signOffWaits.${w.code}`)).toBeTruthy();
    });
});

describe('the certificate file', () => {
    const file = { certificate: CERTIFICATE, certificateHash: HASH, seal: HASH };
    it('is read as it was downloaded', () => {
        expect(readCertificateFile(JSON.stringify(file, null, 2))).toEqual(JSON.parse(JSON.stringify(file)));
    });
    it.each([
        ['nothing', ''], ['other text', 'hello'], ['another file', '{"a":1}'], ['a list', '[]'], ['no seal', JSON.stringify({ ...file, seal: undefined })],
        ['a certificate with a part missing', JSON.stringify({ ...file, certificate: { ...CERTIFICATE, checks: CERTIFICATE.checks.slice(1) } })],
    ])('is not %s', (_, content) => {
        expect(readCertificateFile(content)).toBeNull();
    });
});

describe('the exercises', () => {
    it('are the ones going live asks for, the filing ones apart', () => {
        expect(new Set(OPERATING_DRILL_KINDS)).toEqual(new Set(ERP_CUTOVER_DRILLS));
        expect(new Set(ERP_FILING_DRILL_KINDS)).toEqual(new Set(ERP_CUTOVER_FILING_DRILLS));
        expect(new Set(DRILL_KINDS_IN_ORDER)).toEqual(new Set(ERP_DRILL_KINDS));
    });
    it('ask for counts the server takes', () => {
        for (const kind of ERP_DRILL_KINDS) expect(readDrillMeasures(Object.fromEntries(DRILL_MEASURES[kind].map((m) => [m, 0])))).not.toBeNull();
        expect(drillMeasureKey('ROWS_COMPARED')).toBe('ROWS_COMPARED');
        expect(drillMeasureKey('SOMETHING_ELSE')).toBe('other');
        expect([wholeInput('0'), wholeInput(' 12 '), wholeInput(''), wholeInput('1.5'), wholeInput('-1')]).toEqual([0, 12, null, null, null]);
        expect(drillMoment('2026-12-01', '')).toBeNull();
        expect(drillMoment('2026-12-01', '10:30')).toBe(new Date('2026-12-01T10:30:00').toISOString());
    });
    it('count only when one went well and was confirmed', () => {
        const none = Object.fromEntries(ERP_DRILL_KINDS.map((k) => [k, null])) as DrillsWire['standing'];
        const tried = (drillOutcome: string, reviewOutcome: string | null) => ({ standing: none, drills: [{ drillKind: 'RESTORE', drillOutcome, reviewOutcome }] }) as unknown as DrillsWire;
        expect(drillKindState('RESTORE', { standing: none, drills: [] })).toBe('NOT_DONE');
        expect(drillKindState('RESTORE', tried('PASSED', null))).toBe('WAITS');
        expect(drillKindState('RESTORE', tried('PASSED', 'REFUSED'))).toBe('REFUSED');
        expect(drillKindState('RESTORE', tried('FAILED', 'CONFIRMED'))).toBe('FAILED');
        const counted = { ...tried('FAILED', null), standing: { ...none, RESTORE: { drillId: 'd1' } } } as unknown as DrillsWire;
        expect(drillKindState('RESTORE', counted)).toBe('CONFIRMED');
    });
});

describe('refusals', () => {
    it('have a sentence for every reason these commands give', () => {
        const thrown = ['drills.ts', 'parallel-runs.ts', 'parallel-checks.ts', 'parallel-certificate.ts', 'rehearsal.ts']
            .flatMap((file) => [...fs.readFileSync(path.join(CUTOVER, file), 'utf8').matchAll(/reason: '(ERP_[A-Z_]+)'/g)].map((m) => m[1]));
        expect(thrown.length).toBeGreaterThan(20);
        // Refused elsewhere: a rehearsal workspace takes no real change of system.
        const elsewhere = ['ERP_REHEARSAL_WORKSPACE'];
        expect([...new Set(thrown)].filter((r) => !(PARALLEL_REFUSALS as readonly string[]).includes(r) && !elsewhere.includes(r))).toEqual([]);
    });
    it('say what ERP waits for and which lines or accounts it is about, never a code', () => {
        expect(parallelRefusalText(t, 'ERP_PARALLEL_ERP_NOT_READY', { waits: 'BANK_STATEMENT_MISSING', refs: ['503'] })).toBe('A bank statement for the end of the month is missing in ERP. This is about: 503.');
        expect(parallelRefusalText(t, 'ERP_PARALLEL_LINE_MISSING', { lineCodes: ['INVOICE.VAT'] })).toContain('Invoices, VAT');
        expect(parallelRefusalText(t, 'ERP_PARALLEL_CHECK_STALE', { checkKinds: ['VAT'] })).toContain('VAT return');
        expect(parallelRefusalText(t, 'ERP_SOMETHING_NEW', null)).toBe(t('erp.parallel.refusal.generic'));
    });
});

describe('the words', () => {
    const KEYS = [
        ...PARALLEL_REFUSALS.map((r) => `refusal.${r}`), ...Object.keys(PARALLEL_WAITS).map((w) => `waits.${w}`), ...PARALLEL_CHECK_KINDS.flatMap((k) => [`kind.${k}`, `kindAbout.${k}`]),
        ...Object.keys(PARALLEL_RUN_VARIANT).map((s) => `runStatus.${s}`), ...Object.keys(PARALLEL_CHECK_VARIANT).map((s) => `checkState.${s}`), ...PARALLEL_CAUSES.map((c) => `cause.${c}`),
        ...PARALLEL_ABANDON_CODES.map((c) => `abandonCode.${c}`), ...PARALLEL_NAMED_LINES.map((l) => `line.${l}`), ...PARALLEL_DOCUMENTS.map((d) => `document.${d}`), ...PARALLEL_PARTS.map((p) => `part.${p}`),
        ...ERP_DRILL_KINDS.flatMap((k) => [`exercise.${k}.name`, `exercise.${k}.about`]), ...ERP_DRILL_OUTCOMES.map((o) => `outcome.${o}`), ...DRILL_MEASURE_CODES.map((m) => `measure.${m}`),
        ...Object.keys(DRILL_REVIEW_VARIANT).map((s) => `reviewState.${s}`), ...Object.keys(DRILL_KIND_VARIANT).map((s) => `kindState.${s}`),
    ];
    const leaves = (tree: Tree, under = ''): string[] => Object.entries(tree).flatMap(([k, v]) => (typeof v === 'string' ? [`${under}${k}`] : leaves(v, `${under}${k}.`)));

    it.each([['English', EN], ['Bulgarian', BG]] as const)('say every code in %s', (_, tree) => {
        expect(KEYS.filter((k) => typeof at(tree, k) !== 'string' || at(tree, k) === '')).toEqual([]);
    });
    it('are the same set in both languages, with the same blanks to fill', () => {
        expect(leaves(BG).sort()).toEqual(leaves(EN).sort());
        const blanks = (s: unknown) => [...new Set([...String(s).matchAll(/\{([a-zA-Z]+)[,}]/g)].map((m) => m[1]))].sort();
        expect(leaves(EN).filter((k) => blanks(at(EN, k)).join() !== blanks(at(BG, k)).join())).toEqual([]);
    });
    it('hold no long dash and no code', () => {
        for (const tree of [EN, BG]) for (const k of leaves(tree)) expect(`${k}: ${String(at(tree, k))}`).not.toMatch(/—|: .*\b(ERP_[A-Z]|NATIVE)/);
    });
});
