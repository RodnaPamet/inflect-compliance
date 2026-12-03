/**
 * The External auditors pane's grant form, as data (#6044, auditor step 15b).
 *
 * Pure, so the rules the page offers can be tested without rendering it. The
 * server holds the same rules (`external-auditor.schemas.ts`, the usecase's
 * expiry bounds); this module only keeps the page from offering a body the
 * server would refuse.
 */
import { DOWNLOADABLE_AREAS, EXTERNAL_AUDIT_AREAS, type ExternalAuditAreaName } from '@/lib/external-audit/areas';
import type { GrantTemplateArea } from '@/lib/external-audit/grant-template';

export type ScopeMode = 'WORKSPACE' | 'CYCLES';

export interface GrantFormValue {
    /** One entry per area, in `EXTERNAL_AUDIT_AREAS` order. */
    areas: GrantTemplateArea[];
    scopeMode: ScopeMode;
    cycleIds: string[];
    /** The last day of access, as a UTC-midnight date (the date picker's value). */
    expiresOn: Date | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** The server refuses an expiry more than 365 days out; its last whole day is 364 days from today. */
export const LAST_EXPIRY_DAY_OFFSET = 364;

export function startOfUtcToday(now: Date): Date {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/** The latest day the picker offers. */
export function lastExpiryDay(now: Date): Date {
    return new Date(startOfUtcToday(now).getTime() + LAST_EXPIRY_DAY_OFFSET * DAY_MS);
}

/** A date `days` from today, kept within what the server takes. */
export function expiryDayFrom(now: Date, days: number): Date {
    const offset = Math.min(Math.max(days, 0), LAST_EXPIRY_DAY_OFFSET);
    return new Date(startOfUtcToday(now).getTime() + offset * DAY_MS);
}

/** Access lasts to the end of the chosen day, UTC. */
export function expiresAtOf(day: Date): string {
    return new Date(startOfUtcToday(day).getTime() + DAY_MS - 1).toISOString();
}

/** Every area, with what `given` grants and nothing for the rest. */
export function fullAreaMatrix(given: readonly GrantTemplateArea[]): GrantTemplateArea[] {
    return EXTERNAL_AUDIT_AREAS.map((area) => {
        const found = given.find((a) => a.area === area);
        return {
            area,
            canView: Boolean(found?.canView),
            canDownload: Boolean(found?.canView && found.canDownload && DOWNLOADABLE_AREAS.has(area)),
        };
    });
}

export function isDownloadable(area: ExternalAuditAreaName): boolean {
    return DOWNLOADABLE_AREAS.has(area);
}

/** Tick or untick viewing an area. Unticking it also takes the download away. */
export function setView(areas: GrantTemplateArea[], area: ExternalAuditAreaName, canView: boolean): GrantTemplateArea[] {
    return areas.map((a) => (a.area === area ? { ...a, canView, canDownload: canView ? a.canDownload : false } : a));
}

/** Tick or untick downloading. Only an area that can be downloaded and is viewed takes it. */
export function setDownload(areas: GrantTemplateArea[], area: ExternalAuditAreaName, canDownload: boolean): GrantTemplateArea[] {
    if (!isDownloadable(area)) return areas;
    return areas.map((a) => (a.area === area ? { ...a, canDownload: canDownload && a.canView } : a));
}

export type GrantFormProblem = 'NO_AREA' | 'NO_CYCLE' | 'NO_EXPIRY' | 'EXPIRY_OUT_OF_RANGE';

/** What keeps the form from being sent, first problem first; null when it can be sent. */
export function grantFormProblem(value: GrantFormValue, now: Date): GrantFormProblem | null {
    if (!value.areas.some((a) => a.canView)) return 'NO_AREA';
    if (value.scopeMode === 'CYCLES' && value.cycleIds.length === 0) return 'NO_CYCLE';
    if (!value.expiresOn) return 'NO_EXPIRY';
    const day = startOfUtcToday(value.expiresOn).getTime();
    if (day < startOfUtcToday(now).getTime() || day > lastExpiryDay(now).getTime()) return 'EXPIRY_OUT_OF_RANGE';
    return null;
}

/** The request body's `grant`: viewed areas only, cycles only for a cycle-limited grant. */
export function grantBody(value: GrantFormValue) {
    if (!value.expiresOn) throw new Error('grantBody: no expiry');
    return {
        areas: value.areas
            .filter((a) => a.canView)
            .map((a) => ({ area: a.area, canView: true, canDownload: a.canDownload && isDownloadable(a.area) })),
        scopeMode: value.scopeMode,
        cycleIds: value.scopeMode === 'CYCLES' ? [...new Set(value.cycleIds)] : [],
        expiresAt: expiresAtOf(value.expiresOn),
    };
}

/** A new invitation's form, from the tenant's default. */
export function formFromTemplate(
    template: { scopeMode: ScopeMode; expiryDays: number; areas: GrantTemplateArea[] },
    now: Date,
): GrantFormValue {
    return {
        areas: fullAreaMatrix(template.areas),
        scopeMode: template.scopeMode,
        cycleIds: [],
        expiresOn: expiryDayFrom(now, template.expiryDays),
    };
}

/**
 * An existing grant's form. A cycle it names that is no longer offered (closed
 * or deleted) is left out: the server refuses a cycle that is not live.
 */
export function formFromGrant(
    grant: { scopeMode: ScopeMode; areas: GrantTemplateArea[]; cycles: { id: string }[]; expiresAt: string },
    liveCycleIds: ReadonlySet<string>,
): GrantFormValue {
    return {
        areas: fullAreaMatrix(grant.areas),
        scopeMode: grant.scopeMode,
        cycleIds: grant.cycles.map((c) => c.id).filter((id) => liveCycleIds.has(id)),
        expiresOn: startOfUtcToday(new Date(grant.expiresAt)),
    };
}
