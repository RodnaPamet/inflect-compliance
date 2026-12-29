/**
 * Who may open the PM module's change-notice stream, and the periodic
 * re-check of who still may (Islestone; module map, F2d; Islestone's owner
 * decisions 424 and 425).
 *
 * Opening asks the module's gate and `pm.view`, a person (never an API key
 * or an agent: a notice is a hint for a browser tab), and a sign-in session.
 * What a stream holds of its person is its viewer, computed once: the notice
 * keys of the person's module role and the projects they see (8.4a: the person,
 * not their role; one short read as the stream opens). It holds no database
 * connection.
 *
 * The re-check runs every minute for every workspace with open streams: each
 * streamed person's context is rebuilt the way a job resolves a member
 * (`resolveMemberContext`: an ACTIVE membership, the workspace's held modules,
 * the module role; what all of them see is one short read), and a stream whose person left, lost `pm.view`, or whose
 * workspace stopped holding PM ends with `access`; one whose keys or projects
 * changed ends with `changed`, so the client reconnects with a new viewer. A guest of a
 * project (8.4f) holds no key of their own, so theirs are asked as the request that
 * opened the stream holds them ({@link asItOpened}). A revoked
 * sign-in session is refused when the stream renews (every 15 minutes, by the
 * route's own sign-in check), not by this re-check.
 *
 * Adapted from Islestone (`src/app-layer/usecases/change-notice-stream.ts`).
 */
import type { RequestContext } from '@/app-layer/types';
import { resolveMemberContext } from '@/app-layer/context-system';
import { sightOf } from '@/app-layer/policies/pm/project-visibility';
import { permissionsOfProjectGuest } from '@/lib/auth/project-guest';
import { forbidden, UnauthorizedError } from '@/lib/errors/types';
import { PM_GUEST_API } from '@/lib/modules/pm/contract/guest-routes';
import { moduleRoleOf } from '@/lib/permissions';
import { runInPmReadContext } from '@/lib/pm/db-context';
import { noticeReaches, pmNoticeKeysOf, type NoticeViewer } from '@/lib/pm/live/notice-filter';

import { assertPm } from './policy';

/** The reason a stream opened by something other than a signed-in person is refused with. */
export const STREAM_NOT_A_PERSON = 'NOT_A_PERSON';

/** What an open stream holds of its person: no database connection, a few hundred bytes. */
export interface StreamHolder {
    viewer: NoticeViewer;
}

/** Open a stream for the caller, or refuse. `sessionId` is the request's sign-in session, if any. */
export async function openChangeNoticeStream(ctx: RequestContext, sessionId: string | null): Promise<StreamHolder> {
    if (ctx.apiKeyId || ctx.agentId) {
        throw forbidden('The change-notice stream is opened by a signed-in person, not by an API key or an agent.', { reason: STREAM_NOT_A_PERSON });
    }
    if (!sessionId) throw new UnauthorizedError('A change-notice stream needs a sign-in session.');
    await assertPm(ctx, ['pm', 'view'], 'PmChangeNoticeStream');
    return { viewer: (await viewersOf([ctx])).get(ctx.userId)! };
}

/** Whom streams of one workspace write for, by person: the keys of their module role and the projects they see, by the same policy every read asks. */
async function viewersOf(contexts: readonly RequestContext[]): Promise<Map<string, NoticeViewer>> {
    const [any] = contexts;
    if (!any) return new Map();
    const sight = await runInPmReadContext(any, (db) => sightOf(db, any.tenantId, contexts.map((c) => ({ userId: c.userId, role: moduleRoleOf(c, 'PM') }))));
    return new Map(contexts.map((c) => [c.userId, { userId: c.userId, keys: pmNoticeKeysOf(c.appPermissions), visibility: sight.get(c.userId)! }]));
}

/** A rebuilt member with the keys a stream of theirs opens with: a guest's come from the list of what a guest may open. */
const asItOpened = (ctx: RequestContext): RequestContext =>
    moduleRoleOf(ctx, 'PM') === 'GUEST' ? { ...ctx, appPermissions: permissionsOfProjectGuest(ctx, PM_GUEST_API['change-notices']!.GET!) } : ctx;

/** Whether a rebuilt member still reads the module at all. */
const mayStream = (ctx: RequestContext): boolean =>
    (ctx.heldModules ?? []).includes('PM') && (ctx.appPermissions as unknown as Record<string, Record<string, boolean> | undefined>)?.pm?.view === true;

export type RecheckVerdict = 'ok' | 'access' | 'changed';

/** Rebuild a member's context, or `null` when they are no longer an ACTIVE member. */
export type ResolveMember = (tenantId: string, userId: string) => Promise<RequestContext | null>;

const defaultResolve: ResolveMember = (tenantId, userId) => resolveMemberContext({ tenantId, userId, job: 'pm-change-notice-recheck' });

/**
 * The re-check of one workspace's open streams: one resolution per person
 * streaming, whatever their number of tabs.
 */
export async function recheckChangeNoticeStreams(
    tenantId: string,
    holders: ReadonlyArray<StreamHolder>,
    resolve: ResolveMember = defaultResolve,
): Promise<RecheckVerdict[]> {
    if (holders.length === 0) return [];
    const people = [...new Set(holders.map((h) => h.viewer.userId))];
    const contexts = new Map<string, RequestContext | null>();
    for (const userId of people) {
        // guardrail-allow: n+1 — one resolution per person streaming in the workspace, once a minute (Islestone's ADR 0005 §4).
        const member = await resolve(tenantId, userId);
        contexts.set(userId, member && asItOpened(member));
    }
    const still = [...contexts.values()].filter((ctx): ctx is RequestContext => ctx !== null && mayStream(ctx));
    const viewers = await viewersOf(still);
    return holders.map((h): RecheckVerdict => {
        const now = viewers.get(h.viewer.userId);
        if (!now) return 'access';
        return JSON.stringify(now) === JSON.stringify(h.viewer) ? 'ok' : 'changed';
    });
}

export { noticeReaches };
