/**
 * Infleqt Audit 4UH (#6460): the evidence-request screens on a 360 px phone.
 *
 * jsdom lays nothing out, so this suite holds the parts the phone layout is
 * made of; the measured layout is `tests/e2e/mobile-audit-requests.spec.ts`.
 *
 *   - both lists' headers show one action and a "⋯" menu holding the import
 *     and the exports, each doing what its desktop button does;
 *   - on a phone card the request's title is text, so the card is one target;
 *   - a request page's tabs scroll under a cue and keep their ids;
 *   - the bell is an icon there, still named for a screen reader;
 *   - small stand-alone links and fold buttons have a thumb-sized hit area,
 *     and a long file name with no spaces can break, its icon beside it;
 *   - an audit's title over its requests is whole, not cut to one line;
 *   - a tag and the primary person carry no status icon.
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests',
    useSearchParams: () => new URLSearchParams(window.location.search),
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => jest.fn() }));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useCurrentUserId: () => 'auditor-1',
    useStoredEdition: () => 'AUDIT',
}));
const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: (key: string | null) => swr(key) }));
jest.mock('@/components/comments/LazyCommentThread', () => ({ LazyCommentThread: () => <div data-testid="thread" /> }));
jest.mock('@/lib/org-context-provider', () => ({ useOrgApiUrl: () => (path: string) => `/api/org/firm${path}` }));
let belowMd = false;
jest.mock('@/components/ui/table/use-is-below-md', () => ({ useIsBelowMd: () => belowMd }));

import { RequestsClient } from '@/app/t/[tenantSlug]/(app)/audits/requests/RequestsClient';
import { RequestDetailClient } from '@/app/t/[tenantSlug]/(app)/audits/requests/[requestId]/RequestDetailClient';
import { AuditRequestsPanel } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/AuditRequestsPanel';
import { RequestFormPage } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormPage';
import { RequestFormTemplates } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormTemplates';
import { documentCount } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/request-types';
import { RequestRelatedPanel } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestRelatedPanel';
import { ImportRequestsClient } from '@/app/t/[tenantSlug]/(app)/audits/requests/import/ImportRequestsClient';
import { FirmRequestFieldsCard } from '@/app/org/[orgSlug]/(app)/settings/FirmRequestFieldsCard';
import { ClientDashboard } from '@/components/client/ClientDashboard';
import { ClientRequestsClient } from '@/components/client/ClientRequestsClient';
import { MyDayContent } from '@/components/evidence-requests/MyDayPanel';
import { RequestItemList, type RequestItem } from '@/components/evidence-requests/RequestItemList';
import en from '../../messages/en.json';

const LIST = '/audits/evidence-requests';
const er = en.audits.evidenceRequests;
const LONG_NAME = 'bank_confirmation_letters_all_subsidiaries_FY2026_final_signed_version_2.pdf';

const ROW = {
    id: 'r-1',
    auditId: 'a-1',
    auditTitle: 'FY2026',
    number: 1,
    label: 'R-1',
    title: 'Bank letters',
    description: null,
    control: null,
    checklistItem: null,
    dueDate: null,
    overdue: false,
    status: 'SUBMITTED',
    requesters: [{ id: 'auditor-1', name: 'Ana', primary: true }],
    requestees: [{ id: 'client-1', name: 'Clara', primary: true }],
    evidence: [{ id: 'ev-1', title: LONG_NAME }],
    clientItems: [],
    templates: [{ id: 't-1', fileName: LONG_NAME, sizeBytes: 10, safety: 'AVAILABLE' }],
    firmFields: [],
    tags: [{ id: 'tag-1', key: 'cash', label: 'Cash' }],
    createdByUserId: 'auditor-1',
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    openedAt: '2026-12-01T09:00:00.000Z',
    // Sent by somebody who has since left the request.
    openedByUserId: 'auditor-0',
    submittedAt: '2026-12-02T09:00:00.000Z',
    submittedByUserId: 'client-1',
    responseNote: null,
    decidedAt: null,
    decidedByUserId: null,
    returnReason: null,
    cancelledAt: null,
    stampedBy: [{ id: 'auditor-1', name: 'Ana' }, { id: 'auditor-0', name: 'Petar' }, { id: 'client-1', name: 'Clara' }],
    notesVisible: true,
    actions: { edit: true, link: true, transitions: ['ACCEPT', 'RETURN', 'CANCEL'] },
};
const RELATED = {
    id: 'r-0',
    label: 'R-9',
    title: 'Bank letters 2025',
    status: 'ACCEPTED',
    dueDate: null,
    auditId: 'a-0',
    auditTitle: 'FY2025',
    linkedAt: '2026-12-01T09:00:00.000Z',
    linkedBy: { id: 'auditor-1', name: 'Ana' },
};
/** Whether the viewer may relate requests: the panel offers its picker only then. */
const related = { editable: false };

