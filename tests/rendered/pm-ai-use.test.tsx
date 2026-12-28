/**
 * The PM module's settings, AI use (Islestone module 8.1c), in English and Bulgarian:
 * each month with its total, by kind and by project; the projects the reader does not
 * see in one line with no name; a month with no AI in it; what is not counted; and the
 * limit, which nobody has today, as it reads when there is one.
 */
import * as React from 'react';
import { render, screen, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { SWRConfig } from 'swr';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/pm/ai-use',
    useSearchParams: () => new URLSearchParams(),
}));

import { bindDateLocale } from '@inflect/ui/lib/format-date';
import { AiUseSettings } from '@/components/pm/settings/AiUseSettings';
import { getPermissionsForRole } from '@/lib/permissions';
import type { AiUseData, AiUseLimit } from '@/lib/pm/ai-use/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

const NOTHING = { count: 0, tokens: 0 };
const USE: AiUseData = {
    months: [
        {
            month: '2026-11',
            tokens: 4_250,
            runs: { count: 3, tokens: 4_000 },
            answers: { count: 1, tokens: 250 },
            projects: [
                { id: 'p-1', name: 'Harbour', keyPrefix: 'HAR', isPrivate: false, count: 1, tokens: 3_000 },
                { id: 'p-2', name: 'Merger', keyPrefix: 'MER', isPrivate: true, count: 1, tokens: 900 },
            ],
            otherProjects: { count: 1, tokens: 100 },
        },
        { month: '2026-10', tokens: 80, runs: NOTHING, answers: { count: 2, tokens: 80 }, projects: [], otherProjects: null },
        { month: '2026-09', tokens: 0, runs: NOTHING, answers: NOTHING, projects: [], otherProjects: null },
    ],
    limit: null,
};
const limitOf = (used: number, standing: AiUseLimit['standing']): AiUseLimit => ({ used, allowance: 10_000, standing, renewsAt: '2026-12-01T00:00:00.000Z' });

function show(data: AiUseData | null) {
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const text = JSON.stringify(data ?? { error: { code: 'INTERNAL_ERROR', message: 'no' } });
        return { ok: data !== null, status: data ? 200 : 500, url: String(input), headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
            <TenantProvider
                value={{
                    userId: 'u-ana',
                    tenantId: 't-1',
                    tenantSlug: 'acme',
                    tenantName: 'Acme',
                    role: 'ADMIN',
                    membershipRole: 'ADMIN',
                    permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: false, canExport: true },
                    appPermissions: getPermissionsForRole('ADMIN'),
                    modules: { processCanvas: false, pm: true },
                }}
            >
                <main>
                    <AiUseSettings />
                </main>
            </TenantProvider>
        </SWRConfig>,
    );
}
const part = (name: string) => screen.findByRole('region', { name });
/** The lines of a list as `what: how much`. The mock writes a plural's number without its thousands mark; the library writes it. */
const lines = (list: HTMLElement) => within(list).getAllByRole('term').map((term) => `${term.textContent}: ${term.nextElementSibling!.textContent}`);

beforeEach(() => {
    mockLocale = 'en';
    bindDateLocale('en');
});

describe('AI use', () => {
    it('shows each month with its total, by kind and by project, and nobody a limit', async () => {
        const { container } = show(USE);
        const november = await part('November 2026, so far');
        expect(global.fetch).toHaveBeenCalledWith(expect.stringMatching(/\/api\/t\/acme\/pm\/ai-use$/), expect.anything());
        expect(within(november).getByText('4250 tokens')).toBeVisible();
        const [byKind, byProject] = [...november.querySelectorAll('dl')] as HTMLElement[];
        expect(lines(byKind!)).toEqual(["Agents' runs on work items: 4000 tokens, 3 runs", 'Drafted texts and suggestions: 250 tokens, 1 question']);
        expect(byProject).toHaveAccessibleName("Agents' runs by project");
        expect(lines(byProject!).map((l) => l.replace(/Private(?: project)?/, ''))).toEqual(['Harbour: 3000 tokens, 1 run', 'Merger: 900 tokens, 1 run', 'Other projects: 100 tokens, 1 run']);
        expect(within(november).getByRole('link', { name: 'Harbour' })).toHaveAttribute('href', '/t/acme/pm/projects/HAR');
        expect(within(november).getByText('Projects that you do not see, deleted ones, and any after the first 20.')).toBeVisible();

        const limit = await part('Monthly limit');
        expect(within(limit).getByText('There is no monthly limit.')).toBeVisible();
        const leftOut = await part('What is not counted here');
        expect(within(leftOut).getByText(/^Anything before September 2026\./)).toBeVisible();
        expect((await axe(container)).violations).toEqual([]);
    });

    it('says when a month had none, and shows no empty list of projects', async () => {
        show(USE);
        const october = await part('October 2026');
        expect(lines(october.querySelector('dl')!)).toEqual(["Agents' runs on work items: 0 tokens, 0 runs", 'Drafted texts and suggestions: 80 tokens, 2 questions']);
        expect(within(october).queryByText("Agents' runs by project")).toBeNull();
        const september = await part('September 2026');
        expect(within(september).getByText('No AI was used.')).toBeVisible();
        expect(september.querySelector('dl')).toBeNull();
    });

    it.each([
        ['FREE', 2_000, null],
        ['NEAR', 8_500, 'Most of it is used. Once it is used up, no new agent run, draft or suggestion starts until 1 December 2026. Everything else goes on.'],
        ['USED_UP', 10_040, 'It is used up. New agent runs, drafts and suggestions start again on 1 December 2026. What was already running goes on, and so does everything else.'],
    ] as const)('says how the month stands where there is a limit: %s', async (standing, used, sentence) => {
        show({ ...USE, limit: limitOf(used, standing) });
        const limit = await part('Monthly limit');
        expect(within(limit).getByText(`${used.toLocaleString('en-GB')} of 10,000 tokens are used this month, by all workspaces of the organization together.`)).toBeVisible();
        expect(within(limit).queryByText('There is no monthly limit.')).toBeNull();
        for (const said of [/^Most of it is used/, /^It is used up/]) expect(within(limit).queryAllByText(said).map((p) => p.textContent)).toEqual(sentence && said.test(sentence) ? [sentence] : []);
    });

    it('says so when it could not be loaded', async () => {
        show(null);
        expect(await screen.findByRole('alert')).toHaveTextContent('The AI use could not be loaded.');
        expect(screen.queryByRole('region')).toBeNull();
    });

    it('is whole in Bulgarian', async () => {
        mockLocale = 'bg';
        bindDateLocale('bg');
        const { container } = show({ ...USE, limit: limitOf(10_040, 'USED_UP') });
        expect(await screen.findByRole('heading', { level: 1, name: 'Използване на ИИ' })).toBeVisible();
        const limit = await part('Месечно ограничение');
        expect(limit).toHaveTextContent('Изчерпано е. От 1 декември 2026 г. отново ще могат да започват изпълнения на агенти, чернови и предложения. Вече започнатото');
        expect(within(limit).getByText(/общо от всички работни пространства на организацията/)).toBeVisible();
        expect(screen.getAllByText(/, 1 въпрос$|, 2 въпроса$/)).toHaveLength(2);
        // A month's name is in lower case inside a sentence, and no sentence ends on the full stop of "г.".
        expect(await part('Какво не се брои тук')).toHaveTextContent('Всичко преди септември 2026 г., защото');
        expect(screen.getByRole('heading', { level: 2, name: 'Октомври 2026 г.' })).toBeVisible();
        expect(container.textContent).not.toContain('г..');
        expect((await axe(container)).violations).toEqual([]);
    });
});
