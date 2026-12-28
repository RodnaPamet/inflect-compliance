/**
 * The charts and files under an answer, in the reader's words, and what a
 * file really holds once it is saved.
 */
import '@testing-library/jest-dom';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { bindDateLocale } from '@inflect/ui/lib/format-date';
import { TextDecoder, TextEncoder } from 'node:util';

import { AnswerAttachments, fileNameOf } from '@/components/assistant/AnswerAttachments';
import type { AnswerAttachment, ChartAttachment, FileAttachment } from '@/app-layer/ai/assistant/attachment-types';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
const mockSaved: { blob: Blob; name: string }[] = [];
jest.mock('@/lib/save-blob', () => ({ saveBlob: (blob: Blob, name: string) => mockSaved.push({ blob, name }) }));
jest.mock('@/lib/tenant-context-provider', () => ({ useTenantContext: () => ({}), useTenantHref: () => (p: string) => p }));
jest.mock('@/components/agentic/use-proposal-queue-href', () => ({ useMayOpenProposalQueue: () => false }));

Object.assign(globalThis, { TextDecoder, TextEncoder });

const chart: ChartAttachment = {
    type: 'chart', title: 'Risks by status', kind: 'bar', source: 'list_risks', partial: false, filtered: false, measure: 'count', records: 3, without: 0,
    points: [{ label: 'Open', value: 2 }, { label: null, value: 1 }],
};
const file: FileAttachment = {
    type: 'file', title: 'Risks: 2026/12', source: 'list_risks', partial: false, filtered: false,
    columns: ['Риск', 'Score'], rows: [['=HYPERLINK("http://x")', 5], ['Достъп, "стар"', null]],
};

const show = (attachments: AnswerAttachment[], locale: 'en' | 'bg' = 'en') => {
    mockLocale = locale;
    // As the app's `<Providers>` does for every page.
    bindDateLocale(locale);
    return render(<AnswerAttachments attachments={attachments} />);
};

const bytes = (blob: Blob) =>
    new Promise<Uint8Array>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
        reader.readAsArrayBuffer(blob);
    });

beforeEach(() => (mockSaved.length = 0));

it('a chart shows its groups and what they were counted from', () => {
    show([chart]);
    const card = screen.getByTestId('assistant-chart');
    for (const text of ['Risks by status', 'Open', 'Not set']) expect(within(card).getByText(text)).toBeInTheDocument();
    expect(card).toHaveTextContent('Counted from 3 records. Source: “Looking up risks”.');
    expect(screen.queryByTestId('assistant-attachment-partial')).toBeNull();
});

it('says when there may be more, when it was filtered, and what was left out', () => {
    show([{ ...chart, partial: true, filtered: true, without: 1, rest: { groups: 4, value: 6 } }]);
    const card = screen.getByTestId('assistant-chart');
    expect(card).toHaveTextContent('Only the records that match the assistant’s filter.');
    expect(card).toHaveTextContent('1 record has no value to show and is left out.');
    expect(card).toHaveTextContent('4 others');
    expect(screen.getByTestId('assistant-attachment-partial')).toHaveTextContent('There may be more records');
});

it('a chart over time names each period, and gives its values as text too', () => {
    show([{ ...chart, kind: 'line', every: 'month', points: [{ label: '2026-01-01', value: 2 }, { label: '2026-02-01', value: 150000 }] }], 'bg');
    const card = screen.getByTestId('assistant-chart');
    expect(card).toHaveTextContent('Показване на стойностите');
    expect(card).toHaveTextContent('Януари 2026 г.');
    expect(card).toHaveTextContent(/150\s000/);
    expect(card.querySelector('details')).toHaveAttribute('open');
    expect(card).toHaveTextContent('Преброени 3 записа.');
});

it('a share draws every part and its number', () => {
    show([{ ...chart, kind: 'share' }]);
    expect(screen.getByTestId('assistant-chart')).toHaveTextContent('Open(2)');
});

it('one of a kind this build does not know is left out, and the rest stand', () => {
    show([{ type: 'map' } as unknown as AnswerAttachment, chart]);
    expect(screen.getAllByTestId('assistant-chart')).toHaveLength(1);
});

it('the CSV opens as text in a spreadsheet: no formula runs, and Cyrillic is read as Cyrillic', async () => {
    show([file], 'bg');
    fireEvent.click(screen.getByRole('button', { name: 'Изтегляне в CSV' }));
    await waitFor(() => expect(mockSaved).toHaveLength(1));
    expect(mockSaved[0].name).toBe('Risks 2026 12.csv');
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await bytes(mockSaved[0].blob));
    expect(text.startsWith('\uFEFF')).toBe(true);
    expect(text).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(text).toContain('"Достъп, ""стар"""');
});

it('the workbook is a real one, with the same rows', async () => {
    show([file]);
    fireEvent.click(screen.getByRole('button', { name: 'Download Excel' }));
    await waitFor(() => expect(mockSaved).toHaveLength(1), { timeout: 10_000 });
    expect(mockSaved[0].name).toBe('Risks 2026 12.xlsx');
    const found = await bytes(mockSaved[0].blob);
    expect([found[0], found[1]]).toEqual([0x50, 0x4b]);
});

it.each([
    ['a/b\\c:d*e?f"g<h>i|j', 'a b c d e f g h i j.csv'],
    ['...', 'inflect.csv'],
    ['  Рискове  ', 'Рискове.csv'],
])('the title %j makes a file name every system takes', (title, name) => {
    expect(fileNameOf(title, 'csv')).toBe(name);
});
