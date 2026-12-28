/** @jest-environment jsdom */

/**
 * The PM module's public pages (Islestone module 8.4e), drawn: the page of an address, with
 * the reader mocked, so that what is tested is what somebody outside sees of an answer.
 *
 *   - A roadmap and a page in both languages, whole, with no axe violation and no word of
 *     the catalogue missing; dates as the workspace's language writes them.
 *   - Nothing on them runs, posts or leads into the product; a picture is asked by the
 *     link's own address; a link out says nothing of where it was.
 *   - Two addresses that open nothing are the same 404 with the same title, which is none.
 */
import { render, screen, within } from '@testing-library/react';
import { axe } from 'jest-axe';

jest.mock('@/app-layer/usecases/pm/public-link-read', () => ({ openPublicLink: jest.fn() }));
jest.mock('@/components/pm/pages/editor/page-text.css', () => ({}));
let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl/server', () => ({
    getTranslations: async (ns: string) => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale).useTranslations(ns),
}));

import type { PublicBlock, PublicInline, PublicView } from '@/app-layer/domain/pm/public-view';
import { openPublicLink } from '@/app-layer/usecases/pm/public-link-read';
import PublicLinkNotFound from '@/app/pm-share/[token]/not-found';
import PublicLinkPage, { generateMetadata } from '@/app/pm-share/[token]/page';
import PublicLinkLayout from '@/app/pm-share/layout';

const TOKEN = 'k'.repeat(43);
const REF = 'r'.repeat(22);
const NOT_FOUND = expect.objectContaining({ digest: 'NEXT_HTTP_ERROR_FALLBACK;404' });
const params = Promise.resolve({ token: TOKEN });
const answer = (locale: 'en' | 'bg', view: PublicView | null) => (openPublicLink as jest.Mock).mockResolvedValue(view && { locale, view });
/** The page as a browser gets it, in its layout. */
async function open(locale: 'en' | 'bg', view: PublicView) {
    answer(locale, view);
    return render(<PublicLinkLayout>{await PublicLinkPage({ params })}</PublicLinkLayout>);
}

const ROADMAP: PublicView = {
    shows: 'roadmap',
    name: 'Warehouse',
    planned: { start: '2027-03-01', end: '2027-05-31' },
    due: '2027-06-10',
    milestones: [
        { name: 'Foundations', due: '2027-03-20', state: 'done' },
        { name: 'Roof', due: '2027-04-20', state: 'started' },
        { name: 'Handover', due: null, state: 'planned' },
    ],
};
const words = (text: string): PublicInline => ({ is: 'text', text });
const line = (text: string): PublicBlock => ({ is: 'paragraph', content: [words(text)] });
const PAGE: PublicView = {
    shows: 'page',
    title: 'Safety on site',
    blocks: [
        { is: 'contents', headings: [{ level: 1, anchor: 'h-1', content: [words('Before work, with '), { is: 'reference', to: 'person' }] }] },
        { is: 'heading', level: 1, anchor: 'h-1', content: [words('Before work, with '), { is: 'reference', to: 'person' }] },
        {
            is: 'paragraph',
            content: [{ is: 'text', text: 'Read the norm', styles: ['bold', 'code'], href: 'https://standards.example.org/7' }, { is: 'break' }, { is: 'reference', to: 'workItem' }, { is: 'reference', to: 'page' }, { is: 'reference', to: 'address' }],
        },
        { is: 'list', ordered: true, start: 3, items: [[line('Helmet')], [line('Gloves'), { is: 'list', ordered: false, items: [[line('Two pairs')]] }]] },
        { is: 'quote', blocks: [line('Better late')] },
        { is: 'code', text: 'x = 1' },
        { is: 'rule' },
        { is: 'table', rows: [[{ header: true, colspan: 2, align: 'right', blocks: [line('Who')] }], [{ header: false, blocks: [line('Site')] }, { header: false, blocks: [line('Office')] }]] },
        { is: 'toggle', summary: [], blocks: [line('In the fold')] },
        { is: 'callout', tone: 'danger', blocks: [line('High voltage')] },
        { is: 'reference', to: 'workItem' },
        { is: 'picture', ref: REF, width: 640, height: 480 },
        { is: 'missingPicture' },
    ],
};
const EMPTY: PublicView = { shows: 'page', title: 'New', blocks: [{ is: 'paragraph', content: [] }] };

