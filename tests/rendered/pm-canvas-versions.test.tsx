/**
 * A canvas's versions in the browser, everything but tldraw (Islestone module
 * A30b; Islestone's `canvas-versions.test.tsx`, sub-phase 4.2d, same licensor;
 * its owner decision 395):
 *
 *   1. A version is drawn from the records the server answered, read-only and
 *      with no connection; one with no shape is said to be empty.
 *   2. The compare draws the newer version with the classes to outline and
 *      lists every change in words, a removed shape's too, an item's as this
 *      reader may see it; no axe violations.
 *   3. Two like versions say so and draw nothing.
 *   4. A drawing that fails says so, and the list of changes stays.
 */
jest.mock('next/dynamic', () => (load: () => Promise<React.ComponentType | { default: React.ComponentType }>) => {
    const Lazy = React.lazy(async () => {
        const m = await load();
        return 'default' in m ? m : { default: m };
    });
    return function Dynamic(props: Record<string, unknown>) {
        return (
            <React.Suspense fallback={null}>
                <Lazy {...props} />
            </React.Suspense>
        );
    };
});
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock());
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), prefetch: jest.fn(), refresh: jest.fn(), back: jest.fn() }),
    usePathname: () => '/t/acme/pm/pages/cv-1/versions',
    useSearchParams: () => new URLSearchParams(),
    useParams: () => ({ tenantSlug: 'acme' }),
}));
jest.mock('@/lib/tenant-context-provider', () => {
    const href = (path: string) => `/t/acme${path}`;
    const api = (path: string) => `/api/t/acme${path}`;
    const context = { tenantSlug: 'acme', userId: 'u-ana' };
    return { ...jest.requireActual('@/lib/tenant-context-provider'), useTenantHref: () => href, useTenantApiUrl: () => api, useTenantContext: () => context };
});
/** The editor, as a list of what it was given; `mockFails` makes it throw, as a failed draw does. */
let mockFails = false;
jest.mock('@/components/pm/canvas/CanvasEditor', () => ({
    __esModule: true,
    default: ({ doc, provider, editable, variant, overlay }: CanvasEditorProps) => {
        if (mockFails) throw new Error('no drawing');
        const ids = [...doc.getMap(CANVAS_RECORDS_MAP).keys()].filter((id) => id.startsWith('shape:')).sort();
        const outlined = [...(overlay ?? [])].filter(([, cls]) => cls !== 'unchanged').map(([id, cls]) => `${id}=${cls}`).sort();
        return <p data-testid="editor">{JSON.stringify({ ids, connected: provider !== null, editable, variant, outlined })}</p>;
    },
}));

import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import * as React from 'react';

import type { CanvasEditorProps } from '@/components/pm/canvas/CanvasEditor';
import { PageVersionsView } from '@/components/pm/pages/versions/PageVersionsView';
import { CANVAS_RECORDS_MAP } from '@/lib/pm/canvas/schema';
import type { PageVersionsData } from '@/lib/pm/pages/versions';

import { ARROW, BINDING_START, DOCUMENT, GEO, NOTE, PAGE, richText, TEXT, WORK_ITEM } from '../fixtures/pm-canvas/records';
import { installFetch, renderTimeline } from '../helpers/pm-timeline-harness';

const DATA: PageVersionsData = {
    page: { id: 'cv-1', title: 'Board', kind: 'CANVAS', canvasKind: 'WHITEBOARD' } as PageVersionsData['page'],
    currentAt: '2027-01-10T10:00:00.000Z',
    versions: [
        { id: 'v3', number: 3, origin: 'SAVED', name: 'Plan', createdAt: '2027-01-10T09:30:00.000Z', createdByUserId: 'u-ada', contributorIds: [] },
        { id: 'v2', number: 2, origin: 'AUTOMATIC', name: null, createdAt: '2027-01-10T09:00:00.000Z', createdByUserId: null, contributorIds: [] },
        { id: 'v1', number: 1, origin: 'AUTOMATIC', name: null, createdAt: '2027-01-10T08:00:00.000Z', createdByUserId: null, contributorIds: [] },
    ],
    truncated: false,
    people: { 'u-ada': 'Ada Lovelace' },
    affordances: { save: true, restore: true },
};
const NOW = [DOCUMENT, PAGE, { ...NOTE, x: 900 }, { ...GEO, props: { ...GEO.props, richText: richText('Renamed') } }, WORK_ITEM, ARROW, BINDING_START];
const PLAN = [DOCUMENT, PAGE, NOTE, GEO, TEXT, ARROW];
const answer = (id: string, records: ReadonlyArray<Record<string, unknown>>) => ({ body: { id, number: id === 'current' ? null : Number(id.slice(1)), content: { type: 'doc', content: [] }, markdown: '', canvas: { records } } });

