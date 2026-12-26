/**
 * A proposed change of a project's dates as the person who decides it reads it
 * (Islestone module 7.5b), through the panel that the review queue, a work item's
 * page and the assistant's card all mount, in English and Bulgarian over the real
 * catalogues: what was asked for and what of it cannot be met, every date now and
 * with the change and why it moves, what stays, where the milestones and the
 * project end, and the whole of it in plain lines where the drawing cannot be had,
 * with Approve below it either way. Of an item its reader may not see it says that
 * there is one, and nothing else.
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
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { ScheduleChangeShownTo } from '@/lib/pm/schedule-change/types';
import { TenantProvider } from '@/lib/tenant-context-provider';
import { changeDiff, changeOf, LONG_WORD, MARKUP } from '../helpers/pm-schedule-change';

const says = () => ({ en, bg })[mockLocale].modules.pm.scheduleChange;
/** A sentence of the catalogue with its values in. */
const said = (sentence: string, values: Record<string, string>) => Object.entries(values).reduce((text, [key, value]) => text.replace(`{${key}}`, value), sentence);
const TENANT = {
    userId: 'u-ada', tenantId: 't-1', tenantSlug: 'acme', tenantName: 'Acme', role: 'EDITOR', membershipRole: 'EDITOR',
    permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: true },
    appPermissions: withModuleRoles(getPermissionsForRole('EDITOR'), { PM: 'MEMBER' } as never),
    modules: { processCanvas: false, pm: true },
} as const;
const show = (diff: ProposalDiff) =>
    render(
        <TenantProvider value={TENANT}>
            <ProposalDiffPanel proposalId="p1" diff={diff} approveAction={<button type="button">Approve</button>} />
        </TenantProvider>,
    );
const part = (name: 'asked' | 'unmet' | 'moves' | 'stays' | 'ends') => screen.getByTestId(`pm-schedule-${name}`);
/** What each line of a part says. */
const lines = (name: Parameters<typeof part>[0]) => within(part(name)).getAllByRole('listitem').map((li) => li.textContent);
const BUILD = 'ENG-2 Изграждане на портала';
const REVIEW = `ENG-4 Review ${MARKUP}`;

beforeEach(() => {
    mockLocale = 'en';
});

