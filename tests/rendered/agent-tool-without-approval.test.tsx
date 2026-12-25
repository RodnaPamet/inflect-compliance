/**
 * Whether an agent may use one of its tools without an approval, on the grant's
 * row of the Tools tab (Islestone module 6.3e2), rendered: the choice stands only
 * on a tool that has it; the Owner turns it on, after reading what it means, and
 * whoever may read the tab turns it off at once; where the agent's own rules ask
 * for a person the row names each of them, before and after; a refusal of the
 * server is said on the row. English and Bulgarian, with axe.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn() }),
    usePathname: () => '/t/acme/agents/agent-1',
    useSearchParams: () => new URLSearchParams(),
}));
const mockSWR = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: (...args: unknown[]) => mockSWR(...args) }));
jest.mock('@/lib/tenant-context-provider', () => ({ useTenantApiUrl: () => (path: string) => `/api/t/acme${path}` }));
const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => mockToast }));

import { ToolsTab } from '@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/ToolsTab';
import { TOOL_MANIFEST_PATH } from '@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/ToolManifestPins';

const TOOL = 'pm_propose_comment';
const URL = '/api/t/acme/admin/agents/agent-1/tools/automatic';
const mutate = jest.fn(async () => undefined);
const words = (locale: 'en' | 'bg') => (jest.requireActual(`../../messages/${locale}.json`) as { admin: { agentDetail: { tools: { withoutApproval: Record<string, string> & { obstacle: Record<string, string> } } } } }).admin.agentDetail.tools.withoutApproval;

function show({ on = false, obstacles = [] as string[], owner = true, automatic = true, tools = [TOOL] } = {}) {
    const granted = ['list_risks', TOOL].map((toolName) => ({ id: toolName, toolName, grantedByUserId: 'u-1', createdAt: '2026-12-01T10:00:00.000Z', automaticAt: on && toolName === TOOL ? '2026-12-03T09:00:00.000Z' : null }));
    mockSWR.mockImplementation((key: string | null) => ({
        data: key === TOOL_MANIFEST_PATH ? [] : { agentId: 'agent-1', granted, available: ['list_risks', TOOL], ...(automatic ? { automatic: { tools, obstacles } } : {}) },
        error: undefined,
        isLoading: false,
        mutate,
    }));
    return render(<ToolsTab tenantSlug="acme" agentId="agent-1" canGrantTools canWaiveApproval={owner} />);
}
const row = () => screen.getByTestId(`agent-tool-approval-${TOOL}`);
const turnOn = () => screen.queryByTestId(`agent-tool-do-without-${TOOL}`);
const turnOff = () => screen.queryByTestId(`agent-tool-ask-again-${TOOL}`);
function answers(status: number, body: unknown = {}) {
    const fetched = jest.fn(async () => ({ ok: status < 400, status, json: async () => body }) as unknown as Response);
    global.fetch = fetched as unknown as typeof fetch;
    return fetched;
}

beforeEach(() => {
    mockLocale = 'en';
    jest.clearAllMocks();
});

describe('a tool an agent may use without an approval', () => {
    it('only that tool’s row has the choice, and an older answer of the server offers none', () => {
        const { unmount } = show();
        expect(within(screen.getByTestId('agent-tool-row-list_risks')).queryByText(words('en').asks)).toBeNull();
        expect(row()).toHaveTextContent(words('en').asks);
        unmount();
        show({ automatic: false });
        expect(screen.queryByTestId(`agent-tool-approval-${TOOL}`)).toBeNull();
    });

    it('the Owner reads what it means before it is turned on', async () => {
        const fetched = answers(200);
        show();
        fireEvent.click(turnOn()!);
        const dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveTextContent('Nobody sees it first.');
        expect(dialog).toHaveTextContent(TOOL);
        expect(fetched).not.toHaveBeenCalled();
        fireEvent.click(within(dialog).getByRole('button', { name: words('en').turnOn }));
        await waitFor(() => expect(mutate).toHaveBeenCalled());
        expect(fetched).toHaveBeenCalledTimes(1);
        expect(fetched).toHaveBeenCalledWith(URL, expect.objectContaining({ method: 'POST', body: JSON.stringify({ toolName: TOOL }) }));
        expect(mockToast.success).toHaveBeenCalledWith(`${TOOL} no longer asks for an approval`);
    });

    it('nobody else is offered it, and is told whose it is', () => {
        show({ owner: false });
        expect(turnOn()).toBeNull();
        expect(row()).toHaveTextContent(words('en').onlyOwner);
    });

    it('whoever may read the tab has a person approve again, at once', async () => {
        const fetched = answers(200);
        show({ on: true, owner: false });
        expect(row()).toHaveTextContent(/^Since .* is made without an approval/);
        fireEvent.click(turnOff()!);
        await waitFor(() => expect(mutate).toHaveBeenCalled());
        expect(fetched).toHaveBeenCalledWith(`${URL}?tool=${TOOL}`, { method: 'DELETE' });
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('the agent’s own rules stand in the way, each by its name, before and after', () => {
        const { unmount } = show({ obstacles: ['NO_POLICY_CARD', 'NOT_ASSESSED', 'SOMETHING_NEW'] });
        expect(turnOn()).toBeNull();
        expect(within(row()).getAllByRole('listitem').map((li) => li.textContent)).toEqual([words('en').obstacle.NO_POLICY_CARD, words('en').obstacle.NOT_ASSESSED]);
        expect(row()).toHaveTextContent(words('en').cannot);
        unmount();
        show({ on: true, obstacles: ['POLICY_CARD'] });
        expect(row()).toHaveTextContent(words('en').stillAsks);
        expect(row()).toHaveTextContent(words('en').obstacle.POLICY_CARD!);
        expect(turnOff()).toBeInTheDocument();
    });

    it('a refusal is said on the row, in the server’s words, and the list is read again', async () => {
        answers(400, { error: { code: 'BAD_REQUEST', message: 'The agent’s own rules ask for a person’s approval, so it cannot use a tool without one.' } });
        show();
        fireEvent.click(turnOn()!);
        fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: words('en').turnOn }));
        await waitFor(() => expect(row()).toHaveTextContent('The agent’s own rules ask for a person’s approval'));
        expect(mutate).toHaveBeenCalled();
        expect(mockToast.success).not.toHaveBeenCalled();
    });

    it.each(['en', 'bg'] as const)('reads and is reachable in %s', async (locale) => {
        mockLocale = locale;
        const w = words(locale);
        for (const state of [{}, { on: true, obstacles: ['RISK_TIER', 'AUTONOMY_LEVEL'] }, { obstacles: ['POLICY_CARD'] }]) {
            const { container, unmount } = show(state);
            expect(row()).toHaveTextContent('on' in state ? w.stillAsks! : w.asks!);
            expect(await axe(container)).toHaveNoViolations();
            unmount();
        }
        show();
        fireEvent.click(turnOn()!);
        const dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveTextContent(w.confirmTitle!);
        expect(dialog).toHaveTextContent(w.confirmBody!.replace('{toolName}', TOOL));
        expect(await axe(dialog)).toHaveNoViolations();
    });
});
