/**
 * The evidence-gap panel on a page left open, through the REAL `useTenantSWR`
 * (it keeps earlier data while it asks again) and both catalogues.
 *
 *   - The switch turned off while the page is open empties the panel at the
 *     next refresh, and turned on again brings it back.
 *   - Access taken away, or a server that fails, leaves what was shown on screen
 *     under the date it was assessed, never an undated list.
 *   - A changed mapping relabels its row at the next refresh.
 *   - Both languages render every sentence, plural forms included.
 */
import * as React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { SWRConfig, useSWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => {
    const base = jest.requireActual('../../__mocks__/next-intl.js');
    const catalogues = { en: jest.requireActual('../../messages/en.json'), bg: jest.requireActual('../../messages/bg.json') };
    return {
        ...base,
        useLocale: () => mockLocale,
        useTranslations: (namespace: string) =>
            base.createTranslator({ locale: mockLocale, messages: catalogues[mockLocale], namespace }),
    };
});
jest.mock('@/lib/content-i18n/use-content-text', () => ({ useContentText: () => (s: string) => s }));
jest.mock('@/lib/tenant-context-provider', () => ({
    usePermissions: () => ({ admin: { view: true } }),
    useTenantApiUrl: () => (p: string) => `/api/t/acme${p}`,
}));

import { formatDateTime } from '@inflect/ui/lib/format-date';
import { EvidenceGapPanel } from '@/components/frameworks/EvidenceGapPanel';

const URL = '/api/t/acme/frameworks/ISO27001/evidence-gaps';
const NOW = '2027-01-15T12:00:00.000Z';

const answer = (strength = 'EQUAL', now = NOW) => ({
    enabled: true,
    framework: { key: 'ISO27001', name: 'ISO/IEC 27001' },
    horizonDays: 30,
    now,
    horizon: '2027-02-14T12:00:00.000Z',
    status: 'GAPS',
    truncated: false,
    unalignedMappings: { thisFramework: true, sources: ['DORA'] },
    controls: [
        {
            controlId: 'c-1', code: 'AC-1', name: 'Access reviews', supportNow: 1,
            evidence: [
                { evidenceId: 'e-1', linkId: 'l-1', title: 'Q4 export', retentionUntil: '2027-01-25T00:00:00.000Z', expiredAt: null, nextReviewDate: null, cause: 'RETENTION_SWEEP' },
            ],
        },
    ],
    requirements: [
        {
            requirementId: 'r-1', frameworkKey: 'ISO27001', code: 'A.5.18', title: 'Access rights', section: null,
            via: 'DIRECT', impact: 'PARTIAL', stillSupportedBy: 1, othersDueForReview: 2, controlIds: ['c-1'],
            witness: { controlId: 'c-1', linkId: 'l-x', linkedRequirementId: 'r-1' },
        },
        {
            requirementId: 'r-2', frameworkKey: 'ISO27001', code: 'A.8.15', title: 'Logging', section: null,
            via: 'INHERITED', impact: 'PARTIAL', stillSupportedBy: 0, othersDueForReview: 0, controlIds: ['c-1'],
            witness: {
                controlId: 'c-1', linkId: 'l-y', linkedRequirementId: 'r-s',
                mapping: { id: 'm-1', strength }, linkedRequirement: { frameworkKey: 'SOC2', code: 'CC7.2' },
            },
        },
    ],
    reviewDue: { controls: [], requirements: [] },
});

const fetchMock = jest.fn();
/** Asks again for what is on screen, as a focus or a reconnect does. */
function Refresher() {
    const { mutate } = useSWRConfig();
    return <button onClick={() => void mutate(URL)}>refresh</button>;
}

const replies = (body: unknown, status = 200) =>
    fetchMock.mockImplementation(async () => ({ ok: status < 400, status, headers: new Headers(), json: async () => body }));

async function open(locale: 'en' | 'bg' = 'en') {
    mockLocale = locale;
    render(
        <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
            <Refresher />
            <EvidenceGapPanel tenantSlug="acme" frameworkKey="ISO27001" />
        </SWRConfig>,
    );
    return screen.findByTestId('evidence-gap-panel');
}
const refreshNow = () => act(async () => screen.getByText('refresh').click());

beforeEach(() => {
    fetchMock.mockReset();
    (global as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
});

it('empties when the switch is turned off while the page is open, and comes back when it is turned on', async () => {
    replies(answer());
    await open();
    replies({ enabled: false });
    await refreshNow();
    await waitFor(() => expect(screen.queryByTestId('evidence-gap-panel')).not.toBeInTheDocument());
    replies(answer());
    await refreshNow();
    expect(await screen.findByTestId('evidence-gap-requirement-A.5.18')).toBeInTheDocument();
});

it.each([403, 500])('keeps what it showed when a refresh is refused (%s), under the date it was assessed', async (status) => {
    replies(answer());
    await open();
    replies({ error: { code: 'X', message: 'no' } }, status);
    await refreshNow();
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1);
    expect(screen.getByTestId('evidence-gap-requirement-A.5.18')).toBeInTheDocument();
    expect(screen.getByTestId('evidence-gap-assessed-on')).toHaveTextContent(`Assessed on ${formatDateTime(NOW)}.`);
});

it('relabels a row whose mapping changed, and moves the date', async () => {
    replies(answer());
    await open();
    const row = () => within(screen.getByTestId('evidence-gap-requirement-A.8.15'));
    expect(row().getByText('Through a mapping (equal)')).toBeInTheDocument();
    const later = '2027-01-15T13:00:00.000Z';
    replies(answer('RELATED', later));
    await refreshNow();
    await waitFor(() => expect(row().getByText('Through a mapping (related)')).toBeInTheDocument());
    expect(screen.getByTestId('evidence-gap-assessed-on')).toHaveTextContent(formatDateTime(later));
});

it.each([
    ['en', 'Still supported by 1 other linked control that keeps its evidence.', '2 other linked controls rest on evidence due for review by then.'],
    ['bg', 'Все още се подкрепя от 1 друга свързана контрола, която запазва доказателствата си.', '2 други свързани контроли разчитат на доказателства, чиято дата за преглед минава дотогава.'],
] as const)('renders whole sentences in %s, plural forms included', async (locale, still, due) => {
    replies(answer());
    const panel = await open(locale);
    expect(within(panel).getByText(still)).toBeInTheDocument();
    expect(within(panel).getByText(due)).toBeInTheDocument();
    expect(within(panel).getByTestId('unaligned-mappings')).toHaveTextContent('DORA');
    expect(panel.textContent).not.toMatch(/frameworks\.detail|\{\w+/);
});
