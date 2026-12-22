/**
 * Whether an account in a CONNECTED_APP or LEGACY_APP campaign is a given
 * person's own.
 *
 * A member campaign compares two user ids. A directory or application account
 * carries none, so the comparison is by the person's address, against every
 * address the account is KNOWN to belong to:
 *
 *   - the account's own address, as frozen in the subject's snapshot;
 *   - the work address of the employee it was linked to when it was frozen;
 *   - the work address of the employee it is linked to now: the directory
 *     link, or an application account's confirmed alias.
 *
 * Only a known link counts. A pairing a sync has contradicted, a suggested
 * match nobody confirmed, and an account linked to nobody are not evidence of
 * whose account it is, so none of them makes a row somebody's own.
 *
 * Addresses are compared through `emailKey`, the rule the links themselves are
 * made with. READS ONLY: the link tables belong to the identity sync and the
 * reviewer actions.
 */
import type { PrismaTx } from '@/lib/db-context';
import { emailKey } from '@/lib/identity/email-key';
import type { RequestContext } from '../types';

export interface OwnAccountQuestion {
    readonly id: string;
    readonly connectedAccountId: string | null;
    readonly snapshotJson: unknown;
    /** Who is asking to decide the row, or who decided it. Null is nobody. */
    readonly userId: string | null;
}

type Json = Record<string, unknown>;

function objectOf(value: unknown): Json {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
}

function text(value: unknown): string | null {
    return typeof value === 'string' && value.length > 0 ? value : null;
}

/** The addresses the frozen subject itself vouches for. */
function frozenAddressesOf(snapshotJson: unknown): (string | null)[] {
    const snap = objectOf(snapshotJson);
    const hr = objectOf(snap.hr);
    // An application account's `hr` block is also filled in for a suggestion.
    const suggestedOnly = 'resolution' in snap && objectOf(snap.resolution).outcome !== 'LINKED';
    const linked = hr.contradicted !== true && !suggestedOnly;
    return [text(snap.email), linked ? text(hr.workEmail) : null];
}

/** The application account a legacy subject names, or null for a directory one. */
function legacyAccountOf(snapshotJson: unknown): { connectionId: string; accountKey: string } | null {
    const snap = objectOf(snapshotJson);
    const connectionId = text(objectOf(snap.provenance).connectionId);
    const accountKey = text(snap.accountKey);
    return connectionId && accountKey ? { connectionId, accountKey } : null;
}

const aliasKey = (connectionId: string, accountKey: string) => JSON.stringify([connectionId, accountKey]);

/** The ids of the rows whose account belongs to the row's `userId`. */
export async function ownAccountRowIds(
    db: PrismaTx,
    ctx: RequestContext,
    rows: readonly OwnAccountQuestion[],
): Promise<Set<string>> {
    const userIds = [...new Set(rows.map((r) => r.userId).filter((id): id is string => id !== null))];
    if (userIds.length === 0) return new Set();

    const users = await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, email: true } });
    const addressOfUser = new Map(users.map((u) => [u.id, emailKey(u.email)]));

    const accountIds = [...new Set(rows.map((r) => r.connectedAccountId).filter((id): id is string => id !== null))];
    const links = accountIds.length
        ? await db.identityAccountLink.findMany({
            where: { tenantId: ctx.tenantId, connectedAccountId: { in: accountIds }, contradictedAt: null },
            select: { connectedAccountId: true, employee: { select: { workEmail: true } } },
        })
        : [];
    const addressOfAccount = new Map(links.map((l) => [l.connectedAccountId, l.employee.workEmail]));

    const legacy = rows.map((r) => legacyAccountOf(r.snapshotJson)).filter((a) => a !== null);
    const aliases = legacy.length
        ? await db.legacyIdentityAlias.findMany({
            where: {
                tenantId: ctx.tenantId,
                status: 'ACTIVE',
                employeeId: { not: null },
                connectionId: { in: [...new Set(legacy.map((a) => a.connectionId))] },
                accountKey: { in: [...new Set(legacy.map((a) => a.accountKey))] },
            },
            select: { connectionId: true, accountKey: true, employeeId: true },
        })
        : [];
    const employeeIds = [...new Set(aliases.map((a) => a.employeeId).filter((id): id is string => id !== null))];
    const employees = employeeIds.length
        ? await db.employee.findMany({
            where: { tenantId: ctx.tenantId, id: { in: employeeIds } },
            select: { id: true, workEmail: true },
        })
        : [];
    const addressOfEmployee = new Map(employees.map((e) => [e.id, e.workEmail]));
    const addressOfAlias = new Map(
        aliases.map((a) => [aliasKey(a.connectionId, a.accountKey), addressOfEmployee.get(a.employeeId ?? '') ?? null]),
    );

    const own = new Set<string>();
    for (const row of rows) {
        const person = row.userId ? addressOfUser.get(row.userId) ?? null : null;
        if (!person) continue;
        const app = legacyAccountOf(row.snapshotJson);
        const addresses = [
            ...frozenAddressesOf(row.snapshotJson),
            row.connectedAccountId ? addressOfAccount.get(row.connectedAccountId) : null,
            app ? addressOfAlias.get(aliasKey(app.connectionId, app.accountKey)) : null,
        ];
        if (addresses.some((address) => emailKey(address) === person)) own.add(row.id);
    }
    return own;
}