/** Nothing of a public page runs, sends, or leads into the product or away with an address. */
function assertHarmless(container: HTMLElement) {
    expect(container.querySelectorAll('script, form, button, input, iframe, object, embed, [onclick]')).toHaveLength(0);
    for (const a of container.querySelectorAll('a')) {
        const href = a.getAttribute('href')!;
        if (href.startsWith('#')) continue;
        expect(href).toMatch(/^https:\/\/standards\.example\.org\//);
        expect(a).toHaveAttribute('rel', 'noopener noreferrer nofollow');
        expect(a).toHaveAttribute('referrerpolicy', 'no-referrer');
    }
    for (const img of container.querySelectorAll('img')) expect(img.getAttribute('src')).toBe(`/api/pm-share/${TOKEN}/pictures/${REF}`);
}
const CATALOGUE_KEY = /modules\.pm\.|publicLinks|\b(?:reference|state)\.\w/;

describe.each(['en', 'bg'] as const)('a public link in a workspace whose language is %s', (locale) => {
    it('draws a roadmap: its dates, its milestones with where each stands, and nothing to press', async () => {
        const { container } = await open(locale, ROADMAP);
        expect(screen.getByRole('heading', { level: 1, name: 'Warehouse' })).toBeInTheDocument();
        const rows = within(screen.getByRole('region', { name: locale === 'en' ? 'Milestones' : 'Етапи' })).getAllByRole('listitem');
        const STATES = locale === 'en' ? ['Done', 'Started', 'Planned'] : ['Завършен', 'Започнат', 'Планиран'];
        expect(rows.map((r) => [ROADMAP.shows === 'roadmap' && ROADMAP.milestones.find((m) => r.textContent!.includes(m.name))?.name, STATES.find((s) => r.textContent!.includes(s))])).toEqual([['Foundations', STATES[0]], ['Roof', STATES[1]], ['Handover', STATES[2]]]);
        expect(rows[2]).toHaveTextContent(locale === 'en' ? 'No date' : 'Без дата');
        expect(container.querySelector('time')).toHaveAttribute('datetime', '2027-03-20');
        expect(container.querySelector('[lang]')).toHaveAttribute('lang', locale);
        expect(container.textContent).not.toMatch(CATALOGUE_KEY);
        assertHarmless(container);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('draws a page: every block, and a plain word for what points out of it', async () => {
        const { container } = await open(locale, PAGE);
        expect(screen.getByRole('heading', { level: 1, name: 'Safety on site' })).toBeInTheDocument();
        const contents = screen.getByRole('navigation');
        const person = locale === 'en' ? 'a person' : 'човек';
        expect(within(contents).getAllByRole('link').map((a) => [a.getAttribute('href'), a.textContent])).toEqual([['#h-1', `Before work, with ${person}`]]);
        expect(container.querySelector('#h-1')).toHaveTextContent(`Before work, with ${person}`);
        expect(screen.getByRole('link', { name: 'Read the norm' }).querySelector('strong')).toHaveTextContent('Read the norm');
        expect(container.querySelector('ol')).toHaveAttribute('start', '3');
        expect(screen.getByRole('region')).toHaveAttribute('tabindex', '0');
        expect(container.querySelector('th')).toHaveAttribute('colspan', '2');
        expect(container.querySelector('summary')).toHaveTextContent(locale === 'en' ? 'More' : 'Още');
        expect(container.querySelector('img')).toHaveAttribute('width', '640');
        expect(container.textContent).not.toMatch(CATALOGUE_KEY);
        assertHarmless(container);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('numbers the tables of a page, so that the boxes they scroll in are told apart (#6907)', async () => {
        const table = (text: string): PublicBlock => ({ is: 'table', rows: [[{ header: true, blocks: [line(text)] }]] });
        const { container } = await open(locale, { shows: 'page', title: 'Shifts', blocks: [table('Day'), { is: 'toggle', summary: [words('Winter')], blocks: [table('Night')] }] });
        expect([...container.querySelectorAll('[role="region"]')].map((r) => [r.getAttribute('aria-label'), r.textContent])).toEqual(locale === 'en' ? [['Table 1', 'Day'], ['Table 2', 'Night']] : [['Таблица 1', 'Day'], ['Таблица 2', 'Night']]);
        container.querySelector('details')!.open = true;
        expect(await axe(container)).toHaveNoViolations();
    });

    it('says of a page nobody wrote in, and of a roadmap with nothing on it, that there is nothing yet', async () => {
        const page = await open(locale, EMPTY);
        expect(page.container).toHaveTextContent(locale === 'en' ? 'There is nothing on this page yet.' : 'На тази страница още няма нищо.');
        page.unmount();
        const { container } = await open(locale, { shows: 'roadmap', name: 'New', planned: null, due: null, milestones: [] });
        expect(container).toHaveTextContent(locale === 'en' ? 'No planned dates yet' : 'Още няма планирани дати');
        expect(container).toHaveTextContent(locale === 'en' ? 'There are no milestones yet.' : 'Още няма етапи.');
        expect(await axe(container)).toHaveNoViolations();
    });

    it('says the same of every address that opens nothing, with no way into the product', async () => {
        mockLocale = locale;
        const { container } = render(<PublicLinkLayout>{await PublicLinkNotFound()}</PublicLinkLayout>);
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(locale === 'en' ? 'This link does not open anything' : 'Тази връзка не отваря нищо');
        expect(container.querySelectorAll('a, button')).toHaveLength(0);
        expect(await axe(container)).toHaveNoViolations();
    });
});

describe('an address', () => {
    it('is titled by what it shows, and never to be listed, followed or said to another site', async () => {
        answer('en', ROADMAP);
        expect(await generateMetadata({ params })).toEqual({ title: 'Warehouse', robots: { index: false, follow: false }, referrer: 'no-referrer' });
        answer('en', PAGE);
        expect(await generateMetadata({ params })).toEqual({ title: 'Safety on site', robots: { index: false, follow: false }, referrer: 'no-referrer' });
    });

    it('that opens nothing is a 404 whose title says nothing', async () => {
        answer('en', null);
        await expect(PublicLinkPage({ params })).rejects.toEqual(NOT_FOUND);
        expect(await generateMetadata({ params })).toEqual({ robots: { index: false, follow: false }, referrer: 'no-referrer' });
    });
});
