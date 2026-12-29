/**
 * A dashboard widget is moved and resized without a drag (#6905): the shared
 * `<DashboardGrid>` hands each widget a button in edit mode that picks it up,
 * the arrow keys (with Shift, its size) or the bar's buttons step it, and it
 * is written once, when it is put down, as a drag is. Every step is announced,
 * the focus stays on the widget, and Escape puts it back.
 *
 * The organization's portfolio overview is here over the real grid; the
 * project module's dashboard is in `pm-dashboards.test.tsx`.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { axe } from 'jest-axe';
import * as React from 'react';

// The catalogues' own texts, plurals included.
let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => {
    const mock = jest.requireActual('../../__mocks__/next-intl.js') as {
        createTranslator: (input: { locale: string; messages: unknown; namespace: string }) => (key: string, params?: Record<string, unknown>) => string;
    } & Record<string, unknown>;
    const messages = { en: jest.requireActual('../../messages/en.json'), bg: jest.requireActual('../../messages/bg.json') } as Record<string, unknown>;
    const held = new Map<string, unknown>();
    return {
        ...mock,
        useTranslations: (namespace: string) => {
            const key = `${mockLocale}:${namespace}`;
            if (!held.has(key)) held.set(key, mock.createTranslator({ locale: mockLocale, messages: messages[mockLocale], namespace }));
            return held.get(key);
        },
    };
});
let mockBelowMd = false;
jest.mock('@inflect/ui/components/ui/hooks/use-is-below-md', () => ({ useIsBelowMd: () => mockBelowMd }));
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), forward: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/org/acme-org',
    useSearchParams: () => new URLSearchParams(),
    useParams: () => ({ orgSlug: 'acme-org' }),
}));

import { PortfolioDashboard } from '@/app/org/[orgSlug]/(app)/PortfolioDashboard';
import type { PortfolioData } from '@/app/org/[orgSlug]/(app)/widget-dispatcher';
import { DashboardGrid, type DashboardGridWidget, type WidgetLayoutChange } from '@/components/ui/dashboard-widgets/DashboardGrid';

interface TestWidget extends DashboardGridWidget {
    title: string;
}
const WIDGETS: TestWidget[] = [
    { id: 'a', title: 'Open work', position: { x: 0, y: 0 }, size: { w: 6, h: 2 } },
    { id: 'b', title: 'Lead time', position: { x: 0, y: 2 }, size: { w: 12, h: 3 } },
];
const nameOf = (w: TestWidget) => w.title;

/** A host that places what the grid tells it, as the project module's does; `hold` keeps its rows until released. */
function Host({ onWrite, renders, hold = false, editable = true }: { onWrite: jest.Mock; renders?: jest.Mock; hold?: boolean; editable?: boolean }) {
    const [widgets, setWidgets] = React.useState(WIDGETS);
    const onLayoutChange = (changes: WidgetLayoutChange[]) => {
        onWrite(changes);
        if (hold) return;
        setWidgets((prev) => prev.map((w) => ({ ...w, ...changes.find((c) => c.id === w.id) })));
    };
    return (
        <>
            <DashboardGrid
                widgets={widgets}
                editable={editable}
                widgetName={nameOf}
                onLayoutChange={onLayoutChange}
                renderWidget={(w, placement) => {
                    renders?.(w.id);
                    return (
                        <section aria-label={w.title}>
                            {placement}
                            <button type="button">Settings of {w.title}</button>
                        </section>
                    );
                }}
            />
            <button type="button" onClick={() => setWidgets((prev) => prev.map((w) => ({ ...w })))}>
                Same rows again
            </button>
            <button type="button" onClick={() => setWidgets((prev) => prev.map((w) => (w.id === 'a' ? { ...w, position: { x: 6, y: 0 } } : w)))}>
                Changed elsewhere
            </button>
        </>
    );
}

