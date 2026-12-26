/**
 * Time waiting (Islestone module A22b; Islestone's
 * `usecases/analytics-waiting.ts`, same licensor; its owner decisions 76, 313,
 * 317, 329, 330, 332 and 335 to 337).
 *
 *   - **The record and the review rows are the source**: a field wait is a
 *     run of an item's recorded rows naming one person, or one firm (8.4h), in waiting on; a
 *     review wait is a reviewer's time asked on an open step (decision 317).
 *     Both count only while the item is live and its recorded project is in
 *     the scope and visible (decision 315), as elapsed working time on the
 *     item's own calendar (decision 313). Computed on every read by
 *     `domain/pm/analytics/waiting.ts`; nothing stored, cached or audited.
 *   - **The scope** is every other analytics read's (`resolveScope`: the
 *     list's filters, status filters set aside, the scope's calendar zone for
 *     its days), bounded by the flow's item limit (20,000) and 50,000 review
 *     spans in the window (422 `ANALYTICS_TOO_LARGE`, never cut).
 *   - **Who sees what** (decisions 329 and 335): every person with
 *     `pm_analytics.view` reads their own row; every party's row (and the one
 *     anonymous row of removed members) and the totals only with
 *     `pm_analytics.people`, absent otherwise, in any scope (the totals less
 *     one's own row would be another person's in a small scope). A caller who
 *     is not a person (an API key, an agent, a job) gets the frame alone: no
 *     row, no totals, and nothing is read (decisions 332 and 335).
 *   - **No figure per assignee** (decision 330): waits are grouped by whom an
 *     item waited on, never by its assignee.
 *
 * Never logs a person's figures. The waiting-now items' keys and titles come
 * with the record's statement, read under the caller's visibility; no
 * description, comment or response text.
 */
import { WorkingTimeMeter } from '@/app-layer/domain/pm/analytics/elapsed';
import { fieldWaits, reviewWaits, waitingFigures, type PartyWaits } from '@/app-layer/domain/pm/analytics/waiting';
import { formatKey } from '@/app-layer/domain/pm/work-item-key';
import { assertCanViewAnalytics, mayReadAnalyticsPeople, mayReadWaitingAsPerson } from '@/app-layer/policies/pm/analytics';
import { FirmRepository } from '@/app-layer/repositories/pm/FirmRepository';
import { PmMemberRepository } from '@/app-layer/repositories/pm/PmMemberRepository';
import { ReviewRepository } from '@/app-layer/repositories/pm/ReviewRepository';
import { WorkItemTransitionRepository } from '@/app-layer/repositories/pm/WorkItemTransitionRepository';
import type { RequestContext } from '@/app-layer/types';
import {
    ANALYTICS_FLOW_ITEM_LIMIT,
    ANALYTICS_REVIEW_SPAN_LIMIT,
    WAITING_NOW_LISTED,
    WAITING_NOW_LISTED_TOTAL,
    type WaitingParty,
    type WaitingPartyRow,
    type WaitingResponse,
} from '@/lib/pm/analytics/types';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { firmKey, firmOfKey } from '@/lib/pm/firms/firm';

import { resolveScope, tooLarge, type AnalyticsQuery } from './analytics';
import { assertMayFilterByGoals } from './work-item';

/** The one key every removed member's waits are grouped under (never a person's id). */
const FORMER = '\u0000former';

const ZERO: PartyWaits = { waited: 0, asReviewer: 0, items: 0, ended: { count: 0, p50: null, p85: null }, waitingNow: 0, now: [] };

