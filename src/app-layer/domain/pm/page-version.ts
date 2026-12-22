/**
 * A PM page's versions: when one is made and which automatic ones are kept
 * (Islestone module A27a; Islestone's `src/app-layer/domain/page-version.ts`,
 * sub-phase 4.1e, same licensor; its ADR 0015 §4, owner decisions 348 and 349).
 *
 * Pure: no database, no clock (the caller passes `now`). Two rules:
 *
 *   - `planPageVersions`: what the store path writes beside one store. A
 *     version holds the page's validated `contentJson` (decision 348); a
 *     canvas's also names whose Yjs state it keeps (`stateFrom`, A30b, its
 *     decision 395): the state its content was projected from.
 *       * Quiet: when a store arrives 10 minutes or more after the previous
 *         one (the audit window, ADR 0005 §6.11) and changes the content,
 *         the content that previous store left is recorded as an AUTOMATIC
 *         version, dated when it was stored, naming the people who edited
 *         since the last version. It is written when the next session starts
 *         rather than when the first one ends, because nothing runs when a
 *         session goes quiet; until then the page's current content is that
 *         content, shown as "Current".
 *       * Hourly: while a session goes on, the new content is recorded once
 *         an hour has passed since the session began or since the newest
 *         version, whichever is later.
 *       * Requested: a `BEFORE_RESTORE` version records what the page held
 *         just before a restore replaced it; a `SAVED` version records the
 *         content of this store with the person's name for it.
 *       * An automatic version is never written with the content of the
 *         version before it (identical content makes no automatic version).
 *   - `automaticVersionsToDelete`: the compaction's thinning. Every
 *     automatic version for 7 days, then the last of each UTC day up to 90
 *     days, then the last of each ISO week (UTC), and never more than 500 a
 *     page (decision 362's cap, the newest kept). Saved and before-restore
 *     versions are never thinned (the caller passes automatic ones only).
 */
import type { PageVersionOrigin } from '@/lib/pm/pages/versions';

/** A store this long after the previous one starts a new editing session. */
export const PAGE_VERSION_QUIET_MS = 10 * 60_000;
/** While a session goes on, at most one automatic version this often. */
export const PAGE_VERSION_HOURLY_MS = 60 * 60_000;
/** At most this many people are named as a version's contributors. */
export const PAGE_VERSION_CONTRIBUTORS_MAX = 100;
/** Every automatic version is kept this many days. */
export const PAGE_VERSION_KEEP_ALL_DAYS = 7;
/** Then the last of each day, up to this age; then the last of each week. */
export const PAGE_VERSION_DAILY_DAYS = 90;
/** At most this many automatic versions a page (decision 362). */
export const PAGE_VERSION_AUTOMATIC_CAP = 500;

/** The projection of an empty page (`projectDocumentJson` of no content). */
export const EMPTY_PAGE_CONTENT_JSON = JSON.stringify({ type: 'doc', content: [{ type: 'paragraph' }] });

/** What a person asked the store to record (through the collaboration server's private port). */
export type PageVersionRequest =
    | { origin: 'SAVED'; actorUserId: string; name: string | null }
    | {
          origin: 'BEFORE_RESTORE';
          actorUserId: string;
          /** The page's content just before the restore replaced it. */
          beforeContentJson: string;
          /** A canvas's Yjs state (base64) at that moment (A30b); absent on a text page. */
          beforeState?: string;
          /** Who had edited the live document since its last store, before the restore. */
          editorsBefore: readonly string[];
          /** The version the page was restored to. */
          restored: { id: string; number: number };
      };

export interface PageVersionPlanInput {
    now: Date;
    /** When the previous store was written (`Page.contentUpdatedAt`); `null` before the first. */
    prevStoreAt: Date | null;
    /** The content the previous store left; `null` when none was projected. */
    prevContentJson: string | null;
    /** This store's content; `null` when the state did not project. */
    newContentJson: string | null;
    editingSince: Date | null;
    /** Who edited since the newest version (`PageContent.contributorIds`). */
    accumulated: readonly string[];
    /** Who edited in this store. */
    storeContributors: readonly string[];
    /** The page's newest version, of any origin. */
    newest: { contentJson: string; createdAt: Date } | null;
    requests: readonly PageVersionRequest[];
}

export interface PlannedPageVersion {
    origin: PageVersionOrigin;
    contentJson: string;
    createdAt: Date;
    createdByUserId: string | null;
    contributorIds: string[];
    name: string | null;
    /** Whose state a canvas's version keeps (A30b): the previous store's, this store's or the request's. A text page keeps none. */
    stateFrom: 'previous' | 'new' | 'request';
    /** The index in `requests` this version answers; absent for an automatic one. */
    request?: number;
}

export interface PageVersionPlan {
    versions: PlannedPageVersion[];
    /** `PageContent.editingSince` after this store. */
    editingSince: Date | null;
    /** `PageContent.contributorIds` after this store. */
    contributorIds: string[];
}