const trigger = (name = 'Open work') => screen.getByRole('button', { name: `Move or resize ${name}` });
const bar = (name = 'Open work') => screen.queryByRole('group', { name: `Move or resize ${name}` });
const said = () => screen.getByRole('status', { name: 'Moves on the dashboard' }).textContent;
const pickUp = async (user: ReturnType<typeof userEvent.setup>, name?: string) => {
    trigger(name).focus();
    await user.keyboard(' ');
};
/** Each widget's transform and size as the grid draws them, so a test sees the place and not only the write. */
const drawn = (id: string) => {
    const tile = document.querySelector<HTMLElement>(`.react-grid-item[data-widget-id="${id}"]`)!;
    return [tile.style.transform, tile.style.width, tile.style.height].join(' ');
};

beforeEach(() => {
    mockBelowMd = false;
    mockLocale = 'en';
});

describe('a widget picked up by its button', () => {
    it('is stepped by the arrow keys, sized with Shift, and written once when it is put down', async () => {
        const user = userEvent.setup();
        const onWrite = jest.fn();
        render(<Host onWrite={onWrite} />);
        const before = drawn('a');

        await pickUp(user);
        expect(said()).toBe('Picked up Open work. Column 1 of 12, row 1. 6 columns wide, 2 rows high.');
        expect(screen.getByRole('button', { name: 'Put down Open work' })).toHaveFocus();
        await user.keyboard('{ArrowRight}');
        expect(said()).toBe('Moving Open work. Column 2 of 12, row 1.');
        expect(drawn('a')).not.toBe(before);
        await user.keyboard('{ArrowRight}{Shift>}{ArrowRight}{/Shift}');
        expect(said()).toBe('Resizing Open work. 7 columns wide, 2 rows high.');
        await user.keyboard('{Shift>}{ArrowDown}{/Shift}');
        // Nothing is written while it is on its way.
        expect(onWrite).not.toHaveBeenCalled();

        await user.keyboard(' ');
        expect(onWrite.mock.calls).toEqual([
            [
                [
                    { id: 'a', position: { x: 2, y: 0 }, size: { w: 7, h: 3 } },
                    { id: 'b', position: { x: 0, y: 3 }, size: { w: 12, h: 3 } },
                ],
            ],
        ]);
        expect(said()).toBe('Put down Open work. Column 3 of 12, row 1. 7 columns wide, 3 rows high.');
        expect(bar()).toBeNull();
        expect(trigger()).toHaveFocus();
    });

    it('passes the widget below it, and says where it can go no further', async () => {
        const user = userEvent.setup();
        const onWrite = jest.fn();
        render(<Host onWrite={onWrite} />);
        await pickUp(user);
        await user.keyboard('{ArrowUp}');
        expect(said()).toBe('Open work is as far up as it goes.');
        await user.keyboard('{ArrowDown}');
        expect(said()).toBe('Moving Open work. Column 1 of 12, row 4.');
        await user.keyboard(' ');
        expect(onWrite.mock.calls).toEqual([
            [
                [
                    { id: 'a', position: { x: 0, y: 3 }, size: { w: 6, h: 2 } },
                    { id: 'b', position: { x: 0, y: 0 }, size: { w: 12, h: 3 } },
                ],
            ],
        ]);
    });

    it('goes back with Escape, writes nothing, and has the focus on its button', async () => {
        const user = userEvent.setup();
        const onWrite = jest.fn();
        render(<Host onWrite={onWrite} />);
        const before = drawn('a');
        await pickUp(user);
        await user.keyboard('{ArrowRight}{ArrowDown}{Escape}');
        expect(said()).toBe('Move cancelled. Open work is back where it was.');
        expect(drawn('a')).toBe(before);
        expect(trigger()).toHaveFocus();
        // Picked up and put down in its place: nothing to write either.
        await user.keyboard('  ');
        expect(onWrite).not.toHaveBeenCalled();
    });

    it('grows no taller than the server takes, and says so', async () => {
        const user = userEvent.setup();
        const onWrite = jest.fn();
        render(<Host onWrite={onWrite} />);
        await pickUp(user);
        await user.keyboard('{Shift>}{ArrowDown>30/}{/Shift}');
        expect(said()).toBe('Open work is as tall as it gets.');
        await user.keyboard(' ');
        expect(onWrite.mock.calls[0][0]).toContainEqual({ id: 'a', position: { x: 0, y: 0 }, size: { w: 6, h: 24 } });
    });

    it('has a button for every step, named for the widget, for a touch screen reader', async () => {
        const user = userEvent.setup();
        const onWrite = jest.fn();
        const { container } = render(<Host onWrite={onWrite} />);
        fireEvent.click(trigger());
        expect(trigger()).toHaveAttribute('aria-pressed', 'true');
        expect(within(bar()!).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
            'Put down Open work',
            'Cancel the move of Open work',
            'Move Open work left',
            'Move Open work right',
            'Move Open work up',
            'Move Open work down',
            'Make Open work narrower',
            'Make Open work wider',
            'Make Open work shorter',
            'Make Open work taller',
        ]);
        expect(screen.getByRole('button', { name: 'Put down Open work' })).toHaveAccessibleDescription(/arrow keys move it, Shift/);
        expect(await axe(container)).toHaveNoViolations();
        await user.click(screen.getByRole('button', { name: 'Make Open work narrower' }));
        await user.click(screen.getByRole('button', { name: 'Move Open work right' }));
        await user.click(screen.getByRole('button', { name: 'Put down Open work' }));
        expect(onWrite.mock.calls).toEqual([[[{ id: 'a', position: { x: 1, y: 0 }, size: { w: 5, h: 2 } }]]]);
        expect(trigger()).toHaveAttribute('aria-pressed', 'false');
    });

    it('is put down where it is seen when the person goes on to something else', async () => {
        const user = userEvent.setup();
        const onWrite = jest.fn();
        render(<Host onWrite={onWrite} />);
        await pickUp(user);
        await user.keyboard('{ArrowRight}');
        await user.click(screen.getByRole('button', { name: 'Settings of Lead time' }));
        expect(onWrite.mock.calls).toEqual([[[{ id: 'a', position: { x: 1, y: 0 }, size: { w: 6, h: 2 } }]]]);
        expect(bar()).toBeNull();
        expect(screen.getByRole('button', { name: 'Settings of Lead time' })).toHaveFocus();
    });

    it('says every step in Bulgarian', async () => {
        mockLocale = 'bg';
        const user = userEvent.setup();
        const { container } = render(<Host onWrite={jest.fn()} />);
        screen.getByRole('button', { name: 'Премести или преоразмери Open work' }).focus();
        await user.keyboard(' ');
        const status = screen.getByRole('status', { name: 'Премествания на таблото' });
        expect(status).toHaveTextContent('Взехте Open work. Колона 1 от 12, ред 1. Ширина: 6 колони, височина: 2 реда.');
        const names = within(screen.getByRole('group', { name: 'Премести или преоразмери Open work' }))
            .getAllByRole('button')
            .map((button) => button.getAttribute('aria-label')!);
        expect(names.filter((name) => !/[а-я].* Open work/.test(name))).toEqual([]);
        // The two first put it down and put it back; the others step it.
        for (const name of names.slice(2)) {
            await user.click(screen.getByRole('button', { name }));
            expect(status.textContent).toMatch(/[а-я].*Open work|Open work.*[а-я]/);
        }
        expect(container.innerHTML).not.toMatch(/dashboardGrid\.|[{}]/);
    });

    it('draws only itself again at a step, not every widget', async () => {
        const user = userEvent.setup();
        const renders = jest.fn();
        render(<Host onWrite={jest.fn()} renders={renders} />);
        await pickUp(user);
        renders.mockClear();
        await user.keyboard('{ArrowRight}{ArrowRight}');
        expect(renders).not.toHaveBeenCalled();
    });
});

