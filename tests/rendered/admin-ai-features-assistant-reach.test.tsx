/**
 * The assistant's row on the AI settings page (Islestone module 6.4d), in
 * English and Bulgarian: a workspace that has it through a module alone has the
 * row and none of the compliance product's, one that has it from nowhere has
 * neither, and where a module brings more people to it the row says who they
 * are and that they share one daily number. Where a module may ask a model for a
 * draft (7.4d), the row says that its switch covers that too.
 */
import { render, screen } from '@testing-library/react';
import { axe } from 'jest-axe';
import * as React from 'react';

type Language = 'en' | 'bg';
let mockLocale: Language = 'en';
let mockData: unknown;

jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('@/lib/tenant-context-provider', () => ({ useTenantContext: () => ({ tenantSlug: 'acme' }) }));
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: () => ({ data: mockData, error: undefined, isLoading: false, mutate: jest.fn() }) }));

import { AiFeaturesClient } from '@/app/t/[tenantSlug]/(app)/admin/ai-features/AiFeaturesClient';
import { assistantReach } from '@/lib/modules/assistant-access';
import { explicitOfferedPages, type ModulePolicyMode } from '@/lib/modules/policy';
import { OfferedPagesProvider } from '@/lib/modules/use-offered-pages';
import type { GrantedModuleId } from '@/lib/modules/gate';

const toggles = (['ai', 'risk', 'assistant', 'questionnaire'] as const).map((key) => ({ key, tenantEnabled: true, envEnabled: true, effective: true, forcedOffByEnv: false }));

/** The page as the server of such a workspace answers it. */
function page(policy: ModulePolicyMode, held: GrantedModuleId[], modulesOpen = true, drafts: { aDay: number } | { closedFor: string } | null = null) {
    mockData = { toggles, assistant: { ...assistantReach(held, { policy, modulesOpen }), dailyLimit: 50, drafts } };
    return render(
        <OfferedPagesProvider pages={policy === 'EXPLICIT' ? explicitOfferedPages() : undefined}>
            <AiFeaturesClient />
        </OfferedPagesProvider>,
    );
}
const rows = () => screen.getAllByTestId(/^ai-toggle-/).map((row) => row.getAttribute('data-testid'));

describe.each([
    ['en', 'Islestone', /share the workspace's 50 AI requests a day/, /The same switch covers.*status report.*100 a day/, /closed for now: claude-x-1, the AI model this deployment uses, has not passed/],
    ['bg', 'Islestone', /споделят 50 заявки към ИИ на ден/, /Същият превключвател.*отчет за състоянието.*100 на ден/, /затворени: claude-x-1, моделът на ИИ, който тази инсталация използва, не е издържал/],
] as const)('in %s', (language, name, shared, drafts, closed) => {
    beforeEach(() => {
        mockLocale = language;
    });

    it('a workspace that holds the module alone has the assistant, and who shares it', async () => {
        const { container } = page('EXPLICIT', ['PM']);
        expect(rows()).toEqual(['ai-toggle-master', 'ai-toggle-assistant']);
        expect(screen.getByTestId('ai-assistant-who')).toHaveTextContent(name);
        expect(screen.getByTestId('ai-assistant-who')).toHaveTextContent(shared);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('a workspace with the compliance product says the same where the module widens it', () => {
        page('LEGACY', ['PM']);
        expect(rows()).toEqual(['ai-toggle-master', 'ai-toggle-assistant', 'ai-toggle-risk', 'ai-toggle-questionnaire']);
        expect(screen.getByTestId('ai-assistant-who')).toHaveTextContent(shared);
        expect(screen.queryByTestId('ai-assistant-drafts')).toBeNull();
    });

    it('says that the switch covers the drafts of a module, with their own number, where there are any', async () => {
        const { container } = page('LEGACY', ['PM'], true, { aDay: 100 });
        expect(screen.getByTestId('ai-toggle-assistant')).toContainElement(screen.getByTestId('ai-assistant-drafts'));
        expect(screen.getByTestId('ai-assistant-drafts')).toHaveTextContent(drafts);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('says which model closes the drafts, where the one in use has passed none of their evaluations', () => {
        page('LEGACY', ['PM'], true, { closedFor: 'claude-x-1' });
        expect(screen.getByTestId('ai-assistant-drafts')).toHaveTextContent(closed);
    });
});

it.each<[string, ModulePolicyMode, GrantedModuleId[], boolean, string[]]>([
    ['a workspace with no module', 'LEGACY', [], true, ['ai-toggle-master', 'ai-toggle-assistant', 'ai-toggle-risk', 'ai-toggle-questionnaire']],
    ['a deployment that did not open it', 'LEGACY', ['PM'], false, ['ai-toggle-master', 'ai-toggle-assistant', 'ai-toggle-risk', 'ai-toggle-questionnaire']],
    ['the module alone where it is not opened', 'EXPLICIT', ['PM'], false, ['ai-toggle-master']],
    ['modules the assistant knows nothing of', 'EXPLICIT', ['CRM', 'ERP'], true, ['ai-toggle-master']],
])('%s: the rows it had, and no word of a wider group', (_what, policy, held, open, expected) => {
    mockLocale = 'en';
    page(policy, held, open);
    expect(rows()).toEqual(expected);
    expect(screen.queryByTestId('ai-assistant-who')).toBeNull();
});
