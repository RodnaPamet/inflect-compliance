/**
 * Who hears a PM change notice (Islestone; module map, F2d; Islestone's
 * owner decisions 424 and 428): the one place a stream decides, per
 * subscriber, whether a notice reaches it.
 *
 * A notice carries ids and nothing else, but even an id says something
 * happened, so each kind reaches only a viewer who could read the record it
 * names: the module key of its domain (`pm_work_items.view`, …), which come
 * from the person's role within the module (owner decision 802), and the
 * project's visibility. A cycle is its team's, over all its projects, so its
 * notice names none. A person's `access` and bell notices reach that person
 * alone. A kind this server does not know is never written.
 *
 * Client-safe and pure. Adapted from Islestone (`src/lib/live/notice-filter.ts`):
 * its permission keys are the module's here.
 */
import type { ChangeNotice } from './notice-schema';

/** The module keys a notice is judged by: each domain's `view`. */
export interface PmNoticeKeys {
    work_items: boolean;
    projects: boolean;
    cycles: boolean;
    views: boolean;
    pages: boolean;
    checklists: boolean;
    automations: boolean;
}

/** The stream's viewer, loaded once at connect. */
export interface NoticeViewer {
    userId: string;
    keys: PmNoticeKeys;
    /** `ALL`: every live project; `GRANTED`: these ids alone (a private project the person is not in is missing), and with `projectsOnly`, a guest's, nothing of no project (8.4f). */
    visibility: { kind: 'ALL' } | { kind: 'GRANTED'; projectIds: readonly string[]; projectsOnly?: true };
}

/** The viewer's notice keys, read from a permission set's module domains. */
export function pmNoticeKeysOf(permissions: unknown): PmNoticeKeys {
    const view = (domain: string): boolean => {
        const set = (permissions as Record<string, Record<string, boolean> | undefined> | null | undefined)?.[domain];
        return set?.view === true;
    };
    return {
        work_items: view('pm_work_items'),
        projects: view('pm_projects'),
        cycles: view('pm_cycles'),
        views: view('pm_views'),
        pages: view('pm_pages'),
        checklists: view('pm_checklists'),
        automations: view('pm_automations'),
    };
}

function sees(viewer: NoticeViewer, projectId: string): boolean {
    return viewer.visibility.kind === 'ALL' || viewer.visibility.projectIds.includes(projectId);
}

/** The same of a record that may belong to no project: the workspace's own reaches everybody but a guest. */
const seesOrNone = (viewer: NoticeViewer, projectId: string | undefined): boolean =>
    projectId === undefined ? viewer.visibility.kind === 'ALL' || !viewer.visibility.projectsOnly : sees(viewer, projectId);

export function noticeReaches(notice: ChangeNotice, viewer: NoticeViewer): boolean {
    const k = viewer.keys;
    switch (notice.kind) {
        case 'access':
        case 'notification':
            return notice.userId === viewer.userId;
        case 'workItem':
            return k.work_items && (sees(viewer, notice.projectId) || (notice.fromProjectId !== undefined && sees(viewer, notice.fromProjectId)));
        case 'workItemOrder':
        case 'workItemPart':
        case 'resync':
            return k.work_items && sees(viewer, notice.projectId);
        case 'project':
            return k.projects && sees(viewer, notice.id);
        case 'milestone':
            return k.projects && sees(viewer, notice.projectId);
        case 'cycle':
            return k.cycles;
        case 'savedView':
            return k.views && (notice.userId === undefined || notice.userId === viewer.userId) && seesOrNone(viewer, notice.projectId);
        case 'page':
        case 'pageTree':
            return k.pages && seesOrNone(viewer, notice.projectId);
        case 'checklist':
            return k.checklists && seesOrNone(viewer, notice.projectId);
        case 'checklistRecord':
            return k.checklists && sees(viewer, notice.projectId);
        case 'automationRule':
            return k.automations && seesOrNone(viewer, notice.projectId);
        default: {
            const unknown: never = notice;
            void unknown;
            return false;
        }
    }
}