beforeEach(() => {
    belowMd = false;
    related.editable = false;
    window.localStorage.clear();
    window.history.replaceState(null, '', '/t/acme/audits/requests?audit=a-1');
    swr.mockReset();
    swr.mockImplementation((key: string | null) => {
        const answer = (data: unknown) => ({ data, isLoading: false, mutate: jest.fn() });
        if (key === LIST || key?.startsWith(`${LIST}?`)) return answer({ requests: [ROW], truncated: false });
        if (key === '/audits') return answer({ rows: [{ id: 'a-1', title: 'FY2026', status: 'IN_PROGRESS' }], truncated: false });
        if (key === `${LIST}/r-1`) return answer(ROW);
        if (key === `${LIST}/r-1/bell`) return answer({ state: 'DEFAULT', onRequest: true });
        if (key === `${LIST}/r-1/notes`) return answer({ notes: [], writable: true });
        if (key === `${LIST}/r-1/related`) return answer({ related: [RELATED], editable: related.editable, cap: 20 });
        return answer(undefined);
    });
    global.fetch = jest.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ requests: [{ ...ROW, askedOfMe: true }], truncated: false }),
    })) as unknown as typeof fetch;
});
afterEach(cleanup);

const byId = (id: string) => {
    const el = document.getElementById(id);
    expect(el).not.toBeNull();
    return el!;
};
/** Where a phone puts a header action: `primary`, `overflow` (the "⋯" menu), or null (it stays in the row). */
const placeOf = (id: string) => byId(id).closest('[data-page-action]')?.getAttribute('data-page-action') ?? null;
const openMenu = async () => {
    await act(async () => {
        fireEvent.click(within(screen.getByTestId('page-actions-more-slot')).getByRole('button'));
    });
    return screen.getByTestId('page-actions-menu');
};
/** A 44 px target on a touch screen: the element's own height, or its hit area's. */
const thumbSized = (el: Element) => /pointer-coarse:(after:)?min-h-11/.test(el.className);
const breaksAnywhere = (el: Element) => el.closest('.wrap-anywhere') !== null;
/** The name's own parent holds its icon and does not wrap between the two. */
const iconBeside = (name: Element) =>
    name.previousElementSibling?.tagName.toLowerCase() === 'svg' && !name.parentElement!.classList.contains('flex-wrap');

describe('the list headers', () => {
    it('the auditors’: Request in the row, the import and both exports in the menu', async () => {
        const clicked = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
        render(<RequestsClient tenantSlug="acme" startOnMine={false} mayImport />);
        expect(placeOf('evidence-requests-new')).toBe('primary');
        for (const id of ['import', 'export', 'export-xlsx']) expect(placeOf(`evidence-requests-${id}`)).toBe('overflow');

        const menu = await openMenu();
        expect(within(menu).getAllByRole('menuitem').map((i) => i.textContent)).toEqual([
            er.importCsv,
            er.exportCsv,
            en.evidenceRequestExport.label,
        ]);
        expect(within(menu).getByTestId('evidence-requests-import-menu-item')).toHaveAttribute('href', '/t/acme/audits/requests/import?audit=a-1');
        // The CSV is a file: the menu takes the desktop link's own download.
        await act(async () => {
            fireEvent.click(within(menu).getByTestId('evidence-requests-export-menu-item'));
        });
        expect(clicked.mock.instances[0]).toBe(byId('evidence-requests-export'));
        clicked.mockRestore();
    });

    it('a client user’s: the export in the menu, the email settings in the row', async () => {
        render(<ClientRequestsClient tenantSlug="acme" />);
        await screen.findByText('R-1 - Bank letters');
        expect(placeOf('client-requests-export-xlsx')).toBe('overflow');
        expect(placeOf('client-email-settings-open')).toBeNull();
        const menu = await openMenu();
        await act(async () => {
            fireEvent.click(within(menu).getByTestId('client-requests-export-xlsx-menu-item'));
        });
        expect(global.fetch).toHaveBeenCalledWith(expect.stringMatching(/^\/api\/t\/acme\/client\/requests\/export\?/));
    });
});

describe('a row', () => {
    it('is a link in the table and text on a phone card, which is then the one target', () => {
        const draw = () => render(<RequestsClient tenantSlug="acme" startOnMine={false} />);
        draw();
        expect(screen.getByRole('link', { name: 'R-1 - Bank letters' })).toHaveAttribute('href', '/t/acme/audits/requests/r-1');
        cleanup();
        belowMd = true;
        draw();
        expect(screen.getByText('R-1 - Bank letters')).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'R-1 - Bank letters' })).toBeNull();
    });
});

