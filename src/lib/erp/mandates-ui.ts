/**
 * The register of who may file with НАП (Inflect Business P31): one line per
 * service and mandate of one company, and a line that says so for a service
 * nobody may file now. Pure: the states come from the server, read today.
 *
 * @module lib/erp/mandates-ui
 */
import { NAP_SERVICES, type NapService, type SetupAuthority } from './setup-ui';

/** How many mandates one read returns at most; a full read may have been cut. */
export const MANDATES_READ_MAX = 200;

export const MANDATE_STANDINGS = ['NONE', 'EXPIRED', 'EXPIRING', 'REQUESTED', 'NOT_YET_VALID', 'ACTIVE', 'REVOKED'] as const;
export type MandateStanding = (typeof MANDATE_STANDINGS)[number];

export const MANDATE_VARIANT: Record<MandateStanding, 'error' | 'warning' | 'info' | 'success' | 'neutral'> = {
    NONE: 'error', EXPIRED: 'error', EXPIRING: 'warning', REQUESTED: 'warning', NOT_YET_VALID: 'info', ACTIVE: 'success', REVOKED: 'neutral',
};

export interface MandateRow {
    readonly service: NapService;
    readonly standing: MandateStanding;
    /** Null on the line of a service nobody was ever recorded for. */
    readonly authority: SetupAuthority | null;
}

/** A mandate in force within 30 days of its last day is about to lapse; the server counts the days. */
export function mandateStanding(a: Pick<SetupAuthority, 'state' | 'remindersDue'>): MandateStanding {
    return a.state === 'ACTIVE' && a.remindersDue.length > 0 ? 'EXPIRING' : a.state;
}

const LIVE: ReadonlySet<MandateStanding> = new Set(['ACTIVE', 'EXPIRING']);
const ORDER: Record<MandateStanding, number> = { ACTIVE: 0, EXPIRING: 1, NOT_YET_VALID: 2, REQUESTED: 3, EXPIRED: 4, REVOKED: 5, NONE: 6 };

export const mandateRowKey = (row: MandateRow) => `${row.service}:${row.authority?.id ?? 'none'}`;

/** The services nobody may file for the company today. */
export function servicesWithoutMandate(authorities: readonly SetupAuthority[], taxpayerId: string): NapService[] {
    return NAP_SERVICES.filter((service) => !authorities.some((a) => a.taxpayerId === taxpayerId && a.services.includes(service) && LIVE.has(mandateStanding(a))));
}

/**
 * The lines of the register. `now` shows what counts or waits, and for a
 * service with nobody in force the last one that lapsed; `all` keeps every
 * mandate there ever was. Either way a service nobody is recorded for has a
 * line that says so.
 */
export function mandateRows(authorities: readonly SetupAuthority[], taxpayerId: string, view: 'now' | 'all'): MandateRow[] {
    const own = authorities.filter((a) => a.taxpayerId === taxpayerId);
    return NAP_SERVICES.flatMap((service): MandateRow[] => {
        const rows = own
            .filter((a) => a.services.includes(service))
            .map((authority) => ({ service, standing: mandateStanding(authority), authority }))
            .sort((a, b) => ORDER[a.standing] - ORDER[b.standing] || (a.authority.validTo < b.authority.validTo ? 1 : -1));
        const live = rows.some((r) => LIVE.has(r.standing));
        const lapsed = rows.find((r) => r.standing === 'EXPIRED');
        const shown = view === 'all' ? rows : rows.filter((r) => r.standing !== 'REVOKED' && (r.standing !== 'EXPIRED' || (!live && r === lapsed)));
        return shown.length > 0 ? shown : [{ service, standing: 'NONE', authority: null }];
    });
}