describe('beside a drag', () => {
    /** To a column and row: every rectangle is empty in jsdom, so a drag starts at the grid's corner. A cell is 105 by 76 px at the width taken before a measure. */
    const drag = (el: Element, column: number, row = 0) => {
        const to = { clientX: 105 * column, clientY: 76 * row };
        fireEvent.mouseDown(el, { button: 0, clientX: 0, clientY: 0 });
        fireEvent.mouseMove(document, to);
        fireEvent.mouseUp(document, to);
    };
    const tile = (name: string) => screen.getByRole('region', { name });
    // jsdom lays nothing out, and the grid starts no drag of an element without an offset parent.
    const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetParent')!;
    beforeAll(() => {
        Object.defineProperty(HTMLElement.prototype, 'offsetParent', {
            configurable: true,
            get(this: HTMLElement) {
                return this.parentElement;
            },
        });
    });
    afterAll(() => {
        Object.defineProperty(HTMLElement.prototype, 'offsetParent', own);
    });

    it('a drag still writes its own move, before and after one by keyboard', async () => {
        const user = userEvent.setup();
        const onWrite = jest.fn();
        render(<Host onWrite={onWrite} hold />);
        drag(tile('Open work'), 2);
        await pickUp(user);
        expect(said()).toMatch(/^Picked up Open work. Column 3 of 12, row 1/);
        await user.keyboard('{ArrowRight} ');
        drag(tile('Open work'), 5);
        // Back to where the keyboard had put it: a write like any other.
        drag(tile('Open work'), 3);
        const written = onWrite.mock.calls.map(([changes]) => (changes as WidgetLayoutChange[]).map((c) => [c.id, c.position.x]));
        expect(written).toEqual([[['a', 2]], [['a', 3]], [['a', 5]], [['a', 3]]]);
    });

    it('starts from no control, and from no widget while one is picked up', () => {
        const onWrite = jest.fn();
        render(<Host onWrite={onWrite} />);
        drag(trigger(), 3);
        fireEvent.click(trigger());
        drag(screen.getByRole('button', { name: 'Move Open work right' }), 3);
        drag(tile('Open work'), 3);
        expect(onWrite).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Cancel the move of Open work' }));
        drag(tile('Open work'), 3);
        expect(onWrite).toHaveBeenCalledTimes(1);
    });
});