function mount() {
    installFetch({
        'GET /pages/cv-1/versions': { body: DATA },
        'GET /pages/cv-1/versions/current': answer('current', NOW),
        'GET /pages/cv-1/versions/v3': answer('v3', PLAN),
        'GET /pages/cv-1/versions/v2': answer('v2', PLAN),
        'GET /pages/cv-1/versions/v1': answer('v1', [DOCUMENT, PAGE]),
        'GET /work-items/refs': { body: { refs: [{ id: WORK_ITEM.props.workItemId, access: 'none' }] } },
    });
    return renderTimeline(<PageVersionsView initial={DATA} />);
}
const drawn = () => JSON.parse(screen.getByTestId('editor').textContent!) as Record<string, unknown>;
const idsOf = (...records: ReadonlyArray<{ id: string }>) => records.map((r) => r.id).sort();

beforeEach(() => {
    mockFails = false;
});

it('draws a version from its records, read-only and connected to nothing, and says when one is empty', async () => {
    mount();
    const region = await screen.findByRole('region', { name: 'Canvas: Current' });
    await within(region).findByTestId('editor');
    expect(drawn()).toEqual({ ids: idsOf(NOTE, GEO, WORK_ITEM, ARROW), connected: false, editable: false, variant: 'preview', outlined: [] });
    fireEvent.click(screen.getByRole('button', { name: /^Version 3: Plan/ }));
    await waitFor(() => expect(drawn().ids).toEqual(idsOf(NOTE, GEO, TEXT, ARROW)));
    expect(screen.getByRole('button', { name: 'Restore this version' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Version 1/ }));
    expect(await screen.findByText('This version is empty')).toBeInTheDocument();
    expect(screen.queryByTestId('editor')).toBeNull();
});

it('compares two versions: the newer outlined, every change in words, an unseen item as "No access"', async () => {
    const { container } = mount();
    fireEvent.click(await screen.findByRole('button', { name: /^Version 3: Plan/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
    const compare = await screen.findByTestId('version-diff');
    const region = await within(compare).findByRole('region', { name: 'Current, its changes outlined' });
    expect(JSON.parse((await within(region).findByTestId('editor')).textContent!)).toMatchObject({
        ids: idsOf(NOTE, GEO, WORK_ITEM, ARROW),
        outlined: [`${GEO.id}=modified`, `${WORK_ITEM.id}=added`, `${NOTE.id}=moved`, `${TEXT.id}=removed`].sort(),
    });
    const list = within(await within(compare).findByTestId('pm-canvas-diff'));
    await list.findByText('No access');
    expect(within(list.getByRole('list', { name: 'Changes by kind' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['2 added', '1 removed', '1 moved', '1 changed']);
    expect(within(list.getByRole('list', { name: 'Changes' })).getAllByRole('listitem').map((li) => [...li.children].map((c) => c.textContent).join(' | '))).toEqual([
        'Added | Connector end | ',
        'Added | Work item | No access',
        'Removed | Text | Hello',
        'Moved | Sticky note | A sticky',
        'Changed | Shape | Renamed',
    ]);
    expect(await axe(container)).toHaveNoViolations();
});

it('says when two versions hold the same canvas, and keeps the changes when the drawing fails', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    mockFails = true;
    mount();
    expect(await screen.findByText('This version could not be drawn.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Compare' }));
    const compare = await screen.findByTestId('version-diff');
    expect(await within(compare).findByText('Renamed')).toBeInTheDocument();
    expect(within(compare).getByText('This version could not be drawn.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('combobox', { name: /^From: Version 3/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Version 2' }));
    fireEvent.click(screen.getByRole('combobox', { name: /^To: Current/ }));
    fireEvent.click(await screen.findByRole('option', { name: 'Version 3: Plan' }));
    expect(await within(compare).findByText('No changes between Version 2 and Version 3: Plan')).toBeInTheDocument();
    expect(within(compare).queryByTestId('pm-canvas-diff')).toBeNull();
});