describe.each(['en', 'bg'] as const)('in %s', (language) => {
    beforeEach(() => {
        mockLocale = language;
    });

    it('draws what was asked, every date now and with the change, and why each moves', async () => {
        const { container } = show(changeDiff(changeOf()));
        const drawn = await screen.findByTestId('pm-schedule-change');
        expect(drawn).toHaveAccessibleName(says().label);
        expect(drawn).toHaveTextContent('Portal');

        expect(lines('asked')).toEqual([
            `ENG-1 Sketch${said(says().constraint.NOT_BEFORE, { date: '08 Mar 2027' })}`,
            `ENG-5 Beta${says().constraint.FIXED}`,
            `ENG-3 ${LONG_WORD}${said(says().constraint.FINISH_BY, { date: '12 Mar 2027' })}`,
            `ENG-9 Launch${said(says().constraint.FINISH_BY, { date: '30 Apr 2027' })}`,
        ]);

        const moves = within(part('moves')).getAllByRole('listitem');
        const old = (at: number) => within(moves[at]!).getByText(says().now).nextElementSibling;
        const now = (at: number) => within(moves[at]!).getByText(says().then).nextElementSibling;
        expect(moves).toHaveLength(5);
        expect(moves[2]).toHaveTextContent(BUILD);
        expect(old(2)).toHaveTextContent(/3.*5 Mar 2027/);
        expect(now(2)).toHaveTextContent(/10.*12 Mar 2027/);
        // An item with one of its two dates says which one it is.
        expect(old(0)).toHaveTextContent(said(says().starts, { date: '04 Mar 2027' }));
        expect(now(3)).toHaveTextContent(said(says().due, { date: '15 Mar 2027' }));
        const { because } = says();
        expect(moves[0]).toHaveTextContent(said(because.for.FIXED, { item: 'ENG-5 Beta' }));
        expect(moves[1]).toHaveTextContent(said(because.own.NOT_BEFORE, { date: '08 Mar 2027' }));
        expect(moves[2]).toHaveTextContent(said(because.after, { item: 'ENG-1 Sketch' }));
        expect(moves[4]).toHaveTextContent(said(because.parent.FINISH_BY, { item: 'ENG-9 Launch', date: '30 Apr 2027' }));
        // What people wrote is text, and never markup.
        expect(moves[0]).toHaveTextContent(REVIEW);
        expect(container.querySelector('img')).toBeNull();
        expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('says what cannot be met and what stands in its way, what stays, and where the milestones and the project end', async () => {
        show(changeDiff(changeOf()));
        const drawn = await screen.findByTestId('pm-schedule-change');
        const { unmet, hold, stays, ends } = says();
        expect(part('unmet')).toHaveTextContent(unmet.heading);
        expect(lines('unmet')).toEqual([
            `${said(unmet.FINISH_BY, { item: `ENG-3 ${LONG_WORD}`, date: '12 Mar 2027', day: '15 Mar 2027' })} ${said(hold.asked.NOT_BEFORE, { item: 'ENG-1 Sketch', date: '08 Mar 2027' })}`,
            `${said(unmet.FIXED, { item: 'ENG-5 Beta', day: '16 Mar 2027' })} ${said(hold.STARTED, { item: 'ENG-6 Sign in' })}`,
        ]);
        expect(lines('stays')).toEqual([`ENG-6 Sign in${stays.STARTED}`, `ENG-7 Elsewhere${stays.OTHER_PROJECT}`, `ENG-8 Waits${stays.UNSEEN_BLOCKER}`]);
        // And as many more as it names.
        expect(part('stays').lastElementChild).toHaveTextContent('2');

        const [beta, launch, project] = within(part('ends')).getAllByRole('listitem');
        expect(beta).toHaveTextContent('Бета');
        expect(beta).toHaveTextContent(ends.late);
        expect(beta).toHaveTextContent(said(ends.moves, { before: '05 Mar 2027', after: '15 Mar 2027' }));
        expect(beta).toHaveTextContent(said(ends.due, { date: '12 Mar 2027' }));
        expect(launch).toHaveTextContent(ends.inTime);
        expect(project).toHaveTextContent(ends.project);
        expect(project).toHaveTextContent(said(ends.moves, { before: '04 May 2027', after: '30 Apr 2027' }));
        expect(project).not.toHaveTextContent(said(ends.due, { date: '' }).trim().split(' ')[0]!);
        expect(drawn).toHaveTextContent(says().approving);
    });

    it('leaves the parts out that have nothing to say, and says of an end that it stays', async () => {
        const end = { before: '2027-05-04', after: '2027-05-04' };
        const { container } = show(changeDiff(changeOf({ unmet: [], stays: { items: [], more: 0 }, milestones: [{ id: 'm1', name: 'Beta', dueDate: '2027-04-30', ...end }], finish: { dueDate: null, before: null, after: null } })));
        await screen.findByTestId('pm-schedule-change');
        expect(screen.queryByTestId('pm-schedule-unmet')).toBeNull();
        expect(screen.queryByTestId('pm-schedule-stays')).toBeNull();
        const [beta, project] = lines('ends');
        expect(beta).toContain(says().ends.stillLate);
        expect(beta).toContain(said(says().ends.same, { day: '04 May 2027' }));
        expect(project).toContain(says().ends.undated);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('says of an item its reader may not see that there is one, in every place one can stand, and nothing else', async () => {
        const full = changeOf();
        const payload: ScheduleChangeShownTo = {
            ...full,
            constraints: [null, ...full.constraints.slice(1, 3), null],
            moves: [null, full.moves[1]!, { ...full.moves[2]!, because: { kind: 'AFTER', workItem: null } }, full.moves[3]!, full.moves[4]!],
            unmet: [
                // What holds it was asked of the first item, which is out of sight.
                full.unmet[0]!,
                { ...full.unmet[1]!, hold: { kind: 'STARTED', workItem: null } },
                null,
            ],
            stays: { items: [null, { workItem: full.stays.items[2]!.workItem, why: 'UNSEEN_BY_READER' }], more: 0 },
        };
        const { container } = show(changeDiff(payload));
        await screen.findByTestId('pm-schedule-change');
        const { unseenLine, unseenItem, unmet, hold, because, stays } = says();
        expect(lines('asked')[0]).toBe(unseenLine);
        const moves = lines('moves');
        expect(moves[0]).toBe(unseenLine);
        expect(moves[1]).toContain(because.unseen);
        // In the middle of a sentence, and at the head of one below.
        expect(moves[2]).toContain(said(because.after, { item: unseenItem }));
        expect(lines('unmet')).toEqual([
            `${said(unmet.FINISH_BY, { item: `ENG-3 ${LONG_WORD}`, date: '12 Mar 2027', day: '15 Mar 2027' })} ${hold.unseen}`,
            `${said(unmet.FIXED, { item: 'ENG-5 Beta', day: '16 Mar 2027' })} ${said(hold.STARTED, { item: unseenLine })}`,
            unmet.unseen,
        ]);
        expect(lines('stays')).toEqual([unseenLine, `ENG-8 Waits${stays.UNSEEN_BY_READER}`]);
        expect(await axe(container)).toHaveNoViolations();
    });

    it('stands in plain lines, with every date and reason, where it cannot be drawn', async () => {
        const change = changeOf();
        // What a server of a later release might send.
        const { container } = show(changeDiff(change, { modulePreview: { module: 'PM', action: 'schedule_change', payload: { ...change, people: [] } } }));
        const list = await screen.findByTestId('proposal-diff-content-p1');
        expect(screen.queryByTestId('pm-schedule-change')).toBeNull();
        for (const text of ['Portal', REVIEW, `${BUILD}: 2027-03-03 – 2027-03-05 → 2027-03-10 – 2027-03-12`, LONG_WORD, 'ENG-8 Waits', 'Бета']) expect(list).toHaveTextContent(text);
        expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
    });
});

it('a key and the words around it can break over lines, and the key itself cannot', async () => {
    show(changeDiff(changeOf()));
    await screen.findByTestId('pm-schedule-change');
    for (const key of screen.getAllByText('ENG-1')) expect(key.closest('.whitespace-nowrap')).not.toBeNull();
    for (const li of within(part('unmet')).getAllByRole('listitem')) expect(li).toHaveClass('wrap-anywhere');
});
