/**
 * Pure helpers for CRM's accounting connections page (Inflect Business
 * P07.2b): the wire shapes the connection routes answer, each outcome's badge
 * tone, the check results in the order the check runs them, and the change
 * bodies as the routes take them. No React, so each is unit-tested alone.
 */
import type { StatusBadgeVariant } from '@/components/ui/status-badge';
import type { CrmAccountingConnectionDetail, CrmAccountingConnectionView } from '@/app-layer/usecases/crm/accounting-connections';
import { CRM_ACCOUNTING_CHECK_IDS, type CrmAccountingCheckOutcome, type CrmAccountingCheckResult } from '@/lib/crm/accounting/capabilities';
import type { AccountingProviderValue, Wire } from '@/lib/crm/accounting/screens';

export type ConnectionWire = Wire<CrmAccountingConnectionView>;
export type ConnectionDetailWire = Wire<CrmAccountingConnectionDetail>;

/** The server's label limit (`CRM_ACCOUNTING_LABEL_MAX`); a unit test holds them equal. */
export const CONNECTION_LABEL_MAX = 80;

export const CONNECTIONS_PATH = '/admin/crm/accounting-connections';

/** The API path of one connection, or of its capability check. */
export function connectionPath(connectionId: string, check = false): string {
    return `${CONNECTIONS_PATH}/${encodeURIComponent(connectionId)}${check ? '/capability-check' : ''}`;
}

/** The list the page reads: disabled connections too, so they can be used again. */
export const CONNECTIONS_LIST_PATH = `${CONNECTIONS_PATH}?includeDisabled=true`;

export const CHECK_OUTCOME_VARIANT: Record<CrmAccountingCheckOutcome, StatusBadgeVariant> = {
    PASSED: 'success',
    FAILED: 'error',
    BLOCKED: 'warning',
};

/** The results in the order the check runs them; one it did not report is left out, never invented. */
export function resultsInCheckOrder(results: readonly CrmAccountingCheckResult[]): CrmAccountingCheckResult[] {
    const order = new Map<string, number>(CRM_ACCOUNTING_CHECK_IDS.map((id, i) => [id, i]));
    return [...results].sort((a, b) => (order.get(a.checkId) ?? 99) - (order.get(b.checkId) ?? 99));
}

/** Whether the connection is in use or was stopped. */
export function connectionInUse(connection: Pick<ConnectionWire, 'disabledAt'>): boolean {
    return connection.disabledAt === null;
}

/** The create body as the route takes it, or what is missing. */
export function createConnectionBody(draft: {
    provider: AccountingProviderValue | null;
    connectionLabel: string;
}): { ok: true; body: { provider: AccountingProviderValue; connectionLabel: string } } | { ok: false; missing: 'provider' | 'label' } {
    if (!draft.provider) return { ok: false, missing: 'provider' };
    const connectionLabel = draft.connectionLabel.trim();
    if (!connectionLabel) return { ok: false, missing: 'label' };
    return { ok: true, body: { provider: draft.provider, connectionLabel: connectionLabel.slice(0, CONNECTION_LABEL_MAX) } };
}

/** A change, naming the version on screen. */
export function connectionChangeBody(
    connection: Pick<ConnectionWire, 'version'>,
    change: { connectionLabel?: string; disabled?: boolean; writesEnabled?: boolean },
): { expectedVersion: number; connectionLabel?: string; disabled?: boolean; writesEnabled?: boolean } {
    return { expectedVersion: connection.version, ...change };
}
