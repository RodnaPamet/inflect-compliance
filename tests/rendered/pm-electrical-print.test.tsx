/**
 * An electrical design's print view (Islestone module A34g; Islestone's
 * sub-phase 4.6d, same licensor; its owner decisions 407 and 408), in English and
 * Bulgarian: the title block, the drawing in the light theme whatever the
 * product's, the string table with its commissioning columns left empty and the
 * bill of materials, read from the drawing's stored records; what the drawing
 * lacks is said; no check's result is printed; a text is printed as it was typed.
 *
 * And its documentation pack (A34h; sub-phase 4.6g, its owner decisions 408 and
 * 593): what it is and is not, the system data, the equipment by section, the
 * canvas's files and what the pack does not hold; an underlay that may not be shown
 * is left out of the drawing and named with why.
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

import { ElectricalPackSections } from '@/components/pm/canvas/electrical/ElectricalPackSections';
import { ElectricalPrintSections } from '@/components/pm/canvas/electrical/ElectricalPrintSections';
import { PagePrintView } from '@/components/pm/pages/print/PagePrintView';
import type { CanvasRecord } from '@/lib/pm/canvas/schema';
import type { ElectricalPackPrintData } from '@/lib/pm/pages/types';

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
    const page = { id: 'cv-1', title: 'Roof PV', content: null, contentUpdatedAt: '2027-02-01T10:00:00.000Z', electrical: { records: electrical, pack: null } };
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

it('names a multi-line drawing as one', async () => {
    await show([{ typeName: 'document', id: 'document:document', meta: { lineStyle: 'multiLine' } } as unknown as CanvasRecord]);
    expect(screen.getByRole('heading', { name: 'Multi-line diagram' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Single-line diagram' })).toBeNull();
});

it('is in Bulgarian, its numbers too', async () => {
    mockLocale = 'bg';
    await show(records(TITLE_BLOCK));
    expect(await screen.findByRole('region', { name: 'Roof PV' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Еднолинейна схема' })).toBeInTheDocument();
    expect(cells('Спецификация на материалите').flat()).toContain('20,5');
    expect(screen.getByText(/^Таблиците се четат от стойностите на чертежа/)).toBeInTheDocument();
});

describe('the documentation pack', () => {
    const IMAGES = ['shape:roof', 'shape:held'].map((id) => ({ typeName: 'shape', id, type: 'image', index: 'a1', props: {} }));
    const PACK: ElectricalPackPrintData = {
        datasheets: [{ name: 'INV1 datasheet.pdf', bytes: 2048, sha256: 'a'.repeat(64), state: 'available' }],
        underlays: [
            { shapeId: 'shape:roof', attachmentId: 'att_1', name: 'roof.png', sha256: null, state: 'drawn' },
            { shapeId: 'shape:held', attachmentId: 'att_2', name: 'survey.png', sha256: null, state: 'held' },
        ],
    };
    const showPack = async (electrical: CanvasRecord[], pack: ElectricalPackPrintData) =>
        render(
            <PagePrintView page={{ id: 'cv-1', title: 'Roof PV', content: null, contentUpdatedAt: null, electrical: { records: electrical, pack } }}>
                {await ElectricalPackSections({ pageId: 'cv-1', title: 'Roof PV', records: electrical, pack })}
            </PagePrintView>,
        );

    it('prints what the drawing and the canvas hold, in the order the standard asks for, and names what is missing', async () => {
        const { container } = await showPack(records(TITLE_BLOCK, ...IMAGES), PACK);
        expect(await screen.findByRole('region', { name: 'Roof PV' })).toBeInTheDocument();
        expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
            'Title block', 'System data', 'Single-line diagram', 'String table', 'Conversion and storage', 'Protective devices', 'Earthing and bonding', 'Grid connection and metering', 'Equipment list', 'Datasheets', 'Not in this pack',
        ]);
        expect(screen.getByText(/It is not a declaration that the design, the installation or these documents conform/)).toBeInTheDocument();
        expect(cells('System data').slice(0, 4)).toEqual([['PV modules', '15'], ['Module types', 'Acme M400 (400 Wp)'], ['Strings', '1'], ['DC peak power (modules × STC rating)', '6 kWp']]);
        const inverter = cells('Conversion and storage')[1]!;
        expect([inverter.slice(0, 3), inverter[4]]).toEqual([['INV1', 'Inverter', ''], expect.stringContaining('Rated AC power')]);
        expect(screen.getAllByText('None on the drawing.')).toHaveLength(3);
        expect(cells('Datasheets')[1]).toEqual(['INV1 datasheet.pdf', '2.0 KB', 'Available']);
        expect(container.textContent).not.toMatch(/Within limits|Warning|Not checked/);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('leaves an underlay it may not show out of the drawing, and says why', async () => {
        await showPack(records(...IMAGES), PACK);
        expect(await screen.findByRole('region', { name: 'Roof PV' })).toBeInTheDocument();
        const drawn = (mockDrawn.mock.lastCall as [{ records: CanvasRecord[] }])[0].records.map((r) => r.id);
        expect([drawn.includes('shape:roof' as never), drawn.includes('shape:held' as never)]).toEqual([true, false]);
        expect(cells('Underlays').slice(1)).toEqual([['1', 'roof.png', 'Drawn'], ['2', 'survey.png', 'Not drawn: held']]);
        expect(screen.getByText(/^1 underlay on the drawing is not drawn in this pack/)).toBeInTheDocument();
    });

    it('is in Bulgarian', async () => {
        mockLocale = 'bg';
        await showPack(records(), { datasheets: [], underlays: [] });
        expect(await screen.findByRole('region', { name: 'Roof PV' })).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Заземяване и изравняване на потенциалите' })).toBeInTheDocument();
        expect(cells('Данни за системата')[0]).toEqual(['Фотоволтаични модули', '15']);
        expect(screen.queryByRole('table', { name: 'Подложки' })).toBeNull();
    });
});
