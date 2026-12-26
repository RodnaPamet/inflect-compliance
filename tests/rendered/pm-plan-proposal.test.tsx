/**
 * A proposed plan of a project as the person who decides it reads it (Islestone
 * module 7.1a), through the panel that the review queue, a work item's page and
 * the assistant's card all mount, in English and Bulgarian over the real
 * catalogues: the tree under its milestones with every date, estimate and link,
 * what speaks against it, and the whole plan in plain lines where the drawing
 * cannot be had, with Approve below it either way.
 */
import '@testing-library/jest-dom';
import { render, screen, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import React from 'react';

type Language = 'en' | 'bg';
let mockLocale: Language = 'en';
jest.mock('next-intl', () => jest.requireActual('../helpers/pm-intl-mock').pmIntlMock(() => mockLocale));

import en from '../../messages/en.json';
import bg from '../../messages/bg.json';

import { ProposalDiffPanel } from '@/components/agentic/ProposalDiffPanel';
import type { ProposalDiff } from '@/lib/agentic/proposal-diff-status';
import { planNumbers } from '@/lib/pm/plan/outline';
import { LONG_WORD, MARKUP, planDiff, planOf } from '../helpers/pm-plan';

const says = () => ({ en, bg })[mockLocale].modules.pm.planProposal;
/** A sentence of the catalogue with its values in. */
const said = (sentence: string, values: Record<string, string>) => Object.entries(values).reduce((text, [key, value]) => text.replace(`{${key}}`, value), sentence);
const show = (diff: ProposalDiff) => render(<ProposalDiffPanel proposalId="p1" diff={diff} approveAction={<button type="button">Approve</button>} />);
const row = (number: string) => screen.getByTestId(`pm-plan-item-${number}`);
/** A row's own words, without those of its sub-items. */
const own = (number: string) => row(number).firstElementChild as HTMLElement;

beforeEach(() => {
    mockLocale = 'en';
});

describe.each(['en', 'bg'] as const)('in %s', (language) => {
    beforeEach(() => {
        mockLocale = language;
    });

    it('draws the items under their milestones, each beneath its parent, with what each says', async () => {
        const plan = planOf();
        const { container } = show(planDiff(plan));
        const drawn = await screen.findByTestId('pm-plan');

        expect(planNumbers(plan.items)).toEqual(['1', '1.1', '1.2', '1.2.1', '2', '3']);
        const lists = within(drawn).getAllByRole('list');
        const named = (name: string) => lists.find((l) => l.getAttribute('aria-labelledby') && document.getElementById(l.getAttribute('aria-labelledby')!)?.textContent === name)!;
        expect(named('Beta')).toContainElement(row('1'));
        expect(row('1')).toContainElement(row('1.1'));
        expect(row('1.2')).toContainElement(row('1.2.1'));
        expect(row('1.1')).not.toContainElement(row('1.2'));
        expect(named('Launch')).toContainElement(row('2'));
        expect(named(says().withoutMilestone)).toContainElement(row('3'));

        expect(own('1.1')).toHaveTextContent('Проектиране');
        expect(own('1.1')).toHaveTextContent('Task');
        expect(own('1.1')).toHaveTextContent('Design');
        expect(own('1.1')).toHaveTextContent(language === 'en' ? '2 working days' : '2 работни дни');
        expect(own('3')).toHaveTextContent(language === 'en' ? '1 working day' : '1 работен ден');
        expect(own('2')).toHaveTextContent(said(says().after, { items: '1 Build the portal; 1.1 Проектиране' }));
        // An item with sub-items has their dates and no length of its own.
        expect(own('1')).not.toHaveTextContent(language === 'en' ? 'working day' : 'работ');
        // An agent's text is text: whole, over its lines, and never markup.
        expect(own('1')).toHaveTextContent(MARKUP);
        expect(container.querySelector('img')).toBeNull();
        expect(own('3')).toHaveTextContent(LONG_WORD);
        expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('says what it comes to, what speaks against it, and what the agent took for granted and asks', async () => {
        show(planDiff(planOf()));
        const drawn = await screen.findByTestId('pm-plan');
        const figures = within(drawn).getByTestId('pm-plan-figures');
        expect(within(figures).getByText(says().figures.items).nextElementSibling).toHaveTextContent('6');
        expect(within(figures).getByText(says().figures.milestones).nextElementSibling).toHaveTextContent('2');
        // An hour and a half, and five hours.
        expect(within(figures).getByText(says().figures.estimate).nextElementSibling).toHaveTextContent(/6.*30/);
        expect(within(figures).getByText(says().figures.finishes).nextElementSibling).toHaveTextContent(/11.*2027/);

        const start = (sentence: string) => sentence.split('{')[0]!.trim();
        expect(drawn).toHaveTextContent(start(says().wishedFinish));
        expect(drawn).toHaveTextContent(new RegExp(`${start(says().warnings.AFTER_WISHED_FINISH)}.*: 3\\.`));
        expect(drawn).toHaveTextContent(/[“„]Beta[”“].*: 1\.2\.1\./);
        expect(drawn).toHaveTextContent(says().alreadyThere);
        for (const [heading, note] of [[says().openQuestions, 'Who signs it off?'], [says().assumptions, 'Дизайнът е готов.'], [says().reliedOn, 'ENG-1 Sketch']] as const) {
            expect(within(drawn).getByRole('list', { name: heading })).toHaveTextContent(note);
        }
        expect(drawn).toHaveTextContent(says().approving);
    });

    it('says of an item it relied on that the reader may not see no more than that there is one', async () => {
        const payload = { ...planOf(), reliedOn: [null, { id: 'w2', key: 'ENG-2', title: 'Second sketch' }] };
        show(planDiff(planOf(), { modulePreview: { module: 'PM', action: 'plan', payload } }));
        const drawn = await screen.findByTestId('pm-plan');
        const notes = within(within(drawn).getByRole('list', { name: says().reliedOn })).getAllByRole('listitem');
        expect(notes.map((li) => li.textContent)).toEqual([says().unseenItem, 'ENG-2 Second sketch']);
    });

    it('of a small plan shows one list, with no heading, figure or notice for what it has not', async () => {
        const items = planOf().items.slice(5);
        const { container } = show(planDiff(planOf({ milestones: [], items, estimateUnit: null, wishedFinish: null, warnings: [], assumptions: [], openQuestions: [], reliedOn: [] })));
        const drawn = await screen.findByTestId('pm-plan');
        expect(within(drawn).getAllByRole('list')).toHaveLength(1);
        for (const absent of [says().withoutMilestone, says().openQuestions, says().assumptions, says().reliedOn, says().figures.milestones, says().figures.estimate]) expect(within(drawn).queryByText(absent)).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('stands in plain lines, with every text of the plan, where it cannot be drawn', async () => {
        const plan = planOf();
        // What a server of a later release might send.
        const { container } = show(planDiff(plan, { modulePreview: { module: 'PM', action: 'plan', payload: { ...plan, phases: [] } } }));
        const list = await screen.findByTestId('proposal-diff-content-p1');
        expect(screen.queryByTestId('pm-plan')).toBeNull();
        const texts = [plan.title, plan.project.name, ...plan.milestones.map((m) => m.name), ...plan.items.flatMap((i) => [i.title, i.type.name, ...i.labels.map((l) => l.name)]), ...plan.assumptions, ...plan.openQuestions, 'ENG-1 Sketch', MARKUP];
        for (const text of texts) expect(list).toHaveTextContent(text);
        expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });
});

it('another module’s proposal, which has no drawing, stands in its fields', () => {
    show(planDiff(planOf(), { modulePreview: { module: 'CRM', action: 'task', payload: {} } }));
    expect(screen.getByTestId('proposal-diff-content-p1')).toHaveTextContent('Пускане на портала');
});
