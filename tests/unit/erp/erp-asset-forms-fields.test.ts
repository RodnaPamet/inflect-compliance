/** What the fixed-asset dialogs send, and the first thing they ask for when something is missing. */
import {
    amountOf, assetChangeBody, assetClassBody, assetClassChangeBody, assetDraftBody, blankComponent, blankShare, componentsCost, decimalInput, monthsOf, percentInput,
    percentOf, sharesBody, sharesTotal, taxRateRule, type AssetForm, type ChangeForm, type ClassForm, type ComponentForm,
} from '@/lib/erp/assets/forms-ui';

const component = (over: Partial<ComponentForm> = {}): ComponentForm => ({ ...blankComponent(), cost: '1 200,00', ...over });
const asset = (over: Partial<AssetForm> = {}): AssetForm => ({
    label: ' Lathe ', classId: 'class-1', sourceKind: 'SUPPLIER_BILL', billId: 'bill-1', journalId: '', accountCode: '', openingPeriod: '', reference: ' INV-7 ',
    acquiredOn: '2026-01-10', inServiceOn: '2026-01-15', components: [component()], shares: [], ...over,
});
/** An asset taken over in January from books kept elsewhere. */
const opening = (c: Partial<ComponentForm> = {}): AssetForm => asset({
    sourceKind: 'OPENING', openingPeriod: '2026-01', acquiredOn: '2024-03-01', inServiceOn: '2024-03-15', components: [component({ lifeMonths: '20', ...c })],
});

describe('numbers as a person types them', () => {
    it.each([
        ['a decimal comma and spaces', ' 1 234,56 ', 123_456],
        ['a non-breaking space', '1\u00a0234.5', 123_450],
        ['zero', '0', 0],
        ['a negative amount', '-1', null],
        ['a third decimal', '1,234', null],
        ['both separators', '1,234.56', null],
        ['nothing', '', null],
        ['a word', 'ten', null],
    ])('reads an amount: %s', (_name, text, minor) => {
        expect(amountOf(text)).toBe(minor);
    });

    it.each([
        ['a whole percent', '30', 3_000],
        ['one decimal', '33,3', 3_330],
        ['two decimals', '33.33', 3_333],
        ['the least there is', '0,01', 1],
        ['everything', '100', 10_000],
        ['nothing at all', '0', null],
        ['more than everything', '100,01', null],
        ['a third decimal', '33.333', null],
        ['a percent sign', '30%', null],
    ])('reads a percentage: %s', (_name, text, bp) => {
        expect(percentOf(text)).toBe(bp);
    });

    it.each([[10_000, '100'], [2_050, '20.5'], [3_333, '33.33'], [1_000, '10'], [1, '0.01']])('writes %i basis points as %s, which reads back the same', (bp, text) => {
        expect(percentInput(bp)).toBe(text);
        expect(percentOf(text)).toBe(bp);
    });

    it.each([['1', 1], [' 1200 ', 1_200], ['0', null], ['1201', null], ['12.5', null], ['', null], ['12000', null]])('reads a life of %p months as %p', (text, months) => {
        expect(monthsOf(text)).toBe(months);
    });

    it('drops spaces and reads one comma as the decimal point', () => {
        expect(decimalInput(' 1 000,5 ')).toBe('1000.5');
    });
});

describe('who carries the cost', () => {
    it('sends only the dimensions that are named', () => {
        expect(sharesBody([{ costCenter: 'A', department: '', percent: '33.33' }, { costCenter: '', department: 'X', percent: '66,67' }])).toEqual({
            ok: true, body: [{ costCenter: 'A', shareBp: 3_333 }, { department: 'X', shareBp: 6_667 }],
        });
    });
    it('reads no rows as nobody in particular', () => {
        expect(sharesBody([])).toEqual({ ok: true, body: [] });
    });
    it('names the row that does not read', () => {
        expect(sharesBody([blankShare('50'), blankShare()])).toEqual({ ok: false, missing: 'share', line: 2 });
    });
    it('refuses shares that do not make the whole', () => {
        expect(sharesBody([blankShare('50'), blankShare('49.99')])).toEqual({ ok: false, missing: 'sharesTotal' });
    });
    it('adds up what is typed, leaving empty rows out', () => {
        expect(sharesTotal([blankShare('50'), blankShare(' '), blankShare('12,5')])).toBe(6_250);
        expect(sharesTotal([blankShare('50'), blankShare('half')])).toBeNull();
    });
});

