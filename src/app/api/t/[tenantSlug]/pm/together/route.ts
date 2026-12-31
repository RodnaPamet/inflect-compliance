/**
 * The reads one screen of the module opens with, in one request (load, H8). One `read`
 * parameter each (`src/lib/modules/pm/contract/reads-together.ts` lists what may travel),
 * answered in the same order with what that read's own route answers.
 *
 * Every read goes through its own route's handler with a request of its own path, so its
 * permission key, the module's gate, a guest's level and project visibility are asked read
 * by read, as if it had come alone. What is saved is the asking itself: who is signed in
 * and what they hold is found out once for the request (`askTogether`), and the reads run
 * one after another through one database transaction (`readsInTurn`). The door asks only
 * `pm.view`, a person, and a budget by the number of reads.
 */
import { NextRequest, NextResponse } from 'next/server';

import { GET as cycles } from '../cycles/route';
import { GET as delegatesInUse } from '../delegates/in-use/route';
import { GET as delegates } from '../delegates/route';
import { GET as inbox } from '../inbox/route';
import { GET as unreadCount } from '../inbox/unread-count/route';
import { GET as intakeCount } from '../intake/requests/count/route';
import { GET as labels } from '../labels/route';
import { GET as members } from '../members/route';
import { GET as pageAttachments } from '../pages/[pageId]/attachments/route';
import { GET as pageComments } from '../pages/[pageId]/comments/route';
import { GET as pageMentions } from '../pages/[pageId]/mentions/route';
import { GET as pageWatch } from '../pages/[pageId]/watch/route';
import { GET as page } from '../pages/[pageId]/route';
import { GET as pages } from '../pages/route';
import { GET as projectCustomFields } from '../projects/[projectId]/custom-fields/route';
import { GET as projectItemTemplates } from '../projects/[projectId]/item-templates/route';
import { GET as projectMilestones } from '../projects/[projectId]/milestones/route';
import { GET as projectRecipientLists } from '../projects/[projectId]/recipient-lists/route';
import { GET as project } from '../projects/[projectId]/route';
import { GET as projectTypeFields } from '../projects/[projectId]/type-fields/route';
import { GET as projects } from '../projects/route';
import { GET as teams } from '../teams/route';
import { GET as timer } from '../time-entries/timer/route';
import { GET as views } from '../views/route';
import { GET as workItemTypes } from '../work-item-types/route';
import { GET as itemActivity } from '../work-items/[workItemId]/activity/route';
import { GET as itemAncestry } from '../work-items/[workItemId]/ancestry/route';
import { GET as itemAttachments } from '../work-items/[workItemId]/attachments/route';
import { GET as itemChecklistRecords } from '../work-items/[workItemId]/checklist-records/route';
import { GET as itemComments } from '../work-items/[workItemId]/comments/route';
import { GET as itemDelegate } from '../work-items/[workItemId]/delegate/route';
import { GET as itemLinks } from '../work-items/[workItemId]/links/route';
import { GET as itemPages } from '../work-items/[workItemId]/pages/route';
import { GET as itemRecurrence } from '../work-items/[workItemId]/recurrence/route';
import { GET as itemRelations } from '../work-items/[workItemId]/relations/route';
import { GET as itemReview } from '../work-items/[workItemId]/review/route';
import { GET as item } from '../work-items/[workItemId]/route';
import { GET as subItems } from '../work-items/[workItemId]/sub-items/route';
import { GET as itemTime } from '../work-items/[workItemId]/time/route';
import { GET as itemWatchers } from '../work-items/[workItemId]/watchers/route';
import { GET as itemByKey } from '../work-items/by-key/[key]/route';
import { GET as itemRefs } from '../work-items/refs/route';
import { GET as items } from '../work-items/route';
import { GET as workload } from '../workload/route';

import { withApiErrorHandling } from '@/lib/errors/api';
import { badRequest, forbidden } from '@/lib/errors/types';
import { READS_TOGETHER_MAX, READS_TOGETHER_PARAM, readTogetherOf, type ReadTogether } from '@/lib/modules/pm/contract/reads-together';
import { requirePermission } from '@/lib/security/permission-middleware';
import { readsInTurn } from '@/lib/db/shared-read';
import { PM_READS_TOGETHER_LIMIT } from '@/lib/security/rate-limit';
import { enforceRateLimit, isRateLimitBypassed } from '@/lib/security/rate-limit-middleware';
import { askTogether } from '@/lib/server/request-once';

/** The parameters in a folder's name: `work-items/[workItemId]/links` has `workItemId`. */
type ParamIn<Folder extends string> = Folder extends `${string}[${infer Name}]${infer Rest}` ? Name | ParamIn<Rest> : never;
type Reader<Param extends string> = (req: NextRequest, args: { params: Promise<{ [P in 'tenantSlug' | Param]: string }> }) => Promise<Response>;

