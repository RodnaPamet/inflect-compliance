/**
 * The documentation pack's PDF in an electrical design's side panel (Islestone module
 * A34j; Islestone's `tests/rendered/electrical-pack-panel.test.tsx`, sub-phase 4.6g,
 * same licensor; its owner decisions 408 and 417), in English and Bulgarian: "Make
 * PDF" is offered as the server says and asks for one, the wait and its end are said,
 * the PDF is listed as a file of the canvas with no removal, and one made before the
 * drawing changed says so. Nothing shows to a reader when there is none.
 */
let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';

import { ElectricalPackPanel } from '@/components/pm/canvas/electrical/ElectricalPackPanel';
import { PDF_WAIT_MS } from '@/components/pm/canvas/electrical/use-electrical-pdf';
import { CHECKING_POLL_MS } from '@/components/pm/work-items/data/use-attachments';
import type { ElectricalPackPdfData } from '@/lib/pm/electrical/types';

import { renderInElectricalWorkspace } from '../helpers/pm-electrical-panel';
import { installFetch } from '../helpers/pm-timeline-harness';

const PATH = '/pages/cv-1/electrical-pdf';
const pdf = (over: Partial<NonNullable<ElectricalPackPdfData['pdf']>> = {}): NonNullable<ElectricalPackPdfData['pdf']> => ({
    id: 'att-1',
    fileName: 'Roof PV – documentation pack.pdf',
    byteCount: 51_200,
    state: 'available',
    preview: 'pdf',
    thumbnail: false,
    generated: true,
    removable: false,
    imageWidth: null,
    imageHeight: null,
    createdBy: { id: 'u-ana', name: 'Ana' },
    createdAt: '2026-12-01T10:00:00.000Z',
    allowed: false,
    allowable: false,
    recheckable: false,
    ...over,
});

/** The server's answer now; a test changes it as the server would. */
let answer: ElectricalPackPdfData;
let calls: ReturnType<typeof installFetch>['calls'];
let refusal: { status: number; body: unknown } | null;

beforeEach(() => {
    mockLocale = 'en';
    refusal = null;
    answer = { pdf: null, stale: false, viewer: { request: true } };
    ({ calls } = installFetch({ [`GET ${PATH}`]: () => ({ body: answer }), [`POST ${PATH}`]: () => refusal ?? { status: 202, body: { requested: true } } }));
});
afterEach(() => jest.useRealTimers());

const open = () => renderInElectricalWorkspace(<ElectricalPackPanel pageId="cv-1" />);
const posts = () => calls.filter((c) => c.method === 'POST');
const panel = async (name = 'Pack as a PDF') => within(await screen.findByRole('region', { name }));

describe("the pack's PDF in the side panel", () => {
    it('asks for one, says that it is being prepared, and lists it once it is here', async () => {
        jest.useFakeTimers();
        open();
        const p = await panel();
        expect(p.getByText('There is no PDF yet.')).toBeInTheDocument();
        await act(async () => void fireEvent.click(p.getByRole('button', { name: 'Make PDF' })));
        expect(posts()).toHaveLength(1);
        expect(p.getByRole('status')).toHaveTextContent('The PDF is being prepared.');
        expect(p.getByRole('button', { name: 'Make PDF' })).toBeDisabled();

        answer = { ...answer, pdf: pdf() };
        await act(async () => void (await jest.advanceTimersByTimeAsync(CHECKING_POLL_MS)));
        expect(p.getByText('Roof PV – documentation pack.pdf')).toBeInTheDocument();
        expect(p.getByRole('status')).toBeEmptyDOMElement();
        expect(p.getByRole('button', { name: 'Make the PDF again' })).toBeEnabled();
        expect(p.queryByRole('button', { name: /Remove/ })).toBeNull();
    });

    it.each([
        ['en', 'Pack as a PDF', 'The last PDF is not shown', 'Make PDF'],
        ['bg', 'Комплектът като PDF', 'Последният PDF файл не се показва', 'Създаване на PDF'],
    ] as const)('says why the last one is not shown, and offers a new one (%s)', async (locale, name, words, make) => {
        mockLocale = locale;
        answer = { pdf: null, withheld: true, stale: false, viewer: { request: true } };
        open();
        const p = await panel(name);
        expect(p.getByRole('status')).toHaveTextContent(words);
        expect(p.getByRole('button', { name: make })).toBeEnabled();
    });

    it('says when none came', async () => {
        jest.useFakeTimers();
        open();
        const p = await panel();
        await act(async () => void fireEvent.click(p.getByRole('button', { name: 'Make PDF' })));
        await act(async () => void (await jest.advanceTimersByTimeAsync(PDF_WAIT_MS + CHECKING_POLL_MS)));
        expect(p.getByRole('alert')).toHaveTextContent('The PDF was not made. Try again.');
        expect(p.getByRole('button', { name: 'Make PDF' })).toBeEnabled();
    });

    it('says why it could not be asked for', async () => {
        refusal = { status: 409, body: { error: { code: 'CONFLICT', message: 'Electrical design is off in this workspace.', details: { reason: 'ELECTRICAL_DESIGN_OFF' } } } };
        open();
        const p = await panel();
        await act(async () => void fireEvent.click(p.getByRole('button', { name: 'Make PDF' })));
        expect(await p.findByRole('alert')).toHaveTextContent('Electrical design is off in this workspace.');
    });

    it('says that one made before a change is out of date, in Bulgarian too, and offers a reader no new one', async () => {
        mockLocale = 'bg';
        answer = { pdf: pdf(), stale: true, viewer: { request: false } };
        open();
        const p = await panel('Комплектът като PDF');
        expect(p.getByRole('status')).toHaveTextContent('След създаването на този PDF файл чертежът или подложките му са променяни.');
        expect(p.queryByRole('button', { name: /^Създаване на PDF/ })).toBeNull();
    });

    it('shows a reader nothing while there is none', async () => {
        answer = { ...answer, viewer: { request: false } };
        open();
        await waitFor(() => expect(calls).toHaveLength(1));
        await act(async () => undefined);
        expect(screen.queryByTestId('electrical-pack-pdf')).toBeNull();
    });
});
