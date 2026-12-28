/**
 * Infleqt Audit 6b — the page that imports a client's file. The server opens
 * the file; what the auditor answers is worked out here and sent.
 *
 *   - the columns whose names say what they are are filled in, the button waits
 *     for the rest, and the rows shown are read as the import will read them;
 *   - looking at the file another way asks again with what is still true of it
 *     and keeps the answers;
 *   - a refusal is a sentence beside the button; the answers stay;
 *   - an earlier try comes back with the movement types its check did not know;
 *   - a busy server is asked again, and an unreadable file says why.
 */
import * as React from 'react';
import { readFileSync } from 'fs';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

const push = jest.fn();
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => push }));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/datasets/new',
    useSearchParams: () => new URLSearchParams(),
}));
const apiUrl = (path: string) => `/api/t/acme${path}`;
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => apiUrl,
}));
// The calendar is the picker's own matter; a day is a day here.
jest.mock('@/components/ui/date-picker/date-picker', () => ({
    DatePicker: ({ id, value, onChange }: { id: string; value: Date | null; onChange: (day: Date | null) => void }) => (
        <input id={id} value={value ? value.toISOString().slice(0, 10) : ''} onChange={(e) => onChange(new Date(`${e.target.value}T00:00:00Z`))} />
    ),
}));

import { ImportDataClient } from '@/app/t/[tenantSlug]/(app)/audits/datasets/new/ImportDataClient';
import { problemKey } from '@/app/t/[tenantSlug]/(app)/audits/datasets/_components/dataset-ui';
import type { DatasetPreview } from '@/app-layer/usecases/audit-dataset-import';
import { moneyHints, suggestMapping } from '@/lib/audit-datasets/header-suggestions';
import { DATASET_KINDS } from '@/lib/audit-datasets/kinds';
import { columnFacts, proposeReading } from '@/lib/audit-datasets/sample-reading';
import en from '../../messages/en.json';

const words = en.auditDatasets;

function previewOf(headers: string[], lines: string[][], over: Partial<DatasetPreview> = {}): DatasetPreview {
    const rows = lines.map((cells, i) => ({ line: i + 2, cells }));
    const columns = headers.map((header, i) => columnFacts(rows, i + 1, header));
    return {
        file: { name: 'sales_2025.csv', bytes: 2048 },
        audit: { id: 'a-1', title: 'FY2025' },
        request: { id: 'r-1', number: 4, title: 'Sales by line' },
        csv: { encoding: 'utf-8', encodingCertain: true, delimiter: ';', delimiterCertain: true },
        sheets: [],
        sheet: null,
        headerLine: 1,
        headers,
        top: [{ line: 1, cells: headers }, ...rows.slice(0, 3)],
        rows,
        columns,
        suggestions: DATASET_KINDS.map((datasetKind) => {
            const mapping = suggestMapping(datasetKind, headers);
            return { datasetKind, from: 'HEADER_NAMES' as const, mapping, reading: proposeReading(datasetKind, mapping, rows, columns, null), ...moneyHints(mapping) };
        }),
        earlier: null,
        ...over,
    };
}
const SALES = previewOf(['Код', 'Дата', 'Количество', 'Стойност', 'Бележка'], [['A-1', '14.03.2025', '2', '10,50', 'x'], ['A-2', '15.03.2024', '1', '3,00', '']]);
const MOVES_HEADERS = ['Код', 'Дата', 'Количество', 'Вид движение'];
const MOVES = previewOf(MOVES_HEADERS, [['A-1', '14.03.2025', '2', 'Приход']], {
    file: { name: 'moves.csv', bytes: 9 },
    earlier: {
        datasetKind: 'STOCK_MOVEMENTS',
        label: 'Движения',
        failureCode: 'HAS_REFUSED_ROWS',
        currency: null,
        vatBasis: null,
        period: { start: '2025-01-01', end: '2025-12-31' },
        mapping: Object.fromEntries((['itemCode', 'onDate', 'quantity', 'movementType'] as const).map((field, i) => [field, { column: i + 1, header: MOVES_HEADERS[i]! }])),
        reading: {
            csv: { encoding: 'utf-8', delimiter: ';' },
            headerLine: 1,
            firstDataLine: null,
            lastDataLine: null,
            decimalStyles: {},
            dayFormat: 'dd.mm.yyyy',
            daysConfirmed: false,
            flow: { by: 'TYPE', types: [{ type: 'Приход', flow: 'IN' }], outWritten: 'POSITIVE' },
            returnAmounts: 'SIGNED',
            leaveOutOtherPeriods: false,
            totalsAreItems: false,
        } as never,
    },
});