const READERS: { readonly [Read in ReadTogether]: Reader<ParamIn<Read>> } = {
    'work-items': items,
    'work-items/refs': itemRefs,
    'work-items/by-key/[key]': itemByKey,
    'work-items/[workItemId]': item,
    'work-items/[workItemId]/activity': itemActivity,
    'work-items/[workItemId]/ancestry': itemAncestry,
    'work-items/[workItemId]/attachments': itemAttachments,
    'work-items/[workItemId]/checklist-records': itemChecklistRecords,
    'work-items/[workItemId]/comments': itemComments,
    'work-items/[workItemId]/delegate': itemDelegate,
    'work-items/[workItemId]/links': itemLinks,
    'work-items/[workItemId]/pages': itemPages,
    'work-items/[workItemId]/recurrence': itemRecurrence,
    'work-items/[workItemId]/relations': itemRelations,
    'work-items/[workItemId]/review': itemReview,
    'work-items/[workItemId]/sub-items': subItems,
    'work-items/[workItemId]/time': itemTime,
    'work-items/[workItemId]/watchers': itemWatchers,
    projects,
    'projects/[projectId]': project,
    'projects/[projectId]/custom-fields': projectCustomFields,
    'projects/[projectId]/item-templates': projectItemTemplates,
    'projects/[projectId]/milestones': projectMilestones,
    'projects/[projectId]/recipient-lists': projectRecipientLists,
    'projects/[projectId]/type-fields': projectTypeFields,
    pages,
    'pages/[pageId]': page,
    'pages/[pageId]/attachments': pageAttachments,
    'pages/[pageId]/comments': pageComments,
    'pages/[pageId]/mentions': pageMentions,
    'pages/[pageId]/watch': pageWatch,
    cycles,
    delegates,
    'delegates/in-use': delegatesInUse,
    inbox,
    'inbox/unread-count': unreadCount,
    'intake/requests/count': intakeCount,
    labels,
    members,
    teams,
    'time-entries/timer': timer,
    views,
    'work-item-types': workItemTypes,
    workload,
};

/** What belongs to the whole request and not to one read of it. */
const NOT_OF_ONE_READ = ['if-none-match', 'if-modified-since', 'range'];

const UNKNOWN = 'null';

/** One read's answer as text, for the array: its route's status and body, or `null` for a read this server does not carry. */
async function answerTo(asked: string, req: NextRequest, headers: Headers, tenantSlug: string): Promise<string> {
    const query = asked.indexOf('?');
    const known = readTogetherOf(query === -1 ? asked : asked.slice(0, query));
    if (!known) return UNKNOWN;
    const reader = READERS[known.read] as Reader<string>;
    const answer = await reader(new NextRequest(new URL(`./${asked}`, req.url), { headers }), { params: Promise.resolve({ ...known.params, tenantSlug }) });
    if (!answer.headers.get('content-type')?.startsWith('application/json')) return UNKNOWN;
    return `{"status":${answer.status},"body":${await answer.text()}}`;
}

const readTogether = requirePermission<{ tenantSlug: string }>('pm.view', async (req, { params }, ctx) => {
    if (ctx.apiKeyId || ctx.agentId) throw forbidden('Several reads in one request are for a signed-in person, not for an API key or an agent.', { reason: 'READS_TOGETHER_NOT_A_PERSON' });
    const asked = req.nextUrl.searchParams.getAll(READS_TOGETHER_PARAM);
    if (asked.length === 0 || asked.length > READS_TOGETHER_MAX) throw badRequest(`Ask for at least one read and at most ${READS_TOGETHER_MAX}.`, { reason: 'READS_TOGETHER_COUNT' });
    if (!isRateLimitBypassed()) {
        const { response } = enforceRateLimit(req, { scope: 'pm-reads-together', config: PM_READS_TOGETHER_LIMIT, userId: `${ctx.tenantId}:${ctx.userId}`, units: asked.length });
        if (response) return response;
    }

    const headers = new Headers(req.headers);
    for (const name of NOT_OF_ONE_READ) headers.delete(name);
    const answers: string[] = [];
    for (const read of asked) {
        // Somebody who has left the screen waits for none of the rest.
        if (req.signal.aborted) break;
        // One read of the screen after another, on one connection, at most READS_TOGETHER_MAX.
        answers.push(await answerTo(read, req, headers, params.tenantSlug));
    }
    return new NextResponse(`{"answers":[${answers.join(',')}]}`, { headers: { 'content-type': 'application/json' } });
});

export const GET = withApiErrorHandling((req: NextRequest, args: { params: Promise<{ tenantSlug: string }> }) => askTogether(() => readsInTurn(() => readTogether(req, args))));