describe('an audit’s heading over its requests', () => {
    it('shows the whole title on a phone: two years of one audit differ only at its end', () => {
        render(<RequestsClient tenantSlug="acme" startOnMine={false} />);
        const heading = within(document.querySelector('[data-audit-group]') as HTMLElement).getByText('FY2026');
        expect(heading).toHaveClass('max-md:wrap-anywhere', 'md:truncate');
        expect(heading).not.toHaveClass('truncate');
    });
});

describe('the request page', () => {
    beforeEach(() => {
        render(<RequestDetailClient tenantSlug="acme" requestId="r-1" />);
    });

    it('scrolls its tabs under a cue, one tablist with its ids and arrow keys', () => {
        const tabs = screen.getByRole('tablist');
        expect(tabs.closest('[data-scroll-cue-strip]')).not.toBeNull();
        // The scroller clips what is outside it, and a tab's focus ring is 4px outside the tab.
        expect(tabs.closest('.overflow-x-auto')).toHaveClass('p-1');
        expect(within(tabs).getAllByRole('tab').map((t) => t.id)).toEqual(
            ['documents', 'discussion', 'history', 'related'].map((k) => `evidence-request-tab-${k}`),
        );
        fireEvent.keyDown(byId('evidence-request-tab-documents'), { key: 'ArrowRight' });
        expect(byId('evidence-request-tab-discussion')).toHaveAttribute('aria-selected', 'true');
    });

    it('names who sent the request in its history, also once they have left it', () => {
        fireEvent.click(byId('evidence-request-tab-history'));
        const sent = en.requestPage.stepBy.OPENED.replace('{name}', 'Petar');
        expect(screen.getByText(sent)).toBeInTheDocument();
    });

    it('leaves the bell its icon on a phone, still named', () => {
        const bell = screen.getByRole('button', { name: er.bell.buttonLabel.replace('{state}', er.bell.state.DEFAULT) });
        expect(within(bell).getByText(er.bell.state.DEFAULT)).toHaveClass('max-md:hidden');
    });

    it('gives its fold buttons and links a thumb-sized target, and lets a long file name break', () => {
        for (const name of [en.requestPage.description, er.notes.heading]) {
            expect([name, thumbSized(screen.getByRole('button', { name }))]).toEqual([name, true]);
        }
        const evidence = byId('evidence-request-evidence-ev-1');
        const template = screen.getByTestId('request-template-download');
        for (const link of [evidence, template]) {
            expect(link).toHaveTextContent(LONG_NAME);
            expect([thumbSized(link), breaksAnywhere(link)]).toEqual([true, true]);
        }
        // The icon and the name wrap as one, so the icon never stands alone on a line above it.
        expect(iconBeside(template)).toBe(true);
        // Two titles, one under the other, never share a tap: a row is as tall as its link's target.
        expect(evidence.closest('li')).toHaveClass('pointer-coarse:min-h-11');
    });

    it('marks a tag and the primary person in words, with no icon that reads as a status', () => {
        for (const id of ['evidence-request-tag-tag-1', 'evidence-request-requesters-auditor-1-primary']) {
            expect([id, byId(id).querySelector('svg')]).toEqual([id, null]);
        }
        cleanup();
        render(<RequestsClient tenantSlug="acme" startOnMine={false} />);
        expect(screen.getByText('Cash').parentElement!.querySelector('svg')).toBeNull();
    });
});

describe('the Documents tab’s count', () => {
    const item = (id: string, promotedEvidenceId: string | null) => ({ id, promotedEvidenceId }) as never;
    it('counts an accepted client file once, though both headings list it', () => {
        const evidence = [{ id: 'ev-1', title: 'a' }, { id: 'ev-2', title: 'b' }];
        expect(documentCount({ evidence, clientItems: [item('i-1', 'ev-2')], templates: [] })).toBe(2);
        // Not yet accepted, or its evidence since unlinked: it stands for itself.
        expect(documentCount({ evidence, clientItems: [item('i-1', null), item('i-2', 'ev-9')], templates: [{}] as never })).toBe(5);
        // Inflect Compliance's answer has neither key.
        expect(documentCount({ evidence })).toBe(2);
    });
});