/** Time waiting over the scope and window: the caller's row, and the totals and every party's row for `pm_analytics.people`. */
export async function getTimeWaiting(ctx: RequestContext, query: AnalyticsQuery, now: Date = new Date()): Promise<WaitingResponse> {
    await assertCanViewAnalytics(ctx);
    await assertMayFilterByGoals(ctx, query);
    const asPerson = mayReadWaitingAsPerson(ctx);
    const everyone = asPerson && mayReadAnalyticsPeople(ctx);
    return runInPmReadContext(ctx, async (db) => {
        const s = await resolveScope(db, ctx, query, now, { allCalendars: true });
        // Not a person: nothing per person and no totals (decisions 332 and 335), so nothing is read.
        if (!asPerson) return { ...s.frame, waitingNowCut: false };
        const empty = s.toDay < s.fromDay;
        // The review spans first (the review rows have one seam, ReviewRepository), then the record's segments of
        // the items in scope, those with a review span among them.
        const spans = empty ? [] : await ReviewRepository.reviewSpans(db, ctx, { start: s.start, asOf: s.asOf, itemIds: s.record.itemIds, take: ANALYTICS_REVIEW_SPAN_LIMIT + 1 });
        if (spans.length > ANALYTICS_REVIEW_SPAN_LIMIT) throw tooLarge('reviews', spans.length, ANALYTICS_REVIEW_SPAN_LIMIT);
        const read = empty
            ? { items: 0, segments: [], labels: new Map<string, { number: number; title: string; keyPrefix: string }>() }
            : await WorkItemTransitionRepository.waitSpans(db, ctx, s.record, {
                  start: s.start,
                  asOf: s.asOf,
                  itemLimit: ANALYTICS_FLOW_ITEM_LIMIT,
                  reviewItemIds: [...new Set(spans.map((sp) => sp.workItemId))],
                  openReviewItemIds: [...new Set(spans.filter((sp) => sp.end === null || sp.end > s.asOf.getTime()).map((sp) => sp.workItemId))],
              });
        if (read.items > ANALYTICS_FLOW_ITEM_LIMIT) throw tooLarge('items', read.items, ANALYTICS_FLOW_ITEM_LIMIT);

        const meters = new Map<string, WorkingTimeMeter>();
        const meterFor = (teamId: string) => {
            const cal = s.calendars.forTeam(teamId);
            let m = meters.get(cal.id);
            if (!m) {
                m = new WorkingTimeMeter({ compiled: cal.compiled, timeZone: cal.timeZone });
                meters.set(cal.id, m);
            }
            return m;
        };
        const R = s.asOf.getTime();
        const waits = [...fieldWaits(read.segments), ...reviewWaits(spans, read.segments, R)];

        // The parties: members by id (any status), every removed member as one row.
        // Without the people key the other parties are never named, so they are never looked up: an unread id stays its own key.
        const members = await PmMemberRepository.partiesOf(db, ctx, everyone ? [ctx.userId, ...waits.map((w) => w.party)] : [ctx.userId]);
        // Firms that items waited on (8.4h) are parties beside the people; a retired one keeps its name and its past.
        const firms = everyone ? await FirmRepository.namesOf(db, ctx, waits.flatMap((w) => firmOfKey(w.party) ?? [])) : new Map<string, string>();
        const firmOf = everyone ? await FirmRepository.firmNamesOfPeople(db, ctx, [...members.keys()]) : new Map<string, string>();
        const partyOf = (party: string) => ((!everyone && party !== ctx.userId) || firmOfKey(party) !== null || members.has(party) ? party : FORMER);
        const figures = waitingFigures(waits, read.segments, { start: s.start.getTime(), asOf: R }, meterFor, partyOf);

        // The rows shown, and their waiting-now items (keys and titles came with the record's statement).
        const shown: Array<[string, PartyWaits]> = [];
        if (everyone) shown.push(...[...figures.parties].filter(([k]) => k === FORMER || members.has(k) || firms.has(firmOfKey(k) ?? '')));
        else shown.push([ctx.userId, figures.parties.get(ctx.userId) ?? ZERO]);
        if (!shown.some(([k]) => k === ctx.userId)) shown.push([ctx.userId, ZERO]);
        let budget = WAITING_NOW_LISTED_TOTAL;
        let cut = false;
        const listed = new Map<string, PartyWaits['now']>();
        for (const [k, p] of shown) {
            const take = Math.min(WAITING_NOW_LISTED, p.now.length, budget);
            if (take < Math.min(WAITING_NOW_LISTED, p.now.length)) cut = true;
            listed.set(k, p.now.slice(0, take));
            budget -= take;
        }

        const rowOf = (k: string, p: PartyWaits): WaitingPartyRow => {
            const m = members.get(k);
            const firmId = firmOfKey(k);
            const from = firmOf.get(k);
            const party: WaitingParty =
                firmId !== null ? { kind: 'firm', firmId, name: firms.get(firmId)! } : k === FORMER || !m ? { kind: 'former' } : { kind: 'member', userId: k, name: m.name, active: m.active, ...(from ? { firm: from } : {}) };
            return {
                party,
                waited: p.waited,
                asReviewer: p.asReviewer,
                items: p.items,
                ended: p.ended,
                waitingNow: p.waitingNow,
                waitingNowItems: (listed.get(k) ?? []).flatMap((n) => {
                    const w = read.labels.get(n.workItemId);
                    return w ? [{ workItemId: n.workItemId, key: formatKey(w.keyPrefix, w.number), title: w.title, asReviewer: n.review, age: n.age }] : [];
                }),
            };
        };
        const byName = (a: WaitingPartyRow, b: WaitingPartyRow) => {
            const n = (r: WaitingPartyRow) => (r.party.kind === 'former' ? '\uffff' : (r.party.name ?? ''));
            return n(a) < n(b) ? -1 : n(a) > n(b) ? 1 : 0;
        };
        return {
            ...s.frame,
            // The totals only with the people key (decision 335).
            ...(everyone ? { totals: figures.totals } : {}),
            self: rowOf(ctx.userId, figures.parties.get(ctx.userId) ?? ZERO),
            ...(everyone ? { people: shown.map(([k, p]) => rowOf(k, p)).sort((a, b) => b.waited - a.waited || byName(a, b)) } : {}),
            waitingNowCut: cut,
            items: read.items,
        };
    });
}