const no = (status: number, reason: string, more = {}) => ({ ok: false, status, json: async () => ({ error: { code: 'X', message: 'an English sentence', details: { reason, ...more } } }) });
const yes = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
type Answer = ReturnType<typeof no> | ReturnType<typeof yes>;
let previews: Answer[];
let starts: Answer[];
let refusals: Answer;
const sent = (path: string) => (global.fetch as jest.Mock).mock.calls.filter(([url]) => String(url).endsWith(path)).map(([, init]) => JSON.parse(init.body as string) as Record<string, unknown>);

beforeEach(() => {
    push.mockReset();
    previews = [yes(SALES)];
    starts = [yes({ id: 'd-1', status: 'QUEUED' })];
    refusals = no(404, 'X');
    global.fetch = jest.fn(async (url: string) => {
        if (url.endsWith('/preview')) return previews.length > 1 ? previews.shift()! : previews[0]!;
        if (url.endsWith('/refusals')) return refusals;
        return starts.length > 1 ? starts.shift()! : starts[0]!;
    }) as never;
});

const byId = (id: string) => document.getElementById(id)!;
const startButton = () => byId('client-data-start') as HTMLButtonElement;
const press = async (el: Element) => act(async () => { fireEvent.click(el); });
const set = async (id: string, value: string) => act(async () => { fireEvent.change(byId(id), { target: { value } }); });
async function open(from?: string) {
    await act(async () => {
        render(
            <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
                <ImportDataClient tenantSlug="acme" itemId="item-1" fromDatasetId={from} />
            </NextIntlClientProvider>,
        );
    });
}
async function choose(id: string, option: string) {
    await press(byId(id));
    await press(await screen.findByRole('option', { name: option }));
}
async function answerSales() {
    await press(byId('client-data-kind-SALES_LINES'));
    await set('client-data-from', '2025-01-01');
    await set('client-data-to', '2025-12-31');
    await choose('client-data-currency', 'EUR');
    await press(screen.getByLabelText(words.new.vatOf.EXCLUDED));
}

it('fills in what the column names say, waits for the rest, and sends the import', async () => {
    await open();
    expect(sent('/preview')).toEqual([{ itemId: 'item-1' }]);
    expect(byId('client-data-missing').textContent).toContain(words.new.missing.KIND_NEEDED);
    expect(startButton().disabled).toBe(true);

    await press(byId('client-data-kind-SALES_LINES'));
    expect(byId('client-data-suggested').textContent).toBe(words.new.suggested.HEADER_NAMES);
    expect(byId('client-data-column-amount').textContent).toContain('Стойност');
    expect(byId('client-data-sample-waits')).not.toBeNull();
    await answerSales();

    // Read as the import reads: the day as a day, the amount as an amount; the row of another year is refused.
    const sample = within(screen.getByTestId('client-data-sample'));
    expect(sample.getByText('10.50')).toBeTruthy();
    expect(sample.getByText(new RegExp(words.refusals.codes.DATE_OUTSIDE_PERIOD))).toBeTruthy();
    expect(byId('client-data-sample-refused')).not.toBeNull();

    expect(startButton().disabled).toBe(false);
    await press(startButton());
    expect(sent('/audits/datasets')).toEqual([
        expect.objectContaining({ itemId: 'item-1', datasetKind: 'SALES_LINES', label: 'sales 2025', currency: 'EUR', vatBasis: 'EXCLUDED', periodStart: '2025-01-01', periodEnd: '2025-12-31' }),
    ]);
    expect(push).toHaveBeenCalledWith('/t/acme/audits/datasets/d-1');
});

it('says why a start was refused beside its button, in its own words, and keeps the answers', async () => {
    starts = [no(409, 'TOO_MANY_DATASETS')];
    await open();
    await answerSales();
    await press(startButton());
    expect(byId('client-data-start-problem').textContent).toBe(words.problem.TOO_MANY_DATASETS);
    expect(startButton().disabled).toBe(false);
    expect(byId('client-data-column-amount').textContent).toContain('Стойност');
    expect(push).not.toHaveBeenCalled();
});

