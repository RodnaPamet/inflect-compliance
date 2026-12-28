/**
 * Infleqt Audit 4UH (#6460, owner decision 168): the evidence-request screens
 * are both products', and My Day, notes, template files, tags, primary people,
 * release dates, the per-request bell and the Excel export are the audit
 * edition's only.
 *
 * One suite over the four surfaces (list, page, form, audit pane), each drawn
 * in both editions:
 *
 *   - in Inflect Compliance none of the eight is offered, even by an answer
 *     that still carries their data, and no request is sent to an address the
 *     server would refuse; the rest of the screen is unchanged;
 *   - in the audit edition each is still there, so the first half cannot pass
 *     by hiding them from everybody;
 *   - an answer with the keys left out draws the same screen without failing.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests',
    useSearchParams: () => new URLSearchParams(window.location.search),
}));
jest.mock('@/lib/nav/use-guarded-push', () => ({ useGuardedPush: () => jest.fn() }));
let edition: string | undefined;
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useCurrentUserId: () => 'auditor-1',
    useStoredEdition: () => edition,
}));
const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: (key: string | null) => swr(key) }));
jest.mock('@/components/comments/LazyCommentThread', () => ({ LazyCommentThread: () => <div data-testid="thread" /> }));
// The people pickers read the roster; here each is a named placeholder.
jest.mock('@/components/ui/user-combobox', () => ({ UserCombobox: (props: { id: string }) => <div data-testid={props.id} /> }));

import { RequestsClient } from '@/app/t/[tenantSlug]/(app)/audits/requests/RequestsClient';
import { RequestDetailClient } from '@/app/t/[tenantSlug]/(app)/audits/requests/[requestId]/RequestDetailClient';
import { RequestFormPage } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormPage';
import { AuditRequestsPanel } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/AuditRequestsPanel';
import type { MyDay } from '@/app-layer/usecases/evidence-request-my-day';
import en from '../../messages/en.json';

const LIST = '/audits/evidence-requests';
const er = en.audits.evidenceRequests;

/** What both products' answers carry. */
const PLAIN = {
    id: 'r-1',
    auditId: 'a-1',
    auditTitle: 'FY2026',
    number: 1,
    label: 'R-1',
    title: 'Bank letters',
    description: 'Every account',
    control: null,
    checklistItem: null,
    dueDate: null,
    overdue: false,
    status: 'DRAFT',
    requesters: [
        { id: 'auditor-1', name: 'Ana Auditor' },
        { id: 'auditor-2', name: 'Boris Auditor' },
    ],
    requestees: [
        { id: 'client-1', name: 'Clara Client' },
        { id: 'client-2', name: 'Dimitar Client' },
    ],
    evidence: [],
    clientItems: [],
    firmFields: [],
    createdByUserId: 'auditor-1',
    createdAt: '2026-12-01T09:00:00.000Z',
    updatedAt: '2026-12-01T09:00:00.000Z',
    openedAt: null,
    submittedAt: null,
    submittedByUserId: null,
    responseNote: null,
    decidedAt: null,
    decidedByUserId: null,
    returnReason: null,
    cancelledAt: null,
    actions: { edit: true, link: true, transitions: ['OPEN', 'CANCEL'] },
};
const marked = (side: typeof PLAIN.requesters) => side.map((p, i) => ({ ...p, primary: i === 1 }));
/** The same request with everything the audit edition keeps on it. */
const FULL = {
    ...PLAIN,
    requesters: marked(PLAIN.requesters),
    requestees: marked(PLAIN.requestees),
    templates: [{ id: 't-1', fileName: 'blank.xlsx', sizeBytes: 10, safety: 'AVAILABLE' }],
    tags: [{ id: 'tag-1', key: 'cash', label: 'Cash' }],
    tagsEditable: true,
    auditClosed: false,
    noteCount: 3,
    notesVisible: true,
    release: { on: '2027-03-15', notifyByEmail: true, scheduledBy: { id: 'auditor-1', name: 'Ana Auditor' }, scheduledAt: '2026-12-01T09:00:00.000Z' },
    releaseFailure: null,
    clientRestrictions: { set: { visibility: true, downloads: false, colleagues: false }, editable: true },
};

const MY_DAY: MyDay = {
    today: '2026-12-22',
    horizonDays: 7,
    timeZone: 'Europe/Sofia',
    overdue: { count: 0, items: [] },
    dueToday: { count: 0, items: [] },
    upcoming: { count: 0, items: [] },
    toDecide: null,
} as unknown as MyDay;