describe('the links that stand on a line of their own', () => {
    it('in the audit pane and the related requests', () => {
        render(<AuditRequestsPanel tenantSlug="acme" auditId="a-1" readOnly mayDoFieldwork />);
        render(<RequestRelatedPanel tenantSlug="acme" requestId="r-1" />);
        for (const id of ['audit-evidence-requests-all', 'audit-evidence-request-link-r-1', 'evidence-request-related-r-0']) {
            expect([id, thumbSized(byId(id))]).toEqual([id, true]);
        }
    });

    it('in My Day, the client’s dashboard and the import', () => {
        const waiting = { id: 'r-1', label: 'R-1', title: LONG_NAME, auditTitle: 'FY2026', status: 'OPEN', due: '2026-12-22', workingDays: 0 };
        const none = { count: 0, items: [] };
        render(
            <MyDayContent
                idPrefix="evidence-requests"
                myDay={{ today: '2026-12-22', timeZone: 'Europe/Sofia', horizonDays: 7, overdue: none, dueToday: { count: 1, items: [waiting] }, upcoming: none, toDecide: null }}
                hrefOf={(id) => `/my-day/${id}`}
            />,
        );
        const returned = { count: 1, items: [{ id: 'r-1', label: 'R-1', title: LONG_NAME, auditTitle: 'FY2026', dueDate: null, overdue: false }] };
        const figures = { waiting: 1, overdue: 0, withAuditor: 0, accepted: 0, returned, upcoming: { count: 0, days: 14, items: [] } };
        render(<ClientDashboard tenantSlug="acme" data={{ view: 'COMPANY', canChooseView: true, figures }} />);
        for (const name of [`R-1 - ${LONG_NAME}`, `R-1 · ${LONG_NAME}`]) {
            const link = screen.getByRole('link', { name });
            expect([name, thumbSized(link), breaksAnywhere(link)]).toEqual([name, true, true]);
        }
        render(<ImportRequestsClient tenantSlug="acme" initialAuditId="" />);
        expect(thumbSized(byId('evidence-request-import-template'))).toBe(true);
    });

    it('and a picker shows the audit chosen whole: the form, the import and the related requests', () => {
        related.editable = true;
        render(<RequestFormPage tenantSlug="acme" />);
        render(<ImportRequestsClient tenantSlug="acme" initialAuditId="" />);
        render(<RequestRelatedPanel tenantSlug="acme" requestId="r-1" />);
        for (const id of ['evidence-requests-new-audit', 'evidence-request-import-audit', 'evidence-request-related-pick']) {
            const trigger = byId(id);
            expect([id, trigger.classList.contains('h-auto'), trigger.querySelector('.whitespace-normal.wrap-anywhere') !== null]).toEqual([id, true, true]);
        }
    });

    it('and the firm’s fields let a long name break and give a value its own line', () => {
        const field = { slot: 1 as const, fieldId: 'f-1', name: LONG_NAME, values: [{ id: 'v-1', label: LONG_NAME, retired: false }] };
        render(<FirmRequestFieldsCard initial={{ fields: [field], canManage: true }} />);
        expect(breaksAnywhere(byId('org-request-field-1-heading'))).toBe(true);
        fireEvent.click(byId('org-request-field-1-value-v-1-rename'));
        expect(screen.getAllByDisplayValue(LONG_NAME).some((input) => input.closest('.flex-1')?.classList.contains('max-md:basis-full'))).toBe(true);
    });

    it('and keep a template’s size after its name in the form, never in a column of its own', () => {
        render(
            <RequestFormTemplates
                existing={[{ id: 't-1', fileName: LONG_NAME, sizeBytes: 10, safety: 'AVAILABLE' }]}
                changes={{ removing: [], pending: [new File(['a'], `new_${LONG_NAME}`)] }}
                onChange={jest.fn()}
                pickerKey={0}
                onPicked={jest.fn()}
            />,
        );
        for (const note of ['10 B', en.requestTemplates.willAttach]) {
            const beside = screen.getByText(note);
            expect([note, breaksAnywhere(beside.parentElement!)]).toEqual([note, true]);
            expect(beside.parentElement).toHaveTextContent(LONG_NAME);
            expect(beside).toHaveClass('whitespace-nowrap');
        }
    });

    it('and give a long item name the whole row, its buttons under it', () => {
        const item = {
            id: 'i-1',
            kind: 'FILE',
            title: LONG_NAME,
            url: null,
            fileName: LONG_NAME,
            sizeBytes: 10,
            addedBy: { id: 'client-1', name: 'Clara' },
            createdAt: '2026-12-01T09:00:00.000Z',
            accepted: false,
            canRemove: true,
        } as RequestItem;
        render(<RequestItemList idPrefix="items" items={[item]} downloadHref={() => '/f'} onRemove={jest.fn()} />);
        const link = screen.getByTestId('request-item-download');
        expect([thumbSized(link), breaksAnywhere(link)]).toEqual([true, true]);
        // Beside the buttons a phone would leave the name a sliver of the row.
        expect(link.closest('.flex-1')).toHaveClass('max-md:basis-full');
        // The icon and the name wrap as one, so the icon never stands alone on a line above it.
        expect(iconBeside(link)).toBe(true);
    });
});
