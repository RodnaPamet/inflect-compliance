/**
 * Tell a workspace's owners and admins what a module's commercial term is
 * doing (Inflect Business P12.2c): a trial ending, a grace running, the
 * module read-only, suspended or ended, the export closing.
 *
 * The notice is decided by `moduleNoticesOf` (`src/lib/billing/module-lifecycle.ts`)
 * once per organization and module; this file sends it to every workspace
 * the module was given (`readModuleTermAudience`). A workspace that switched
 * the module off is told only about the export, which its opt-out does not
 * close: its records are still its own to take.
 *
 * One bell per ACTIVE owner or admin of a live workspace, at most
 * `MAX_RECIPIENTS_PER_WORKSPACE` of them, oldest membership first. The type
 * is `GENERAL`, as the SCIM notice's is: a new `NotificationType` value would
 * need two deploys. The row names no module (`sourceModule` NULL), because
 * it is about the organization's purchase, not a module's record, and must
 * still show once the module is no longer held. The dedupe key carries the
 * notice's anchor (the stored date that names it), so a daily job tells each
 * person once per notice, and a second failed payment or a second suspension
 * tells them again.
 */
import { prisma } from '@/lib/prisma';
import { runWithAuditContext } from '@/lib/audit-context';
import { publishNotificationEvent } from '@/lib/notifications/notification-bus';
import {
    stockNotificationText,
    stockNotificationTitle,
    type StockNotificationKind,
} from '@/lib/notifications/stock-notifications';
import {
    noticeConcernsExport,
    type ModuleNotice,
    type ModuleNoticeKind,
} from '@/lib/billing/module-lifecycle';
import { MODULE_NAMES } from '@/lib/modules/gate';
import type { ModuleTermAudienceWorkspace } from '@/lib/server/module-grants.server';
import { insertedNotificationIds } from './inserted-ids';

/** As `resolveAgenticRecipients` bounds a broadcast: never a mail bomb. */
export const MAX_RECIPIENTS_PER_WORKSPACE = 50;

const STOCK_KIND: Readonly<Record<ModuleNoticeKind, StockNotificationKind>> = {
    TRIAL_ENDING: 'MODULE_TRIAL_ENDING',
    TRIAL_GRACE: 'MODULE_TRIAL_GRACE',
    PAYMENT_GRACE: 'MODULE_PAYMENT_GRACE',
    READ_ONLY: 'MODULE_READ_ONLY',
    READ_ONLY_UNTIL_PAID: 'MODULE_READ_ONLY_UNTIL_PAID',
    SUSPENDED: 'MODULE_SUSPENDED',
    ENDED: 'MODULE_ENDED',
    EXPORT_CLOSING: 'MODULE_EXPORT_CLOSING',
};

/** The calendar day a notice tells, as the bell shows it. */
function dayOf(at: Date): string {
    return at.toISOString().slice(0, 10);
}

/** The words of one notice: what every recipient's row stores. */
export function moduleNoticeWords(notice: ModuleNotice): { readonly title: string; readonly message: string } {
    const kind = STOCK_KIND[notice.kind];
    const params = { module: MODULE_NAMES[notice.module], date: notice.date === null ? '' : dayOf(notice.date) };
    return { title: stockNotificationTitle(kind, params), message: stockNotificationText(kind, params) };
}

/** The dedupe key of one notice to one person in one workspace. */
export function moduleNoticeDedupeKey(
    organizationId: string,
    notice: ModuleNotice,
    tenantId: string,
    userId: string,
): string {
    return `MODULE_LIFECYCLE:${organizationId}:${notice.module}:${notice.kind}:${notice.anchor.toISOString()}:${tenantId}:${userId}`;
}

/** Whether a workspace is told a notice: given the module, and holding it or owed the export. */
export function workspaceIsTold(workspace: ModuleTermAudienceWorkspace, notice: ModuleNotice): boolean {
    if (!workspace.granted.includes(notice.module)) return false;
    return noticeConcernsExport(notice.kind) || !workspace.optedOut.includes(notice.module);
}

/**
 * Write one organization's notices to the workspaces told them. Returns how
 * many rows were written (a notice already sent is not written again).
 */
export async function notifyModuleTermNotices(input: {
    readonly organizationId: string;
    readonly notices: readonly ModuleNotice[];
    readonly workspaces: readonly ModuleTermAudienceWorkspace[];
}): Promise<{ readonly written: number }> {
    let written = 0;
    for (const workspace of input.workspaces) {
        const told = input.notices.filter((n) => workspaceIsTold(workspace, n));
        if (told.length === 0) continue;
        // One bounded read per workspace, one write per workspace: an
        // organization has at most `MODULE_TERM_AUDIENCE_WORKSPACE_CAP` of them.
        written += await runWithAuditContext( // guardrail-allow: n+1 — one membership read per workspace told, capped by the audience read
            { tenantId: workspace.id, requestId: 'job:module-subscription-lifecycle', source: 'module-subscription-lifecycle' },
            () => notifyWorkspace(input.organizationId, workspace.id, told),
        );
    }
    return { written };
}

async function notifyWorkspace(organizationId: string, tenantId: string, notices: readonly ModuleNotice[]): Promise<number> {
    const people = await prisma.tenantMembership.findMany({
        where: {
            tenantId,
            role: { in: ['OWNER', 'ADMIN'] },
            status: 'ACTIVE',
            tenant: { deletedAt: null },
        },
        select: { userId: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: MAX_RECIPIENTS_PER_WORKSPACE,
    });
    if (people.length === 0) return 0;

    const all = notices.flatMap((notice) => {
        const { title, message } = moduleNoticeWords(notice);
        return people.map((p) => ({
            tenantId,
            userId: p.userId,
            type: 'GENERAL' as const,
            title,
            message,
            linkUrl: null,
            dedupeKey: moduleNoticeDedupeKey(organizationId, notice, tenantId, p.userId),
        }));
    });
    // The job runs daily, so most notices were already sent: leave those out
    // first, so that the push below announces only rows this pass wrote.
    const sent = await insertedNotificationIds(prisma, tenantId, all.map((r) => r.dedupeKey));
    const rows = all.filter((r) => !sent.has(r.dedupeKey));
    if (rows.length === 0) return 0;
    const res = await prisma.notification.createMany({ data: rows, skipDuplicates: true });

    // Published only on a real write, each event carrying the row's own id
    // (#5305): an event for a row the dedupe key refused would show a
    // notification the bell's list does not hold.
    if (res.count > 0) {
        const inserted = await insertedNotificationIds(prisma, tenantId, rows.map((r) => r.dedupeKey));
        for (const r of rows) {
            const row = inserted.get(r.dedupeKey);
            if (!row) continue;
            publishNotificationEvent(tenantId, r.userId, {
                id: row.id,
                type: 'GENERAL',
                title: r.title,
                message: r.message,
                read: false,
                linkUrl: null,
                createdAt: row.createdAt.toISOString(),
            });
        }
    }
    return res.count;
}