describe('a new asset', () => {
    it('sends the least a bill needs, and names the component after the asset', () => {
        expect(assetDraftBody(asset(), 'II', 'cmd-1')).toEqual({
            ok: true,
            body: {
                commandId: 'cmd-1', label: 'Lathe', classId: 'class-1', source: { kind: 'SUPPLIER_BILL', billId: 'bill-1' }, reference: 'INV-7',
                acquiredOn: '2026-01-10', inServiceOn: '2026-01-15', components: [{ label: 'Lathe', cost: '1200.00' }],
            },
        });
    });

    it('sends everything stated for a component, and the shares', () => {
        const form = asset({
            sourceKind: 'JOURNAL', journalId: 'j-1', accountCode: '204', shares: [{ costCenter: 'A', department: '', percent: '100' }],
            components: [component({ label: ' Motor ', lifeMonths: '60', residual: '200', taxRate: '25,5' })],
        });
        expect(assetDraftBody(form, 'II', 'cmd-1')).toMatchObject({
            body: {
                source: { kind: 'JOURNAL', journalId: 'j-1', accountCode: '204' },
                components: [{ label: 'Motor', cost: '1200.00', lifeMonths: 60, residual: '200.00', taxRateBp: 2_550 }],
                shares: [{ costCenter: 'A', shareBp: 10_000 }],
            },
        });
    });

    it('sends what was written off before only for an opening record', () => {
        const priors = { priorBook: '400', priorTax: '500,50' };
        expect(assetDraftBody(opening(priors), 'II', 'c')).toMatchObject({
            body: { source: { kind: 'OPENING', openingPeriod: '2026-01' }, components: [{ label: 'Lathe', cost: '1200.00', lifeMonths: 20, priorBook: '400.00', priorTax: '500.50' }] },
        });
        expect(assetDraftBody(asset({ components: [component(priors)] }), 'II', 'c')).toMatchObject({ body: { components: [{ label: 'Lathe', cost: '1200.00' }] } });
        const taken = assetDraftBody(asset({ components: [component(priors)] }), 'II', 'c');
        expect(JSON.stringify(taken)).not.toContain('prior');
    });

    it.each<[string, Partial<AssetForm>, string]>([
        ['the name first', { label: ' ', classId: '' }, 'label'],
        ['the class', { classId: '' }, 'classId'],
        ['the bill', { billId: '' }, 'billId'],
        ['the entry', { sourceKind: 'JOURNAL', accountCode: '204' }, 'journalId'],
        ['the entry\'s account', { sourceKind: 'JOURNAL', journalId: 'j-1' }, 'accountCode'],
        ['the opening month', { sourceKind: 'OPENING' }, 'openingPeriod'],
        ['the reference', { reference: '  ' }, 'reference'],
        ['the day it was acquired', { acquiredOn: '10.01.2026' }, 'acquiredOn'],
        ['the day it was in service', { inServiceOn: '' }, 'inServiceOn'],
        ['service not before the purchase', { inServiceOn: '2026-01-09' }, 'datesOrder'],
        ['service before the opening month', { sourceKind: 'OPENING', openingPeriod: '2026-01' }, 'openingOrder'],
    ])('asks for %s', (_name, over, need) => {
        expect(assetDraftBody(asset(over), 'II', 'c')).toEqual({ ok: false, missing: need });
    });

    it('asks for a class whose tax category is known', () => {
        expect(assetDraftBody(asset(), null, 'c')).toEqual({ ok: false, missing: 'classId' });
    });

    it('takes an asset in service on the day it was acquired', () => {
        expect(assetDraftBody(asset({ inServiceOn: '2026-01-10' }), 'II', 'c').ok).toBe(true);
    });

    it.each<[string, Partial<ComponentForm>, string]>([
        ['no cost', { cost: '' }, 'cost'],
        ['a cost of zero', { cost: '0' }, 'cost'],
        ['a life that does not read', { lifeMonths: '0' }, 'lifeMonths'],
        ['a residual value that does not read', { residual: 'x' }, 'residual'],
        ['a residual value above the cost', { residual: '1200.01' }, 'aboveCost'],
        ['a tax rate that does not read', { taxRate: '0' }, 'taxRate'],
        ['a tax rate above the category', { taxRate: '30.01' }, 'taxRateCap'],
    ])('names the component with %s', (_name, over, need) => {
        expect(assetDraftBody(asset({ components: [component(), component(over)] }), 'II', 'c')).toEqual({ ok: false, missing: need, line: 2 });
    });

    it.each<[string, Partial<ComponentForm>, string]>([
        ['the months left', { lifeMonths: '' }, 'openingLife'],
        ['an accounting figure that reads', { priorBook: 'x' }, 'prior'],
        ['a tax figure that reads', { priorTax: '-1' }, 'prior'],
        ['no more written off in tax than the cost', { priorTax: '1200.01' }, 'aboveCost'],
        ['residual and written off within the cost', { residual: '200', priorBook: '1000.01' }, 'aboveCost'],
    ])('asks an opening record for %s', (_name, over, need) => {
        expect(assetDraftBody(opening(over), 'II', 'c')).toEqual({ ok: false, missing: need, line: 1 });
    });

    it('takes an opening record that is written off in full', () => {
        expect(assetDraftBody(opening({ residual: '200', priorBook: '1000', priorTax: '1200' }), 'II', 'c').ok).toBe(true);
    });

    it('asks for a rate where the category follows the asset\'s legal life', () => {
        expect(assetDraftBody(asset(), 'VI', 'c')).toEqual({ ok: false, missing: 'taxRateRequired', line: 1 });
        expect(assetDraftBody(asset({ components: [component({ taxRate: '10' })] }), 'VI', 'c')).toMatchObject({ body: { components: [{ taxRateBp: 1_000 }] } });
        expect(taxRateRule('VI')).toEqual({ capBp: 3_333, required: true });
        expect(taxRateRule('II')).toEqual({ capBp: 3_000, required: false });
    });

    it('passes on what is wrong with the shares', () => {
        expect(assetDraftBody(asset({ shares: [blankShare('10')] }), 'II', 'c')).toEqual({ ok: false, missing: 'sharesTotal' });
    });

    it('adds up the components typed so far', () => {
        expect(componentsCost([component(), component({ cost: ' ' }), component({ cost: '0,50' })])).toBe(120_050);
        expect(componentsCost([component(), component({ cost: 'x' })])).toBeNull();
    });
});

