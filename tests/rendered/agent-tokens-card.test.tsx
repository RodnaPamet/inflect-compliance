/**
 * What an agent's runs used this month, on its page, and the setting of its own
 * budget (Islestone module 6.3f): the two figures the budget is held to, the
 * budget where it has one, that an agent working elsewhere is not counted, and
 * the form for whoever may set it. In both languages, with axe.
 */
import * as React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { axe } from 'jest-axe';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));
jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

import { AgentTokensCard, type AgentMonthlyTokens } from '@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/AgentTokensCard';

const saved = jest.fn();
const card = (tokens: AgentMonthlyTokens, canSetBudget = false) => <AgentTokensCard agentId="ag-1" tokens={tokens} canSetBudget={canSetBudget} onSaved={saved} />;

/** The stepper's field, set to an exact value. */
function type(n: number) {
    const input = screen.getByRole('spinbutton');
    fireEvent.change(input, { target: { value: String(n) } });
    fireEvent.blur(input);
}

let fetchMock: jest.Mock;
const answers = (ok: boolean, body: unknown) => fetchMock.mockResolvedValue({ ok, json: async () => body } as Response);
beforeEach(() => {
    mockLocale = 'en';
    saved.mockReset();
    fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
});

it.each([
    ['en', 'Tokens this month', /^84,?210 tokens used by this agent's runs this month \(UTC\)\. Runs that are still open may use up to 50,?000 tokens more\.$/, /^Its own budget for the month is 400,?000 tokens\./, /What an agent that runs elsewhere spends there is not known here/, 'Whether this agent has a monthly token budget of its own', 'Save budget'],
    ['bg', 'Токени този месец', /^84\s?210 токена са използвани от изпълненията на този агент този месец \(UTC\)\. Незавършилите изпълнения могат да използват още до 50\s?000 токена\.$/, /^Собственият му бюджет за месеца е 400\s?000 токена\./, /Какво изразходва агент, който работи другаде, тук не се знае/, 'Дали този агент има собствен месечен бюджет от токени', 'Запази бюджета'],
] as const)('says what was used, what open runs may still use, the budget, and what is not counted, and offers the form, in %s', async (locale, title, used, budget, elsewhere, choice, save) => {
    mockLocale = locale;
    const { container } = render(card({ budget: 400_000, used: 84_210, held: 50_000 }, true));
    expect(screen.getByRole('heading', { level: 2, name: title })).toBeInTheDocument();
    expect(screen.getByText(used)).toBeInTheDocument();
    expect(screen.getByText(budget)).toBeInTheDocument();
    expect(screen.getByText(elsewhere)).toBeInTheDocument();
    expect(screen.getByRole('radiogroup', { name: choice })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: save })).toBeDisabled();
    // No key of the catalogue shows where a sentence should.
    expect(container).not.toHaveTextContent(/modeLabel|register\.budget|\{ceiling/);
    expect(await axe(container)).toHaveNoViolations();
});

it('tells no budget from a budget of 0, and says nothing of open runs when there are none', () => {
    const { rerender } = render(card({ budget: null, used: 0, held: 0 }));
    expect(screen.getByText(/no token budget of its own/)).toBeInTheDocument();
    expect(screen.queryByText(/still open/)).toBeNull();
    rerender(card({ budget: 0, used: 0, held: 0 }));
    expect(screen.getByText(/^Its own budget for the month is 0 tokens\./)).toBeInTheDocument();
    expect(screen.queryByText(/no token budget of its own/)).toBeNull();
});

it('shows whoever may not set it the figures alone', () => {
    render(card({ budget: 400_000, used: 0, held: 0 }));
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
});

it('sends a budget, none and 0 to the agent, and has the figures read again', async () => {
    answers(true, {});
    render(card({ budget: 400_000, used: 0, held: 0 }, true));
    const save = screen.getByRole('button', { name: 'Save budget' });
    type(600_000);
    fireEvent.click(save);
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1));
    type(0);
    expect(screen.getByText('A budget of 0 refuses every new run of this agent.')).toBeInTheDocument();
    fireEvent.click(save);
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('radio', { name: 'No budget' }));
    fireEvent.click(save);
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(3));
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init.method, JSON.parse(init.body)])).toEqual([
        ['/api/t/acme/admin/agents/ag-1/budget', 'PATCH', { budget: 600_000 }],
        ['/api/t/acme/admin/agents/ag-1/budget', 'PATCH', { budget: 0 }],
        ['/api/t/acme/admin/agents/ag-1/budget', 'PATCH', { budget: null }],
    ]);
});

it('sends no budget below one run, and shows why the server refused one', async () => {
    render(card({ budget: 400_000, used: 0, held: 0 }, true));
    type(199_999);
    expect(screen.getByTestId('agent-token-budget-below-one-run')).toHaveTextContent(/would refuse every run/);
    expect(screen.getByRole('button', { name: 'Save budget' })).toBeDisabled();

    answers(false, { error: { message: 'This agent is retired, so it starts no more runs and its budget no longer changes.' } });
    type(200_000);
    fireEvent.click(screen.getByRole('button', { name: 'Save budget' }));
    expect(await screen.findByTestId('agent-token-budget-error')).toHaveTextContent('This agent is retired');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(saved).not.toHaveBeenCalled();
});
