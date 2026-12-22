/**
 * An electrical design's print view (Islestone module A34g; Islestone's
 * sub-phase 4.6d, same licensor; its owner decisions 407 and 408), in English and
 * Bulgarian: the title block, the drawing in the light theme whatever the
 * product's, the string table with its commissioning columns left empty and the
 * bill of materials, read from the drawing's stored records; what the drawing
 * lacks is said; no check's result is printed; a text is printed as it was typed.
 */
let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next-intl/server', () => ({
    getTranslations: async (namespace: string) => (jest.requireMock('next-intl') as { useTranslations: (n: string) => unknown }).useTranslations(namespace),
    getLocale: async () => mockLocale,
}));
jest.mock('next/dynamic', () => (load: () => Promise<React.ComponentType>) => {
    const { lazy, Suspense } = jest.requireActual('react') as typeof import('react');
    const Lazy = lazy(async () => ({ default: await load() }));
    return function Dynamic(props: Record<string, unknown>) {
        return (
            <Suspense fallback={null}>
                <Lazy {...props} />
            </Suspense>
        );
    };
});
const mockDrawn = jest.fn();
jest.mock('@/components/pm/canvas/CanvasVersionView', () => ({
    CanvasVersionPreview: (props: { label: string }) => {
        mockDrawn(props);
        return <section aria-label={props.label} />;
    },
}));

import { render, screen, within } from '@testing-library/react';
import { axe } from 'jest-axe';

import { ElectricalPrintSections } from '@/components/pm/canvas/electrical/ElectricalPrintSections';
import { PagePrintView } from '@/components/pm/pages/print/PagePrintView';
import type { CanvasRecord } from '@/lib/pm/canvas/schema';

import { BASIS, drawing, INVERTER, MODULE } from '../helpers/pm-electrical-drawing';

const TITLE_BLOCK = { typeName: 'shape', id: 'shape:tb', type: 'islestone-title-block', props: { project: 'Къща', site: 'Plovdiv', designer: 'A. Ivanova', revision: 'B', date: '2027-02-01' } };
function records(...more: unknown[]): CanvasRecord[] {
    const d = drawing()
        // Too long for the inverter, so its check warns.
        .symbol('shape:s1', 'pv-string', { ...MODULE, designation: '=S1', modulesInSeries: 15 })
        .symbol('shape:inv', 'inverter', { ...INVERTER, designation: 'INV1' })
        .wire('shape:w1', ['shape:s1', 'dc'], ['shape:inv', 'mppt-1'], 'DC', { designation: 'W1', lengthM: 20.5, crossSectionMm2: '4', material: 'Cu' })
        .build();
    return [
        { typeName: 'document', id: 'document:document', meta: { designBasis: BASIS, billOfMaterials: { conductorMarginPct: 10 } } },
        ...d.shapes.map((s) => ({ typeName: 'shape', ...s })),
        ...d.bindings.map((b) => ({ typeName: 'binding', ...b })),
        ...more,
    ] as unknown as CanvasRecord[];
}
async function show(electrical: CanvasRecord[]) {
    const page = { id: 'cv-1', title: 'Roof PV', content: null, contentUpdatedAt: '2027-02-01T10:00:00.000Z', electrical: { records: electrical } };
    return render(<PagePrintView page={page}>{await ElectricalPrintSections({ pageId: page.id, title: page.title, records: electrical })}</PagePrintView>);
}
const cells = (table: string) =>
    within(screen.getByRole('table', { name: table }))
        .getAllByRole('row')
        .map((row) => [...row.children].map((cell) => cell.textContent));

beforeEach(() => {
    mockLocale = 'en';
    mockDrawn.mockClear();
});

it('prints the title block, the drawing and both tables, and no check', async () => {
    const drawn = records(TITLE_BLOCK);
    const { container } = await show(drawn);
    expect(await screen.findByRole('region', { name: 'Roof PV' })).toBeInTheDocument();
    expect(mockDrawn).toHaveBeenLastCalledWith(expect.objectContaining({ pageId: 'cv-1', canvasKind: 'ELECTRICAL_DESIGN', theme: 'light', records: drawn }));
    expect(screen.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Roof PV', 'Title block', 'Single-line diagram', 'String table', 'Bill of materials']);
    expect(cells('Title block')).toEqual([['Project', 'Къща'], ['Site', 'Plovdiv'], ['Designer', 'A. Ivanova'], ['Revision', 'B'], ['Date', '2027-02-01']]);

    const [headings, string] = cells('String table');
    // As typed: a printed page is no spreadsheet.
    expect(string!.slice(0, 4)).toEqual(['=S1', 'INV1 MPPT 1', 'Acme M400', '15']);
    expect([headings!.slice(-3), string!.slice(-3)]).toEqual([['Voc measured (V)', 'Isc measured (A)', 'Insulation resistance (MΩ)'], ['', '', '']]);
    expect(cells('Bill of materials').map((row) => row.slice(0, 5))).toContainEqual(['Cable, DC', '4 mm² Cu', '23', 'm', '20.5']);
    expect(screen.getByText('Conductor lengths include a 10 % margin, rounded up to whole metres.')).toBeInTheDocument();

    expect(screen.getByText(/They are not a design verification/)).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/Within limits|Warning|Not checked/);
    expect(screen.queryByText('This page is empty')).toBeNull();
    expect(await axe(container)).toHaveNoViolations();
});

it('says what the drawing does not have', async () => {
    await show([]);
    expect(await screen.findByRole('region', { name: 'Roof PV' })).toBeInTheDocument();
    expect(screen.getByText('This drawing has no title block.')).toBeInTheDocument();
    expect(screen.getByText('No PV strings, arrays or modules on the drawing yet.')).toBeInTheDocument();
    expect(screen.getByText('Nothing on the drawing to count yet.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
});

it('is in Bulgarian, its numbers too', async () => {
    mockLocale = 'bg';
    await show(records(TITLE_BLOCK));
    expect(await screen.findByRole('region', { name: 'Roof PV' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Еднолинейна схема' })).toBeInTheDocument();
    expect(cells('Спецификация на материалите').flat()).toContain('20,5');
    expect(screen.getByText(/^Таблиците се четат от стойностите на чертежа/)).toBeInTheDocument();
});