describe('a change to an asset', () => {
    const change = (over: Partial<ChangeForm> = {}): ChangeForm => ({
        kind: 'IMPAIRMENT', effectiveOn: '2026-03-31', reference: ' P-1 ', shares: [], amounts: {}, lives: {}, residuals: {}, proceeds: '', proceedsAccount: '', ...over,
    });
    const sent = (over: Partial<ChangeForm>) => assetChangeBody(change(over), [1, 2], 'cmd-2');

    it('sends the components impaired and leaves the rest out', () => {
        expect(sent({ amounts: { 2: '50,5' } })).toEqual({
            ok: true, body: { commandId: 'cmd-2', effectiveOn: '2026-03-31', reference: 'P-1', change: { kind: 'IMPAIRMENT', components: [{ componentNo: 2, amount: '50.50' }] } },
        });
    });
    it('sends a new estimate, a residual value of zero included', () => {
        expect(sent({ kind: 'ESTIMATE', lives: { 1: '24' }, residuals: { 1: '0' } })).toMatchObject({
            body: { change: { kind: 'ESTIMATE', components: [{ componentNo: 1, remainingLifeMonths: 24, residual: '0.00' }] } },
        });
    });
    it('sends a transfer\'s shares', () => {
        expect(sent({ kind: 'TRANSFER', shares: [{ costCenter: '', department: 'X', percent: '100' }] })).toMatchObject({
            body: { change: { kind: 'TRANSFER', shares: [{ department: 'X', shareBp: 10_000 }] } },
        });
    });
    it('sends an account for the proceeds only when there are any', () => {
        expect(sent({ kind: 'DISPOSAL', proceedsAccount: '411' })).toMatchObject({ body: { change: { kind: 'DISPOSAL', proceeds: '0.00' } } });
        expect(JSON.stringify(sent({ kind: 'DISPOSAL', proceedsAccount: '411' }))).not.toContain('proceedsAccount');
        expect(sent({ kind: 'DISPOSAL', proceeds: '10', proceedsAccount: '411' })).toMatchObject({ body: { change: { proceeds: '10.00', proceedsAccount: '411' } } });
    });

    it.each<[string, Partial<ChangeForm>, object]>([
        ['no day', { effectiveOn: '' }, { missing: 'effectiveOn' }],
        ['no reference', { reference: ' ' }, { missing: 'reference' }],
        ['shares that do not add up', { kind: 'TRANSFER', shares: [blankShare('99')] }, { missing: 'sharesTotal' }],
        ['no impairment', { amounts: { 1: ' ' } }, { missing: 'amountNone' }],
        ['an impairment of zero', { amounts: { 1: '0' } }, { missing: 'amount', line: 1 }],
        ['no estimate', { kind: 'ESTIMATE' }, { missing: 'estimateNone' }],
        ['a life without a residual value', { kind: 'ESTIMATE', lives: { 2: '24' } }, { missing: 'estimate', line: 2 }],
        ['a residual value without a life', { kind: 'ESTIMATE', residuals: { 2: '10' } }, { missing: 'estimate', line: 2 }],
        ['proceeds that do not read', { kind: 'DISPOSAL', proceeds: 'x' }, { missing: 'proceeds' }],
        ['proceeds on no account', { kind: 'DISPOSAL', proceeds: '10' }, { missing: 'proceedsAccount' }],
    ])('refuses %s', (_name, over, need) => {
        expect(sent(over)).toEqual({ ok: false, ...need });
    });
});

