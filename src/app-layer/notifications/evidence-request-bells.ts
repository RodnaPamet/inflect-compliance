/**
 * A person's bell for one evidence request (Infleqt Audit 4Uk, #6454; owner
 * decisions 143-147): how every bell writer of a request reads it. The one
 * writer is `usecases/evidence-request-bells.ts`.
 *
 *   - No row: the default. Today's rules decide (the kind's audience, the
 *     general status switch of decision 69, comments to the people on it).
 *   - ON: every step and every comment of the request reaches the person,
 *     whatever their general switch says. Due reminders and a failed release
 *     are not steps, so they still reach only the people on the request.
 *   - OFF: nothing from the request reaches the person.
 *
 * A choice counts only while it is a firm member's who may still read the
 * request: ACTIVE, holding `audits.view`, and not a Client or an External
 * auditor. So a Client asked to answer is always told, and somebody who left
 * or lost the read hears nothing through an old ON.
 *
 * And only in the audit edition (decision 168): elsewhere nobody is offered
 * the switch, so a choice stored there is read as none, or it would silence or
 * subscribe somebody through a control they cannot see.
 */
import type { PrismaClient } from '@prisma/client';

import { computePermissions } from '@/lib/tenant-context';
import { readTenantEdition } from '@/lib/edition/tenant-edition';
import { getPermissionsForRole, parsePermissionsJson } from '@/lib/permissions';
import type { PrismaTx } from '@/lib/db-context';

/** The choices standing on one request. */
export interface RequestBellChoices {
    on: ReadonlySet<string>;
    off: ReadonlySet<string>;
}

const NONE: RequestBellChoices = { on: new Set(), off: new Set() };

/** The roles that never hold a bell choice: they hear a request only through their own namespace. */
const CONFINED_ROLES = new Set(['CLIENT', 'EXTERNAL_AUDITOR']);

type BellReader = Pick<PrismaClient, 'auditEvidenceRequestBell' | 'tenantMembership'> | PrismaTx;

/**
 * The standing choices of every request named, each kept only while its person
 * may still read the request. Three reads at most for any number of requests,
 * one when nobody chose; a request nobody chose for is absent from the map
 * (read it with `choicesOf`), as every request is outside the audit edition.
 */
export async function readRequestBellChoices(
    db: BellReader,
    tenantId: string,
    requestIds: readonly string[],
): Promise<Map<string, RequestBellChoices>> {
    const ids = [...new Set(requestIds)];
    if (ids.length === 0) return new Map();
    const rows = await db.auditEvidenceRequestBell.findMany({
        where: { tenantId, requestId: { in: ids } },
        select: { requestId: true, userId: true, bellOn: true },
        // guardrail-allow: unbounded — one row per person per request, over requests already capped by the caller
    });
    if (rows.length === 0) return new Map();
    if ((await readTenantEdition({ tenantId })) !== 'AUDIT') return new Map();

    const people = [...new Set(rows.map((r) => r.userId))];
    const memberships = await db.tenantMembership.findMany({
        where: { tenantId, userId: { in: people }, status: 'ACTIVE' },
        select: { userId: true, role: true, customRole: { select: { baseRole: true, permissionsJson: true } } },
        take: people.length,
    });
    const readers = new Set(
        memberships
            .filter((m) => {
                if (CONFINED_ROLES.has(m.role)) return false;
                const role = m.customRole?.baseRole ?? m.role;
                const app = m.customRole
                    ? parsePermissionsJson(m.customRole.permissionsJson, m.customRole.baseRole)
                    : getPermissionsForRole(m.role);
                return computePermissions(role).canRead && app.audits?.view === true;
            })
            .map((m) => m.userId),
    );

    const out = new Map<string, { on: Set<string>; off: Set<string> }>();
    for (const row of rows) {
        if (!readers.has(row.userId)) continue;
        const entry = out.get(row.requestId) ?? { on: new Set<string>(), off: new Set<string>() };
        (row.bellOn ? entry.on : entry.off).add(row.userId);
        out.set(row.requestId, entry);
    }
    return out;
}

/** The choices on one request, or none. */
export function choicesOf(map: ReadonlyMap<string, RequestBellChoices>, requestId: string): RequestBellChoices {
    return map.get(requestId) ?? NONE;
}

/**
 * The people a bell of this request reaches: today's audience without anybody
 * who switched the request's bell off, plus, for a step or a comment, anybody
 * who switched it on. Never the actor. Each once, in a stable order.
 */
export function applyRequestBells(
    base: readonly string[],
    choices: RequestBellChoices,
    opts: { subscribersHear: boolean; actorUserId: string | null },
): string[] {
    const people = new Set(base.filter((id) => !choices.off.has(id)));
    if (opts.subscribersHear) for (const id of choices.on) people.add(id);
    if (opts.actorUserId) people.delete(opts.actorUserId);
    return [...people].sort();
}
