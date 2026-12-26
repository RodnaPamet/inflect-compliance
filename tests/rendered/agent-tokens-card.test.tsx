/**
 * What an agent's runs used this month, on its page (Islestone module 6.3f):
 * the two figures its budget is held to, the budget where it has one, and that
 * an agent working elsewhere is not counted. In both languages, with axe.
 */
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { axe } from 'jest-axe';

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));

import { AgentTokensCard } from '@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/AgentTokensCard';

it.each([
    ['en', 'Tokens this month', /^84,?210 tokens used by this agent's runs this month \(UTC\)\. Runs that are still open may use up to 50,?000 tokens more\.$/, /^Its own budget for the month is 400,?000 tokens\./, /What an agent that runs elsewhere spends there is not known here/],
    ['bg', 'Токени този месец', /^84\s?210 токена са използвани от изпълненията на този агент този месец \(UTC\)\. Незавършилите изпълнения могат да използват още до 50\s?000 токена\.$/, /^Собственият му бюджет за месеца е 400\s?000 токена\./, /Какво изразходва агент, който работи другаде, тук не се знае/],
] as const)('says what was used, what open runs may still use, the budget, and what is not counted, in %s', async (locale, title, used, budget, elsewhere) => {
    mockLocale = locale;
    const { container } = render(<AgentTokensCard tokens={{ budget: 400_000, used: 84_210, held: 50_000 }} />);
    expect(screen.getByRole('heading', { level: 2, name: title })).toBeInTheDocument();
    expect(screen.getByText(used)).toBeInTheDocument();
    expect(screen.getByText(budget)).toBeInTheDocument();
    expect(screen.getByText(elsewhere)).toBeInTheDocument();
    expect(await axe(container)).toHaveNoViolations();
});

it('tells no budget from a budget of 0, and says nothing of open runs when there are none', () => {
    mockLocale = 'en';
    const { rerender } = render(<AgentTokensCard tokens={{ budget: null, used: 0, held: 0 }} />);
    expect(screen.getByText(/no token budget of its own/)).toBeInTheDocument();
    expect(screen.queryByText(/still open/)).toBeNull();
    rerender(<AgentTokensCard tokens={{ budget: 0, used: 0, held: 0 }} />);
    expect(screen.getByText(/^Its own budget for the month is 0 tokens\./)).toBeInTheDocument();
    expect(screen.queryByText(/no token budget of its own/)).toBeNull();
});