describe('while the host answers', () => {
    it('goes on from the place shown when the first write is still on its way, and writes both', async () => {
        const user = userEvent.setup();
        const onWrite = jest.fn();
        render(<Host onWrite={onWrite} hold />);
        await pickUp(user);
        await user.keyboard('{ArrowRight} ');
        const moved = drawn('a');
        await user.keyboard(' {Escape}');
        // Back to the place it was put down in, not to the rows the host still holds.
        expect(drawn('a')).toBe(moved);
        await user.keyboard(' {ArrowRight} ');
        expect(onWrite.mock.calls.map(([changes]) => (changes as WidgetLayoutChange[])[0]!.position.x)).toEqual([1, 2]);
    });

    it('keeps a widget picked up when the same places come back, and shows the rows when they are others', async () => {
        const user = userEvent.setup();
        const onWrite = jest.fn();
        render(<Host onWrite={onWrite} />);
        await pickUp(user);
        await user.keyboard('{ArrowRight}');
        const moving = drawn('a');
        // `fireEvent`: the host's own change, not the person's press.
        fireEvent.click(screen.getByRole('button', { name: 'Same rows again' }));
        expect(bar()).toBeInTheDocument();
        expect(drawn('a')).toBe(moving);
        fireEvent.click(screen.getByRole('button', { name: 'Changed elsewhere' }));
        expect(bar()).toBeNull();
        expect(drawn('a')).not.toBe(moving);
        expect(trigger()).toHaveFocus();
        expect(onWrite).not.toHaveBeenCalled();
    });
});