describe('a class', () => {
    const accounts = { costAccount: '204', accumulatedAccount: '2414', expenseAccount: '603', impairmentAccount: '608', gainAccount: '709', lossAccount: '609' };
    const form = (over: Partial<ClassForm> = {}): ClassForm => ({ code: ' mach-1 ', label: ' Machines ', usefulLifeMonths: '60', taxCategory: 'II', ...accounts, ...over });
    const current = { version: 4, label: 'Machines', usefulLifeMonths: 60, taxCategory: 'II', ...accounts };

    it('sends the code in capitals with every account', () => {
        expect(assetClassBody(form())).toEqual({ ok: true, body: { code: 'MACH-1', label: 'Machines', usefulLifeMonths: 60, taxCategory: 'II', ...accounts } });
    });

    it.each<[string, Partial<ClassForm>, string]>([
        ['a code it can keep', { code: '-x' }, 'code'],
        ['a code of at most twenty signs', { code: 'A'.repeat(21) }, 'code'],
        ['a name', { label: ' ' }, 'label'],
        ['a life', { usefulLifeMonths: '0' }, 'usefulLifeMonths'],
        ['a tax category', { taxCategory: '' }, 'taxCategory'],
        ['every account', { lossAccount: '' }, 'accounts'],
        ['two accounts for cost and depreciation', { accumulatedAccount: '204' }, 'sameAccount'],
    ])('asks for %s', (_name, over, need) => {
        expect(assetClassBody(form(over))).toEqual({ ok: false, missing: need });
    });

    it('sends only what changed, at the version read', () => {
        expect(assetClassChangeBody(form({ usefulLifeMonths: '72', gainAccount: '7091' }), current)).toEqual({
            ok: true, body: { expectedVersion: 4, usefulLifeMonths: 72, gainAccount: '7091' },
        });
    });
    it('says when nothing changed, and checks before it compares', () => {
        expect(assetClassChangeBody(form(), current)).toEqual({ ok: false, missing: 'nothing' });
        expect(assetClassChangeBody(form({ label: '' }), current)).toEqual({ ok: false, missing: 'label' });
    });
});