it('looks at the file again with the letters chosen, and keeps what was answered', async () => {
    await open();
    await answerSales();
    await choose('client-data-encoding', words.new.encodingOf['windows-1251']);
    expect(sent('/preview')[1]).toEqual({ itemId: 'item-1', encoding: 'windows-1251' });
    expect((byId('client-data-from') as HTMLInputElement).value).toBe('2025-01-01');
    expect(startButton().disabled).toBe(false);
    // A header row chosen after that goes with the letters.
    await choose('client-data-header', 'Row 2: A-1, 14.03.2025, 2, 10,50, x');
    expect(sent('/preview')[2]).toEqual({ itemId: 'item-1', encoding: 'windows-1251', headerLine: 2 });
});

it('keeps the file as it was when another look at it fails', async () => {
    previews = [yes(SALES), no(422, 'TABULAR_ENCODING_MISMATCH')];
    await open();
    await answerSales();
    await choose('client-data-encoding', words.new.encodingOf['windows-1251']);
    expect(byId('client-data-look-problem')).not.toBeNull();
    expect(startButton().disabled).toBe(false);
});

it('comes back from an earlier try with the movement types its check did not know', async () => {
    previews = [yes(MOVES)];
    refusals = yes({ groups: [], refusals: [], texts: [{ code: 'MOVEMENT_TYPE_UNKNOWN', values: [{ text: 'Брак', count: 3 }, { text: 'Специално', count: 1 }] }], cut: false, listedRows: 4, refusedRows: 4, nextAfter: null });
    await open('d-0');
    expect(sent('/preview')[0]).toEqual({ itemId: 'item-1', fromDatasetId: 'd-0' });
    expect((byId('client-data-name') as HTMLInputElement).value).toBe('Движения');
    for (const type of ['Приход', 'Брак', 'Специално']) expect(screen.getByText(type, { selector: 'label *, label' })).toBeTruthy();
    expect(byId('client-data-missing').textContent).toContain(words.new.missing.TYPES_NEEDED);
});

it('names every question for somebody who hears the page, with the answer it has', async () => {
    await open();
    await answerSales();
    const named = [...document.querySelectorAll('[role="combobox"], [role="radiogroup"]')].map((el) => el.getAttribute('aria-label'));
    expect(named.length).toBeGreaterThan(8);
    expect(named.filter((name) => !name)).toEqual([]);
    expect(named).toEqual(expect.arrayContaining([words.new.kind, words.new.vat, `${words.new.currency}: EUR`, `${words.new.encoding}: ${words.new.encodingOf['utf-8']}`, `${words.field.itemName}: ${words.new.notInFile}`]));
    expect(named.filter((name) => name!.startsWith(words.field.itemCode))).toEqual([expect.stringContaining('Код')]);
});

it('warns before the answers are lost, and only once there are some', async () => {
    const leaves = () => { const event = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(event); return !event.defaultPrevented; };
    const asked = jest.spyOn(window, 'confirm').mockReturnValue(false);
    await open();
    expect(leaves()).toBe(true);
    await press(byId('client-data-kind-SALES_LINES'));
    expect(leaves()).toBe(false);
    fireEvent.click(byId('client-data-another'));
    expect(asked).toHaveBeenCalledWith(words.new.leaveConfirm);
    // Sent: there is nothing left to lose.
    await answerSales();
    await press(startButton());
    asked.mockRestore();
});

it('asks of each column whose numbers can be read two ways, showing what each answer makes of one', async () => {
    previews = [yes(previewOf(['Код', 'Дата', 'Количество', 'Стойност'], [['A-1', '14.03.2025', '1.250', '10,50']]))];
    await open();
    await answerSales();
    const question = byId('client-data-decimals-quantity');
    expect(question.getAttribute('aria-label')).toBe('What is 1.250 in “Quantity”?');
    expect(byId('client-data-decimals-amount')).toBeNull();
    expect(byId('client-data-missing').textContent).toContain('which sign marks the decimals in “Quantity”');
    await press(within(question).getByLabelText('1.25, with decimals'));
    expect(startButton().disabled).toBe(false);
    await press(startButton());
    expect(sent('/audits/datasets')[0]).toMatchObject({ reading: { decimalStyles: { quantity: 'point', amount: 'comma' } } });
});