function union(...lists: ReadonlyArray<readonly string[]>): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const list of lists) {
        for (const id of list) {
            if (seen.has(id) || out.length >= PAGE_VERSION_CONTRIBUTORS_MAX) continue;
            seen.add(id);
            out.push(id);
        }
    }
    return out;
}

/** What the store path writes beside one store (module docblock). */
export function planPageVersions(input: PageVersionPlanInput): PageVersionPlan {
    const now = input.now;
    const versions: PlannedPageVersion[] = [];
    let newestContent = input.newest?.contentJson ?? null;
    let newestAt = input.newest?.createdAt ?? null;
    const push = (v: PlannedPageVersion) => {
        versions.push(v);
        newestContent = v.contentJson;
        newestAt = v.createdAt;
    };
    let accumulated = union(input.accumulated);

    const quiet = input.prevStoreAt === null || now.getTime() - input.prevStoreAt.getTime() >= PAGE_VERSION_QUIET_MS;
    const changed = input.newContentJson !== null && input.newContentJson !== input.prevContentJson;
    const restore = input.requests.find((r): r is Extract<PageVersionRequest, { origin: 'BEFORE_RESTORE' }> => r.origin === 'BEFORE_RESTORE');

    // The content the last session left, recorded as this one starts.
    if (
        quiet &&
        changed &&
        input.prevStoreAt !== null &&
        input.prevContentJson !== null &&
        input.prevContentJson !== newestContent &&
        // A restore's own version records the same content.
        restore?.beforeContentJson !== input.prevContentJson
    ) {
        push({ origin: 'AUTOMATIC', contentJson: input.prevContentJson, createdAt: input.prevStoreAt, createdByUserId: null, contributorIds: accumulated, name: null, stateFrom: 'previous' });
        accumulated = [];
    }

    let editingSince = changed ? (quiet ? now : (input.editingSince ?? now)) : input.editingSince;

    input.requests.forEach((r, request) => {
        if (r.origin === 'BEFORE_RESTORE') {
            push({
                origin: 'BEFORE_RESTORE',
                contentJson: r.beforeContentJson,
                createdAt: now,
                createdByUserId: r.actorUserId,
                contributorIds: union(accumulated, r.editorsBefore),
                name: null,
                stateFrom: 'request',
                request,
            });
            // What follows the restore is the restorer's change.
            accumulated = [r.actorUserId];
        } else {
            push({
                origin: 'SAVED',
                contentJson: input.newContentJson ?? input.prevContentJson ?? EMPTY_PAGE_CONTENT_JSON,
                createdAt: now,
                createdByUserId: r.actorUserId,
                contributorIds: union(accumulated, input.storeContributors),
                name: r.name,
                stateFrom: input.newContentJson !== null ? 'new' : 'previous',
                request,
            });
            accumulated = [];
        }
        editingSince = now;
    });

    if (input.requests.length === 0) {
        accumulated = union(accumulated, input.storeContributors);
        // At most hourly while a session goes on.
        const since = Math.max(editingSince?.getTime() ?? now.getTime(), (newestAt as Date | null)?.getTime() ?? 0);
        if (!quiet && changed && input.newContentJson !== newestContent && now.getTime() - since >= PAGE_VERSION_HOURLY_MS) {
            push({ origin: 'AUTOMATIC', contentJson: input.newContentJson as string, createdAt: now, createdByUserId: null, contributorIds: accumulated, name: null, stateFrom: 'new' });
            accumulated = [];
        }
    }

    return { versions, editingSince, contributorIds: accumulated };
}

const DAY_MS = 86_400_000;

/** The ISO week of a UTC instant, as `YYYY-Www` (the Thursday rule). */
export function isoWeekKey(at: Date): string {
    const d = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
    const weekday = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - weekday);
    const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
    const week = Math.ceil(((d.getTime() - yearStart) / DAY_MS + 1) / 7);
    return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

/**
 * Which of a page's AUTOMATIC versions the compaction deletes (module
 * docblock). `versions` are that page's automatic versions; the answer is
 * their ids, in no particular order.
 */
export function automaticVersionsToDelete(versions: ReadonlyArray<{ id: string; number: number; createdAt: Date }>, now: Date): string[] {
    const newestFirst = [...versions].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.number - a.number);
    const keepAllAfter = now.getTime() - PAGE_VERSION_KEEP_ALL_DAYS * DAY_MS;
    const dailyAfter = now.getTime() - PAGE_VERSION_DAILY_DAYS * DAY_MS;
    const buckets = new Set<string>();
    const kept: string[] = [];
    const deleted: string[] = [];
    for (const v of newestFirst) {
        const t = v.createdAt.getTime();
        let keep: boolean;
        if (t >= keepAllAfter) keep = true;
        else {
            const bucket = t >= dailyAfter ? `d:${v.createdAt.toISOString().slice(0, 10)}` : `w:${isoWeekKey(v.createdAt)}`;
            keep = !buckets.has(bucket);
            buckets.add(bucket);
        }
        if (keep && kept.length < PAGE_VERSION_AUTOMATIC_CAP) kept.push(v.id);
        else deleted.push(v.id);
    }
    return deleted;
}
