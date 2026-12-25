/**
 * A PM page's print view (Islestone module A27c): its title, when it was last
 * saved and its text with every toggle open; "Print" asks the browser, and is
 * not itself printed; an empty page says so; no axe violations. A stored
 * document no store path wrote is drawn with nothing in it that runs (HJ).
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { axe } from 'jest-axe';
import * as React from 'react';
import { SWRConfig } from 'swr';

jest.mock('next/dynamic', () => (load: () => Promise<{ default: React.ComponentType }>) => {
    const Lazy = React.lazy(load);
    return function Dynamic(props: Record<string, unknown>) {
        return (
            <React.Suspense fallback={null}>
                <Lazy {...props} />
            </React.Suspense>
        );
    };
});
jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/pm/pages/pg-1/print',
    useParams: () => ({ tenantSlug: 'acme' }),
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => {
    const at = (base: string) => (path: string) => `${base}${path}`;
    const href = at('/t/acme');
    const api = at('/api/t/acme');
    return { ...jest.requireActual('@/lib/tenant-context-provider'), useTenantHref: () => href, useTenantApiUrl: () => api };
});
jest.mock('@/lib/api-client', () => ({ ...jest.requireActual('@/lib/api-client'), apiGet: async (url: string) => (/\/attachments/.test(url) ? { attachments: [], embedded: [] } : []) }));

import { PagePrintView } from '@/components/pm/pages/print/PagePrintView';

import { HOSTILE_PAGE_DOCUMENT } from '../fixtures/pm-hostile-document';

const text = (value: string) => ({ type: 'paragraph', content: [{ type: 'text', text: value }] });
const toggle = (summary: string, ...content: unknown[]) => ({
    type: 'details',
    content: [{ type: 'detailsSummary', content: [{ type: 'text', text: summary }] }, { type: 'detailsContent', content }],
});
const show = (content: Record<string, unknown> | null) =>
    render(
        <SWRConfig value={{ provider: () => new Map() }}>
            <PagePrintView page={{ id: 'pg-1', title: 'Launch plan', content, contentUpdatedAt: content && '2027-01-10T10:00:00.000Z', electrical: null }} />
        </SWRConfig>,
    );

beforeAll(() => {
    Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect = () => new DOMRect();
});

it('shows the text with every toggle open, one inside another too, and prints when asked', async () => {
    const { container } = show({ type: 'doc', content: [text('The plan'), toggle('More', text('The detail'), toggle('Deeper', text('The last word')))] });
    const drawn = await screen.findByRole('document', { name: 'Launch plan' });
    expect(screen.getByRole('heading', { level: 1, name: 'Launch plan' })).toBeInTheDocument();
    expect(screen.getByText(/^Last saved /)).toBeInTheDocument();
    expect(drawn).toHaveTextContent('The planMoreThe detailDeeperThe last word');
    expect(drawn.querySelectorAll('[data-type="detailsContent"]')).toHaveLength(2);
    expect(drawn.querySelectorAll('[hidden]')).toHaveLength(0);
    expect(await axe(container)).toHaveNoViolations();

    const print = jest.spyOn(window, 'print').mockImplementation(() => undefined);
    const button = screen.getByRole('button', { name: 'Print' });
    expect(button).toHaveClass('no-print');
    fireEvent.click(button);
    expect(print).toHaveBeenCalledTimes(1);
});

it('says a page is empty', () => {
    show(null);
    expect(screen.getByText('This page is empty')).toBeInTheDocument();
    expect(screen.queryByText(/^Last saved /)).toBeNull();
});

it('draws a stored document no store path wrote with its words and nothing that runs', async () => {
    show(HOSTILE_PAGE_DOCUMENT);
    const drawn = await screen.findByRole('document', { name: 'Launch plan' });
    expect(drawn).toHaveTextContent('js link data link vb link');
    expect(drawn).toHaveTextContent('<img src=x onerror=alert(3)>');
    expect(drawn).not.toHaveTextContent('evil body()');
    expect(drawn.querySelectorAll('script, iframe, object, embed, [src*="evil.test"]')).toHaveLength(0);
    const handlers = [...drawn.querySelectorAll('*')].flatMap((el) => el.getAttributeNames().filter((name) => name.startsWith('on')));
    const addresses = [...drawn.querySelectorAll('[href]')].map((el) => el.getAttribute('href')).filter(Boolean);
    expect([handlers, addresses]).toEqual([[], []]);
});