it('says when the column’s own name disagrees with the currency or the VAT chosen', async () => {
    previews = [yes(previewOf(['Код', 'Дата', 'Количество', 'Сума с ДДС, лв.'], [['A-1', '14.03.2025', '2', '10,50']]))];
    await open();
    await press(byId('client-data-kind-SALES_LINES'));
    expect(byId('client-data-currency').textContent).toContain('BGN');
    await choose('client-data-currency', 'EUR');
    await press(screen.getByLabelText(words.new.vatOf.EXCLUDED));
    expect(screen.getByText('The column name says another currency: “Сума с ДДС, лв.”. Check it.')).toBeTruthy();
    expect(screen.getByText('The column name says otherwise: “Сума с ДДС, лв.”. Check it.')).toBeTruthy();
});

it('offers to count a totals row as an item only where there is one', async () => {
    previews = [yes(previewOf(['Код', 'Дата', 'Количество', 'Стойност'], [['A-1', '14.03.2025', '2', '10,50'], ['Общо', '', '2', '10,50']]))];
    await open();
    await answerSales();
    expect(within(screen.getByTestId('client-data-sample')).getByText(new RegExp(words.refusals.codes.LOOKS_LIKE_A_TOTAL.slice(0, 30)))).toBeTruthy();
    expect(byId('client-data-totals').getAttribute('aria-checked')).toBe('false');
    cleanup();
    previews = [yes(SALES)];
    await open();
    await answerSales();
    expect(byId('client-data-totals')).toBeNull();
});

it('waits until doubtful days were compared', async () => {
    const book = previewOf(['Код', 'Дата', 'Количество', 'Стойност'], []);
    const rows = [['2025-04-03', 'day'], ['13/04/2025', 'text']].map(([day, type], i) => ({ line: i + 2, cells: ['A-1', day!, '2', '10.5'], types: ['text', type, 'number', 'number'] as never }));
    const columns = book.headers.map((header, i) => columnFacts(rows, i + 1, header));
    previews = [yes({ ...book, csv: null, sheet: 'S', sheets: [{ name: 'S', hidden: false }, { name: 'S2', hidden: false, sameHeaders: true }], rows, columns, suggestions: book.suggestions.map((s) => ({ ...s, reading: proposeReading(s.datasetKind, s.mapping, rows, columns, null) })) })];
    await open();
    expect(byId('client-data-other-sheets').textContent).toContain('S2');
    expect(screen.getByText(words.new.sheetOnly)).toBeTruthy();
    await answerSales();
    expect(byId('client-data-two-kinds-of-days').textContent).toContain(words.new.daysSwapped);
    expect(byId('client-data-missing').textContent).toContain(words.new.missing.DAYS_TO_CONFIRM);
    await press(byId('client-data-days-confirmed'));
    expect(startButton().disabled).toBe(false);
});

it('sends somebody with a file only the client can put right to its request, and does not offer to try again', async () => {
    previews = [no(400, 'TABULAR_XLS_NOT_SUPPORTED', { request: { id: 'r 1', number: 4 } })];
    await open();
    expect(byId('client-data-to-request').getAttribute('href')).toBe('/t/acme/audits/requests/r%201');
    expect(screen.queryByRole('button', { name: words.retry })).toBeNull();
    cleanup();
    previews = [no(409, 'REQUEST_NOT_ACCEPTED')];
    await open();
    expect(screen.getByRole('button', { name: words.retry })).toBeTruthy();
});

it('asks again while the server is busy, and says why a file cannot be read', async () => {
    jest.useFakeTimers();
    try {
        previews = [no(409, 'PREVIEW_BUSY'), no(422, 'TABULAR_PASSWORD_PROTECTED')];
        await open();
        expect(screen.getByText(words.new.reading)).toBeTruthy();
        await act(async () => { await jest.advanceTimersByTimeAsync(2_500); });
        expect(sent('/preview')).toHaveLength(2);
        expect(byId('client-data-problem').textContent).toContain(words.problem.TABULAR_PASSWORD_PROTECTED);
    } finally {
        jest.useRealTimers();
    }
});

it('has a sentence for every reason a file cannot be read', () => {
    const codes = [...new Set(readFileSync('src/lib/tabular/types.ts', 'utf8').match(/(?<=\| ')TABULAR_[A-Z_]+(?=')/g))];
    expect(codes.length).toBeGreaterThan(20);
    expect(codes.filter((code) => !(problemKey(code) in words.problem))).toEqual([]);
});