it('is put down where it is seen when the window becomes too narrow for the grid', async () => {
    const user = userEvent.setup();
    const onWrite = jest.fn();
    const { rerender } = render(<Host onWrite={onWrite} />);
    await pickUp(user);
    await user.keyboard('{ArrowRight}{ArrowRight}');
    mockBelowMd = true;
    rerender(<Host onWrite={onWrite} />);
    expect(onWrite.mock.calls).toEqual([[[{ id: 'a', position: { x: 2, y: 0 }, size: { w: 6, h: 2 } }]]]);
    // The grid is back, and nothing is held any more.
    mockBelowMd = false;
    rerender(<Host onWrite={onWrite} />);
    expect(bar()).toBeNull();
    expect(onWrite).toHaveBeenCalledTimes(1);
});

it('offers no control where widgets have no place to change: outside edit mode, and stacked on a phone', () => {
    const { unmount } = render(<Host onWrite={jest.fn()} editable={false} />);
    expect(screen.queryByRole('button', { name: /^Move or resize/ })).toBeNull();
    unmount();
    mockBelowMd = true;
    render(<Host onWrite={jest.fn()} />);
    expect(screen.getByRole('button', { name: 'Settings of Open work' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Move or resize/ })).toBeNull();
});

describe('the organization dashboard', () => {
    const widget = (id: string, title: string, x: number) => ({
        id,
        organizationId: 'org_1',
        type: 'DRILLDOWN_CTAS',
        chartType: 'default',
        title,
        config: {},
        position: { x, y: 0 },
        size: { w: 3, h: 2 },
        enabled: true,
        createdAt: '2026-01-01T00:00:00Z',
        updatedAt: '2026-01-01T00:00:00Z',
    });
    const data = {
        orgSlug: 'acme-org',
        summary: {
            generatedAt: '2026-05-03T00:00:00Z',
            tenants: { total: 3, snapshotted: 3, pending: 0 },
            controls: { applicable: 1, implemented: 1, coveragePercent: 100 },
            risks: { total: 0, open: 0, critical: 0, high: 0 },
            evidence: { total: 0, overdue: 0, dueSoon7d: 0 },
        },
    } as unknown as PortfolioData;

    it('moves a widget by keyboard and sends one PATCH with its new place', async () => {
        const user = userEvent.setup();
        const fetchMock = jest.fn(async (_url: string, init: RequestInit) => ({
            ok: true,
            json: async () => ({ widget: { ...widget('w1', 'Coverage', 0), ...(JSON.parse(String(init.body)) as object) } }),
        }));
        (globalThis as { fetch?: unknown }).fetch = fetchMock;
        try {
            render(<PortfolioDashboard initialWidgets={[widget('w1', 'Coverage', 0), widget('w2', 'Risks', 6)] as never} data={data} canEdit canManageTenants />);
            await user.click(screen.getByRole('button', { name: 'Edit dashboard' }));
            (await screen.findByRole('button', { name: 'Move or resize Coverage' })).focus();
            await user.keyboard(' {ArrowRight}{ArrowRight}{Shift>}{ArrowDown}{/Shift}');
            expect(fetchMock).not.toHaveBeenCalled();
            await user.keyboard(' ');
            await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
            await act(async () => undefined);
            const [url, init] = fetchMock.mock.calls[0]!;
            expect([url, init.method, JSON.parse(String(init.body))]).toEqual([
                '/api/org/acme-org/dashboard/widgets/w1',
                'PATCH',
                { position: { x: 2, y: 0 }, size: { w: 3, h: 3 } },
            ]);
            expect(screen.getByRole('button', { name: 'Move or resize Coverage' })).toHaveFocus();
        } finally {
            delete (globalThis as { fetch?: unknown }).fetch;
        }
    });
});
