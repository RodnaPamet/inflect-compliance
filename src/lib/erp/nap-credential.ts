/**
 * What a representative before НАП signs with, and what it opens (Inflect
 * Business P31). Pure, and a leaf: the request form reads it in the browser,
 * where `nap-authority.ts` cannot go, because it reaches a Node built-in.
 */
import type { NapAuthorityServiceCode } from './nap-authority';

/**
 * What the representative signs with: a qualified electronic signature (КЕП)
 * or НАП's personal identification code (ПИК). Only WHICH of the two is kept,
 * never the code or the key. Null on a mandate from before this was asked is
 * "not recorded", and such a mandate goes on working.
 */
export const NAP_CREDENTIAL_KINDS = ['KEP', 'PIK'] as const;
export type NapCredentialKind = (typeof NAP_CREDENTIAL_KINDS)[number];
export const isNapCredentialKind = (value: unknown): value is NapCredentialKind => (NAP_CREDENTIAL_KINDS as readonly unknown[]).includes(value);

/**
 * The services НАП takes with a КЕП only. Declarations 1 and 6 and the
 * employment register take a ПИК too.
 */
export const NAP_KEP_ONLY_SERVICES: readonly NapAuthorityServiceCode[] = ['VAT_RETURN', 'VIES_RETURN', 'CIT_ANNUAL_RETURN', 'SAF_T'];

/** The asked-for services the credential does not open; empty when it opens them all. */
export function servicesCredentialCannotOpen(kind: NapCredentialKind, services: readonly string[]): string[] {
    return kind === 'PIK' ? services.filter((s) => (NAP_KEP_ONLY_SERVICES as readonly string[]).includes(s)) : [];
}
