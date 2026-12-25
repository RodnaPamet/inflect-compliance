/**
 * Pure rules for ERP's НАП (National Revenue Agency) filing register and the
 * authority a representative holds to file for a taxpayer (Inflect Business
 * P14.2b). No database, no clock: every caller passes its dates.
 *
 * Inflect never holds a signing credential. The signer's private key, PIN and
 * portal password stay outside; an authority record stores only a REFERENCE
 * to where the secret lives in an approved vault, with the evidence of the
 * delegation, its validity (at most 365 days) and its last check. Anything
 * that looks like a secret instead of a reference is refused.
 *
 * Direct submission to НАП is OFF (U17): `NAP_DIRECT_SUBMISSION_SERVICES` is
 * empty, so every filing goes through the signed portal handoff until a
 * service's direct channel is independently verified and named here in a
 * reviewed diff.
 *
 * @module lib/erp/nap-authority
 */
import { localDateOf } from '@/lib/tasks/deadline';
import { ERP_DEFAULT_TIME_ZONE } from './books';

/** The НАП services the register knows. */
export const ERP_FILING_SERVICES = [
    'VAT_RETURN',
    'VIES_RETURN',
    'CIT_ANNUAL_RETURN',
    'SOCIAL_INSURANCE_DECLARATION',
    'SAF_T',
] as const;
export type ErpFilingServiceCode = (typeof ERP_FILING_SERVICES)[number];

/**
 * What a mandate may cover: the periodic filings above, and the Employment
 * Register (ЕЕТЗ, P22). The register is filed per event, never per period, so
 * it is not a service of the filing register (`ErpFilingObligation`).
 */
export const NAP_AUTHORITY_SERVICES = [...ERP_FILING_SERVICES, 'EMPLOYMENT_REGISTER'] as const;
export type NapAuthorityServiceCode = (typeof NAP_AUTHORITY_SERVICES)[number];

/**
 * The services whose direct submission channel has been independently
 * verified (U17). EMPTY: no direct channel is enabled, and every filing is
 * handed off through the signed portal. Adding a service is an owner
 * decision and a reviewed one-line diff, never configuration.
 */
export const NAP_DIRECT_SUBMISSION_SERVICES: ReadonlySet<ErpFilingServiceCode> = new Set<ErpFilingServiceCode>();

/** Whether a filing may use a channel today. */
export function filingChannelAllowed(service: ErpFilingServiceCode, channel: 'PORTAL_HANDOFF' | 'NAP_DIRECT'): boolean {
    if (channel === 'PORTAL_HANDOFF') return true;
    return NAP_DIRECT_SUBMISSION_SERVICES.has(service);
}

/** The longest an authority may be valid for. */
export const NAP_AUTHORITY_MAX_DAYS = 365;

/** How long a one-time activation code stays usable. */
export const NAP_ACTIVATION_CODE_TTL_MS = 24 * 60 * 60 * 1000;

/** Days before expiry at which a reminder is due. */
export const NAP_EXPIRY_REMINDER_DAYS = [30, 14, 7] as const;

/**
 * A vault reference: `vault://<store>/<path>`, letters, digits and `._-/:`.
 * The secret itself never reaches Inflect.
 */
const VAULT_REF = /^vault:\/\/[A-Za-z0-9._-]{1,64}\/[A-Za-z0-9._\-/:]{1,200}$/;

/** Shapes that are secrets, not references, refused wherever they appear. */
const SECRET_SHAPES: readonly RegExp[] = [
    /-----BEGIN [A-Z ]*(PRIVATE KEY|CERTIFICATE)-----/,
    /\bPIN\s*[:=]\s*\d{4,8}\b/i,
    /\b(password|passwd|pwd|secret)\s*[:=]/i,
    // A long unbroken base64 run is key material, not a path.
    /[A-Za-z0-9+/=]{80,}/,
];

/** Whether a value looks like a secret rather than a reference to one. */
export function looksLikeSecret(value: string): boolean {
    return SECRET_SHAPES.some((re) => re.test(value));
}

/** Whether a value is an acceptable vault reference. */
export function isVaultReference(value: unknown): value is string {
    return typeof value === 'string' && VAULT_REF.test(value) && !looksLikeSecret(value);
}

/** Whole days from `from` to `to`, both `YYYY-MM-DD`. */
export function daysBetween(from: string, to: string): number {
    return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/**
 * НАП's own calendar day. A mandate is a Bulgarian legal day, whatever zone a
 * book keeps or a server runs in, so its last day ends at midnight in Sofia.
 * The database asks the same day through `erp_nap_today()`.
 */
export function napToday(now: Date): string {
    return localDateOf(now, ERP_DEFAULT_TIME_ZONE);
}

export type NapAuthorityState = 'REQUESTED' | 'ACTIVE' | 'EXPIRED' | 'REVOKED' | 'NOT_YET_VALID';

/** What the state reader needs of an authority. */
export interface NapAuthorityFacts {
    readonly status: 'REQUESTED' | 'ACTIVE' | 'REVOKED';
    readonly validFrom: string;
    readonly validTo: string;
}

/**
 * The state of an authority on a day. Expiry is read, not swept: an ACTIVE
 * authority past its last day is EXPIRED from that moment.
 */
export function napAuthorityState(a: NapAuthorityFacts, today: string): NapAuthorityState {
    if (a.status === 'REVOKED') return 'REVOKED';
    if (a.status === 'REQUESTED') return 'REQUESTED';
    if (today > a.validTo) return 'EXPIRED';
    if (today < a.validFrom) return 'NOT_YET_VALID';
    return 'ACTIVE';
}

/** The reminders due on a day for an active authority: thresholds crossed, nearest first. */
export function expiryRemindersDue(a: NapAuthorityFacts, today: string): number[] {
    if (napAuthorityState(a, today) !== 'ACTIVE') return [];
    const left = daysBetween(today, a.validTo);
    return NAP_EXPIRY_REMINDER_DAYS.filter((d) => left <= d).sort((x, y) => x - y).slice(0, 1);
}

/**
 * A filing period label: `YYYY-MM` for a monthly service, `YYYY` for an
 * annual one.
 */
export function isFilingPeriodFor(service: ErpFilingServiceCode, label: unknown): label is string {
    if (typeof label !== 'string') return false;
    const annual = service === 'CIT_ANNUAL_RETURN';
    return annual ? /^\d{4}$/.test(label) : /^\d{4}-(0[1-9]|1[0-2])$/.test(label);
}
