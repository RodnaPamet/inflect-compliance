/**
 * Why something is late, as the in-product assistant reads it for a person
 * (roadmap 7.5a). The panel's own answer (`why-late.ts`), under the same key and
 * the same visibility, written out so that a model cannot misread it: every link
 * of the chain with its key, its id and its days as `YYYY-MM-DD`, and what the
 * panel says of it, in the panel's English words (`why-late-words.ts`). Nothing
 * is worked out here a second time.
 *
 * No person is in it: who has the work is no cause the engine knows. It answers
 * what is, and not a "what if", which is for a person to try on the page. It
 * fits the assistant's 24,000 bytes because the chain and its lists are bounded
 * (`WHY_FIRST_STEPS` and its neighbours) and a title is cut.
 */
import type { RequestContext } from '@/app-layer/types';
import { workspaceTranslator } from '@/lib/i18n/workspace-text';
import type { WhyItemRef, WhyLate, WhyMissed } from '@/lib/pm/work-items/why-late';
import { headLine, linkLines, missedLine, noteLines, type WhyTeller } from '@/lib/pm/work-items/why-late-words';

import { resolveApiWorkItemId } from './api-v1';
import { getWhyItemLate, getWhyMilestoneLate } from './why-late';

const TITLE_MAX = 120;

const BASIS =
    'Days the project timeline computes today from start and due dates, blocking relations and working calendars. ' +
    'They are what the plan comes to if nothing changes, not a forecast.';

const named = ({ workItemId, key, title }: WhyItemRef) => ({ id: workItemId, key, title: title.length > TITLE_MAX ? `${title.slice(0, TITLE_MAX - 1)}…` : title });

export async function answerWhyLate(ctx: RequestContext, { about, id }: { about: 'work_item' | 'milestone'; id: string }) {
    const why = about === 'milestone' ? await getWhyMilestoneLate(ctx, id) : await getWhyItemLate(ctx, await resolveApiWorkItemId(ctx, id));
    return whyInWords(why, { t: await workspaceTranslator('en', 'modules.pm.whyLate'), date: (day) => day });
}

/** The panel's answer as facts and the panel's sentences. */
export function whyInWords(why: WhyLate, tell: WhyTeller) {
    const misses = (list: readonly WhyMissed[]) => list.map((m) => ({ dueDate: m.date, workingDaysLate: m.days, says: missedLine(tell, m) }));
    const notes = noteLines(tell, why);
    const { of, affected, lateItems, loop } = why;
    return {
        about: of.kind === 'ITEM' ? { workItem: named(of.item) } : { milestone: { id: of.milestoneId, name: of.name, projectKey: of.projectKey } },
        today: why.asOf,
        // Not `state`: the content guard reads that word as a key for a piece of its own envelope, and ends the run (`ai/guard/patterns.ts`).
        lateness: why.state,
        says: headLine(tell, why),
        endsOn: why.finishDate,
        misses: misses(why.missed),
        ...(affected ? { makesLate: { ...named(affected.item), endsOn: affected.finishDate, misses: misses(affected.missed) } } : {}),
        chain: why.chain.map((l) => ({
            ...named(l.item),
            startsOn: l.startDate,
            endsOn: l.finishDate,
            workingDays: l.workingDays,
            cause: l.reason,
            says: linkLines(tell, l, why.asOf).join(' '),
        })),
        ...(why.leftOut > 0 ? { leftOutInTheMiddle: why.leftOut } : {}),
        ...(lateItems ? { lateItems: { total: lateItems.total, items: lateItems.items.map((l) => ({ ...named(l.item), endsOn: l.finishDate, workingDaysLate: l.days })) } } : {}),
        ...(loop ? { loop: { items: loop.items.map(named), more: loop.more } } : {}),
        ...(notes.length > 0 ? { notes } : {}),
        basis: BASIS,
    };
}
