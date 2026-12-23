/**
 * Infleqt Audit 4Uj (#6453) — a release date on the screens (owner decisions
 * 136-142).
 *
 *   - the request's actions offer "Schedule release" exactly where the server
 *     offers opening the draft, "Change" once it is scheduled, and "Take
 *     release date off" to whoever may edit it; each posts to …/release;
 *   - the dialog sends the chosen day and email choice, and schedules nothing
 *     without a day;
 *   - the form sends a new draft's day, and an edited draft's only when it
 *     changed, so saving something else leaves the schedule alone;
 *   - the list's batch act hands over only the rows chosen in one audit's
 *     table.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const walk = (root: unknown, path: string): unknown =>
        path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), root);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    return {
        useTranslations: (ns: string) => {
            const hit = cache.get(ns);
            if (hit) return hit;
            const t = (key: string, params?: Record<string, unknown>) => {
                let v = walk(walk(en, ns), key);
                if (typeof v !== 'string') return key;
                if (params) {
                    v = (v as string).replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_m, p, one, other) =>
                        (Number(params[p]) === 1 ? one : other).replace(/#/g, String(params[p])),
                    );
                    for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
                }
                return v as string;
            };
            cache.set(ns, t);
            return t;
        },
        useLocale: () => 'en',
    };
});
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useCurrentUserId: () => 'auditor-1',
    // Release dates are the audit edition's only (decision 168).
    useStoredEdition: () => 'AUDIT',
}));
const toast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => toast }));
jest.mock('@inflect/ui/components/ui/hooks/use-media-query', () => ({
    useMediaQuery: () => ({ device: 'desktop', width: 1024, height: 768, isMobile: false, isDesktop: true }),
}));
// The calendar as a button that picks 15 March 2027 (its UTC midnight, as the picker hands it over).
jest.mock('@/components/ui/date-picker', () => ({
    DatePicker: (props: { id: string; onChange: (d: Date | null) => void }) => (
        <button type="button" data-testid={props.id} onClick={() => props.onChange(new Date(Date.UTC(2027, 2, 15)))} />
    ),
}));

import { RequestActions } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestActions';
import { releaseBody } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestFormPage';
import { RequestGroups } from '@/components/evidence-requests/RequestGroups';
import type { EvidenceRequestRow } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/request-types';
import en from '../../messages/en.json';

const m = en.audits.evidenceRequests.release;

function row(over: Partial<EvidenceRequestRow> = {}): EvidenceRequestRow {
    return {
        id: 'r-1',
        auditId: 'a-1',
        auditTitle: 'FY2026',
        number: 1,
        label: 'R-1',
        title: 'Leaver list',
        description: null,
        control: null,
        checklistItem: null,
        dueDate: null,
        overdue: false,
        status: 'DRAFT',
        requesters: [{ id: 'auditor-1', name: 'Ana' }],
        requestees: [{ id: 'client-1', name: 'Ben' }],
        evidence: [],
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
        actions: { edit: true, link: false, transitions: ['OPEN', 'CANCEL'] },
        release: null,
        ...over,
    };
}

let fetchMock: jest.Mock;
beforeEach(() => {
    jest.clearAllMocks();
    fetchMock = jest.fn(async () => ({ ok: true, json: async () => ({ requests: [row()] }) }));
    (global as unknown as { fetch: unknown }).fetch = fetchMock;
});
afterEach(cleanup);

const more = () => fireEvent.click(screen.getByTestId('action-cluster-more'));

describe('the request’s actions', () => {
    it('offer "Schedule release" where the server offers opening, and schedule the chosen day and email', async () => {
        const onChanged = jest.fn();
        render(<RequestActions request={row()} onChanged={onChanged} onEdit={jest.fn()} />);
        more();
        expect(document.getElementById('evidence-request-release')?.textContent).toBe(m.scheduleAction);
        expect(document.getElementById('evidence-request-release-clear')).toBeNull();
        fireEvent.click(document.getElementById('evidence-request-release')!);

        // No day yet: nothing to schedule.
        const confirm = await waitFor(() => document.getElementById('evidence-request-release-confirm') as HTMLButtonElement);
        expect(confirm.disabled).toBe(true);
        fireEvent.click(screen.getByTestId('evidence-request-release-on'));
        fireEvent.click(document.getElementById('evidence-request-release-email-skip')!);
        expect(confirm.disabled).toBe(false);
        await act(async () => {
            fireEvent.click(confirm);
        });
        expect(fetchMock.mock.calls[0][0]).toBe('/api/t/acme/audits/evidence-requests/release');
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
            requestIds: ['r-1'],
            release: { on: '2027-03-15', notifyByEmail: false },
        });
        expect(onChanged).toHaveBeenCalled();
    });

    it('offer "Change" and "Take release date off" once scheduled; taking it off posts null', async () => {
        const scheduled = row({
            release: { on: '2027-03-15', notifyByEmail: true, scheduledBy: { id: 'auditor-1', name: 'Ana' }, scheduledAt: '2026-12-18T10:00:00.000Z' },
        });
        render(<RequestActions request={scheduled} onChanged={jest.fn()} onEdit={jest.fn()} />);
        more();
        expect(document.getElementById('evidence-request-release')?.textContent).toBe(m.change);
        await act(async () => {
            fireEvent.click(document.getElementById('evidence-request-release-clear')!);
        });
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ requestIds: ['r-1'], release: null });
    });

    it('keep cancelling last in the menu, after the release date (4UH)', () => {
        render(<RequestActions request={row()} onChanged={jest.fn()} onEdit={jest.fn()} />);
        more();
        expect(screen.getAllByRole('menuitem').map((el) => el.id)).toEqual([
            'evidence-request-edit',
            'evidence-request-release',
            'evidence-request-cancel',
        ]);
    });

    it('offer neither to somebody who may not open the draft', () => {
        render(
            <RequestActions
                request={row({ actions: { edit: false, link: false, transitions: [] } })}
                onChanged={jest.fn()}
            />,
        );
        expect(screen.queryByTestId('action-cluster-more')).toBeNull();
        expect(document.getElementById('evidence-request-release')).toBeNull();
    });
});

describe('the form’s release date', () => {
    const scheduled = { status: 'DRAFT', release: { on: '2027-03-15', notifyByEmail: true } };

    it('sends a new draft’s day, and nothing without one', () => {
        expect(releaseBody({ on: '2027-03-15', notifyByEmail: false }, null)).toEqual({
            release: { on: '2027-03-15', notifyByEmail: false },
        });
        expect(releaseBody({ on: null, notifyByEmail: true }, null)).toEqual({});
    });

    it('sends an edited draft’s release only when it changed', () => {
        expect(releaseBody({ on: '2027-03-15', notifyByEmail: true }, scheduled)).toEqual({});
        expect(releaseBody({ on: '2027-03-16', notifyByEmail: true }, scheduled)).toEqual({
            release: { on: '2027-03-16', notifyByEmail: true },
        });
        expect(releaseBody({ on: '2027-03-15', notifyByEmail: false }, scheduled)).toEqual({
            release: { on: '2027-03-15', notifyByEmail: false },
        });
        expect(releaseBody({ on: null, notifyByEmail: true }, scheduled)).toEqual({ release: null });
        expect(releaseBody({ on: null, notifyByEmail: true }, { status: 'DRAFT', release: null })).toEqual({});
    });

    it('never sends one for a request that is no longer a draft', () => {
        expect(releaseBody({ on: '2027-03-15', notifyByEmail: true }, { status: 'OPEN', release: null })).toEqual({});
    });
});

describe('the list’s batch act', () => {
    it('hands over the rows chosen in one audit’s table', () => {
        const onClick = jest.fn();
        const rows = [row({ id: 'r-1' }), row({ id: 'r-2', number: 2, label: 'R-2' })];
        render(
            <RequestGroups<EvidenceRequestRow>
                id="evidence-requests-table"
                groups={[{ auditId: 'a-1', auditTitle: 'FY2026', rows }]}
                columns={[{ id: 'title', header: 'Title', accessorFn: (r: EvidenceRequestRow) => r.title }]}
                rowHref={(r) => `/t/acme/audits/requests/${r.id}`}
                onNavigate={jest.fn()}
                loading={false}
                emptyState={null}
                resourceName={(plural) => (plural ? 'requests' : 'request')}
                batchActions={[{ label: m.scheduleAction, onClick: (chosen) => onClick(chosen.map((r) => r.original.id)) }]}
            />,
        );
        const boxes = screen.getAllByRole('checkbox');
        // The header's "select all", then one per row.
        fireEvent.click(boxes[boxes.length - 1]);
        fireEvent.click(screen.getByRole('button', { name: m.scheduleAction }));
        expect(onClick).toHaveBeenCalledWith(['r-2']);
    });

    it('offers no selection without a batch act', () => {
        render(
            <RequestGroups<EvidenceRequestRow>
                id="evidence-requests-table"
                groups={[{ auditId: 'a-1', auditTitle: 'FY2026', rows: [row()] }]}
                columns={[{ id: 'title', header: 'Title', accessorFn: (r: EvidenceRequestRow) => r.title }]}
                rowHref={(r) => `/t/acme/audits/requests/${r.id}`}
                onNavigate={jest.fn()}
                loading={false}
                emptyState={null}
                resourceName={(plural) => (plural ? 'requests' : 'request')}
            />,
        );
        expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    });
});