let request: Record<string, unknown>;
const keysAsked = () => [...new Set(swr.mock.calls.map(([k]) => k as string | null).filter((k): k is string => !!k))];
/** The addresses decision 168 keeps to the audit edition. */
const gatedKeys = () => keysAsked().filter((k) => /\/(bell|notes|tags|templates|related|firm-fields|my-day)(\/|$)/.test(k));

let fetchMock: jest.Mock;
beforeEach(() => {
    swr.mockReset();
    window.localStorage.clear();
    window.history.replaceState(null, '', '/t/acme/audits/requests');
    edition = undefined;
    request = FULL;
    swr.mockImplementation((key: string | null) => {
        const answer = (data: unknown) => ({ data, isLoading: false, mutate: jest.fn() });
        if (key === LIST || key?.startsWith(`${LIST}?`)) return answer({ requests: [request], truncated: false });
        if (key === `${LIST}/r-1`) return answer(request);
        if (key === `${LIST}/r-1/bell`) return answer({ state: 'DEFAULT', onRequest: true });
        if (key === `${LIST}/r-1/notes`) return answer({ notes: [], writable: true });
        if (key === `${LIST}/r-1/related`) return answer({ related: [], editable: false, cap: 20 });
        if (key === '/audits') return answer([{ id: 'a-1', title: 'FY2026', status: 'PLANNED', createdAt: '2026-01-01T00:00:00Z' }]);
        if (key === '/audits/a-1') return answer({ id: 'a-1', title: 'FY2026', checklist: [] });
        return answer(undefined);
    });
    fetchMock = jest.fn(async () => ({ ok: true, json: async () => request }));
    global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(cleanup);

const byId = (id: string) => document.getElementById(id);
const headers = () => screen.getAllByRole('columnheader').map((h) => h.textContent ?? '');

/** Inflect Compliance as the server answers it now, and as an answer that still carries the parts. */
const COMPLIANCE_ANSWERS: Array<[string, () => void]> = [
    ['with the parts left out', () => { request = PLAIN; }],
    ['with the parts still in the answer', () => { request = FULL; }],
];

describe('the list', () => {
    const draw = () => render(<RequestsClient tenantSlug="acme" startOnMine={false} mayImport myDay={MY_DAY} />);

    it.each(COMPLIANCE_ANSWERS)('offers none of them in Inflect Compliance, %s', (_name, arrange) => {
        arrange();
        // A filter only the audit edition has, in an old link: it must not narrow a list that cannot show it.
        window.history.replaceState(null, '', '/t/acme/audits/requests?tag=cash&owner=auditor-9&audit=a-1');
        draw();
        expect(byId('evidence-requests-my-day-summary')).toBeNull();
        expect(screen.queryByTestId('evidence-requests-my-day')).toBeNull();
        expect(byId('evidence-requests-export-xlsx')).toBeNull();
        expect(headers()).not.toContain(er.tags.column);
        expect(headers()).not.toContain(er.primary.ownerColumn);
        expect(document.querySelector('[data-note-count]')).toBeNull();
        expect(screen.queryByTestId('evidence-request-releases-on')).toBeNull();
        // No row is chosen for a release date, so no selection is offered at all.
        expect(screen.queryByRole('checkbox')).toBeNull();
        expect(gatedKeys()).toEqual([]);
        // What both products share stays: the row, asking, the CSV both ways.
        expect(screen.getByText('R-1 - Bank letters')).toBeTruthy();
        expect(byId('evidence-requests-new')).not.toBeNull();
        expect(byId('evidence-requests-import')).not.toBeNull();
        expect(byId('evidence-requests-export')?.getAttribute('href')).toBe('/api/t/acme/audits/evidence-requests/export?auditId=a-1');
        expect(headers()).toContain(er.colRequestees);
    });

    it('names no tag and no primary person in its filters in Inflect Compliance', () => {
        const defs = jest.spyOn(jest.requireActual('@/app/t/[tenantSlug]/(app)/audits/requests/filter-defs'), 'buildRequestFilters');
        draw();
        const keys = () => (defs.mock.results.at(-1)?.value as Array<{ key: string }>).map((f) => f.key);
        expect(keys()).toEqual(['audit', 'status', 'overdue']);
        cleanup();
        edition = 'AUDIT';
        draw();
        expect(keys()).toEqual(['audit', 'status', 'overdue', 'tag', 'owner', 'requestee']);
        defs.mockRestore();
    });

    it('offers each of them in the audit edition', () => {
        edition = 'AUDIT';
        draw();
        expect(byId('evidence-requests-my-day-summary')).not.toBeNull();
        expect(byId('evidence-requests-export-xlsx')).not.toBeNull();
        expect(headers()).toEqual(expect.arrayContaining([er.tags.column, er.primary.ownerColumn]));
        expect(document.querySelector('[data-note-count="3"]')).not.toBeNull();
        expect(screen.getByTestId('evidence-request-releases-on')).toBeTruthy();
        expect(screen.getAllByRole('checkbox').length).toBeGreaterThan(0);
    });
});

describe('the request page', () => {
    const draw = () => render(<RequestDetailClient tenantSlug="acme" requestId="r-1" />);
    const openMore = () => fireEvent.click(screen.getByTestId('action-cluster-more'));

    it.each(COMPLIANCE_ANSWERS)('offers none of them in Inflect Compliance, %s', (_name, arrange) => {
        arrange();
        draw();
        expect(byId('evidence-request-bell')).toBeNull();
        expect(byId('evidence-request-fact-release')).toBeNull();
        expect(byId('evidence-request-fact-tags')).toBeNull();
        expect(byId('evidence-request-fact-restrictions')).toBeNull();
        expect(screen.queryByTestId('evidence-request-notes')).toBeNull();
        expect(byId('evidence-request-templates')).toBeNull();
        expect(byId('evidence-request-tab-related')).toBeNull();
        // The people are named, none of them marked or movable, in the order the answer gives.
        const people = byId('evidence-request-requesters')!;
        expect([...people.children].map((li) => li.textContent)).toEqual(['Ana Auditor', 'Boris Auditor']);
        expect(within(people).queryByRole('button')).toBeNull();
        // The template file is not counted with the documents.
        expect(byId('evidence-request-tab-documents')?.textContent).toMatch(/0$/);
        openMore();
        expect(byId('evidence-request-edit')).not.toBeNull();
        expect(byId('evidence-request-release')).toBeNull();
        expect(byId('evidence-request-release-clear')).toBeNull();
        expect(gatedKeys()).toEqual([]);
        // What both products share stays.
        expect(byId('evidence-request-open')).not.toBeNull();
        expect(byId('evidence-request-evidence')).not.toBeNull();
        expect(byId('evidence-request-tab-discussion')).not.toBeNull();
        expect(byId('evidence-request-tab-history')).not.toBeNull();
    });

    it('leaves no empty action row where a reader is offered nothing', () => {
        request = { ...PLAIN, status: 'ACCEPTED', actions: { edit: false, link: false, transitions: [] } };
        draw();
        expect(screen.queryByTestId('page-header-actions')).toBeNull();
    });

    it('offers each of them in the audit edition', () => {
        edition = 'AUDIT';
        draw();
        expect(byId('evidence-request-bell')).not.toBeNull();
        for (const fact of ['release', 'tags', 'restrictions']) expect(byId(`evidence-request-fact-${fact}`)).not.toBeNull();
        expect(screen.getByTestId('evidence-request-notes')).toBeTruthy();
        expect(byId('evidence-request-templates')).not.toBeNull();
        expect(byId('evidence-request-requesters-auditor-2-primary')).not.toBeNull();
        expect(byId('evidence-request-requesters-auditor-1-make-primary')).not.toBeNull();
        openMore();
        expect(byId('evidence-request-release')).not.toBeNull();
        expect(byId('evidence-request-release-clear')).not.toBeNull();
    });

    it('names every element once', () => {
        edition = 'AUDIT';
        draw();
        openMore();
        const ids = [...document.querySelectorAll('[id]')].map((el) => el.id);
        expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
    });
});

describe('importing a client’s file from its request (6b)', () => {
    const item = { id: 'i-1', kind: 'FILE', title: 'sales.csv', sizeBytes: 10, safety: 'AVAILABLE', promotedEvidenceId: 'e-1', addedBy: { id: 'client-1', name: 'Clara Client' }, addedAt: '2026-12-02T09:00:00.000Z' };
    const others = [{ ...item, id: 'i-link', kind: 'LINK', url: 'https://example.com' }, { ...item, id: 'i-late', promotedEvidenceId: null }, { ...item, id: 'i-gone', fileDeletedAt: '2026-12-03T09:00:00.000Z' }];
    const draw = (mayImportData: boolean, status = 'ACCEPTED', auditClosed = false) => {
        request = { ...PLAIN, status, auditClosed, clientItems: [item, ...others], actions: { edit: false, link: false, transitions: [] } };
        render(<RequestDetailClient tenantSlug="acme" requestId="r-1" mayImportData={mayImportData} />);
        return [...document.querySelectorAll('[id^="evidence-request-import-"]')].map((el) => el.getAttribute('href'));
    };

    it('is offered beside each accepted file, in the audit edition, to whoever may', () => {
        edition = 'AUDIT';
        expect(draw(true)).toEqual(['/t/acme/audits/datasets/new?item=i-1']);
        cleanup();
        expect(draw(false)).toEqual([]);
        cleanup();
        expect(draw(true, 'SUBMITTED')).toEqual([]);
        cleanup();
        // Of a completed audit nothing is imported, so no button leads to a refusal.
        expect(draw(true, 'ACCEPTED', true)).toEqual([]);
        cleanup();
        edition = undefined;
        expect(draw(true)).toEqual([]);
    });
});

describe('the form', () => {
    const SECTIONS = ['templates', 'tags', 'release', 'restrictions'];
    const section = (name: string) => screen.queryByTestId(`evidence-request-form-${name}`);
    const title = () => byId('evidence-request-title') as HTMLInputElement;
    const sent = () => JSON.parse(fetchMock.mock.calls.find(([, init]) => init?.body)![1].body as string) as Record<string, unknown>;
    const press = async (id: string) =>
        act(async () => {
            fireEvent.click(byId(id)!);
        });

    it('a new request shows and sends none of them in Inflect Compliance', async () => {
        render(<RequestFormPage tenantSlug="acme" initialAuditId="a-1" />);
        for (const name of SECTIONS) expect(section(name)).toBeNull();
        expect(gatedKeys()).toEqual([]);
        fireEvent.change(title(), { target: { value: 'Payroll' } });
        await press('evidence-request-save-draft');
        // The creator is the first requester: with primaries offered, the form names them.
        expect(Object.keys(sent()).filter((k) => /primary|tags|release|restrictions|templates/.test(k))).toEqual([]);
        expect(sent()).toMatchObject({ auditId: 'a-1', title: 'Payroll', open: false });
    });

    it.each(COMPLIANCE_ANSWERS)('an edit shows none of them and sends only what changed in Inflect Compliance, %s', async (_name, arrange) => {
        arrange();
        render(<RequestFormPage tenantSlug="acme" requestId="r-1" />);
        await waitFor(() => expect(title().value).toBe('Bank letters'));
        for (const name of SECTIONS) expect(section(name)).toBeNull();
        expect(screen.queryByTestId('evidence-request-primary-requester')).toBeNull();
        expect(screen.queryByTestId('evidence-request-primary-requestee')).toBeNull();
        expect(gatedKeys()).toEqual([]);
        fireEvent.change(title(), { target: { value: 'Bank letters 2026' } });
        await press('evidence-request-save');
        // A stored release date is neither shown nor cleared.
        expect(sent()).toEqual({ title: 'Bank letters 2026', expectedUpdatedAt: PLAIN.updatedAt });
    });

    it('shows each of them in the audit edition', async () => {
        edition = 'AUDIT';
        render(<RequestFormPage tenantSlug="acme" initialAuditId="a-1" />);
        for (const name of SECTIONS) expect(section(name)).not.toBeNull();
        cleanup();
        render(<RequestFormPage tenantSlug="acme" requestId="r-1" />);
        await waitFor(() => expect(title().value).toBe('Bank letters'));
        // An edited request's tags are changed on its page.
        for (const name of ['templates', 'release', 'restrictions']) expect(section(name)).not.toBeNull();
        expect(screen.getByTestId('evidence-request-primary-requester')).toBeTruthy();
        expect(screen.getByTestId('evidence-request-primary-requestee')).toBeTruthy();
    });
});

describe('the audit pane', () => {
    const draw = () => render(<AuditRequestsPanel tenantSlug="acme" auditId="a-1" readOnly={false} mayDoFieldwork />);

    it('offers copy-forward and find-and-replace in the audit edition only, and asks for nothing gated', () => {
        draw();
        expect(byId('audit-evidence-request-link-r-1')?.textContent).toBe('R-1 · Bank letters');
        expect(byId('new-audit-evidence-request-btn')).not.toBeNull();
        expect(byId('copy-forward-evidence-requests-btn')).toBeNull();
        expect(byId('find-replace-evidence-requests-btn')).toBeNull();
        expect(gatedKeys()).toEqual([]);
        cleanup();
        edition = 'AUDIT';
        draw();
        expect(byId('copy-forward-evidence-requests-btn')).not.toBeNull();
        expect(byId('find-replace-evidence-requests-btn')).not.toBeNull();
    });
});
