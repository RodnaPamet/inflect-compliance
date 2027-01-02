/**
 * What is published for a year and where (Inflect Business P18.3). Pure.
 *
 * Statements up to 2025 are published through the Commercial Register of the
 * Registry Agency with application Г2. From 2026 they go in at the single
 * entry point for annual statements, by one of two routes (Inflect Business
 * P35.3): the statistics institute makes them from the filed activity report,
 * or the company attaches its own. Inflect prepares the list of what goes in;
 * a person signs and files it in the agency's own portal, and records its
 * number.
 *
 * STATUS: TO_BE_CONFIRMED. The deadline is the general one of the Accountancy
 * Act, 30 September of the following year. The entry point, its two routes and
 * the two packages a year at most are read from Council of Ministers decree
 * 355 of 2026, and nobody has filed one yet. A year not listed has no recorded
 * facts and says so.
 */
import type { AttachedComponent, ProfileComponent, SignerRole } from './profile';

export const PUBLICATION_CONTRACT = 'inflect-erp-publication/2';
/** What a package prepared before the two routes says it is. */
export const PUBLICATION_CONTRACT_1 = 'inflect-erp-publication/1';
export const PUBLICATION_APPLICATION = 'Г2';

/** How a year's statements reach the register at the single entry point. */
export const PUBLICATION_ROUTES = ['GENERATED_BY_NSI', 'ATTACHED'] as const;
export type PublicationRoute = (typeof PUBLICATION_ROUTES)[number];
/** The most packages the entry point takes for one year. */
export const PUBLICATION_PACKAGES_MAX = 2;

export interface PublicationFacts {
    readonly fiscalYear: number;
    readonly channel: 'REGISTRY_AGENCY_G2' | 'SINGLE_ENTRY_POINT';
    /** The last day, or null while it is not known. */
    readonly deadline: string | null;
    readonly status: 'TO_BE_CONFIRMED';
}

export const PUBLICATION_FACTS: readonly PublicationFacts[] = [
    { fiscalYear: 2024, channel: 'REGISTRY_AGENCY_G2', deadline: '2025-09-30', status: 'TO_BE_CONFIRMED' },
    { fiscalYear: 2025, channel: 'REGISTRY_AGENCY_G2', deadline: '2026-09-30', status: 'TO_BE_CONFIRMED' },
    { fiscalYear: 2026, channel: 'SINGLE_ENTRY_POINT', deadline: '2027-09-30', status: 'TO_BE_CONFIRMED' },
];

export function publicationFactsOf(fiscalYear: number): PublicationFacts | null {
    return PUBLICATION_FACTS.find((f) => f.fiscalYear === fiscalYear) ?? null;
}

export interface EvidenceRef { readonly evidenceReference: string; readonly sha256: string }
export interface Attachment extends EvidenceRef { readonly component: AttachedComponent }

export interface PublicationManifest {
    readonly contract: typeof PUBLICATION_CONTRACT | typeof PUBLICATION_CONTRACT_1;
    /** The register's own application; null at the single entry point. */
    readonly application: typeof PUBLICATION_APPLICATION | null;
    /** Null for a year with one way in, and absent from a package prepared before there were two. */
    readonly route?: PublicationRoute | null;
    /** The filed activity report it follows. */
    readonly activityReport?: { readonly incomingNumber: string; readonly filedOn: string } | null;
    readonly facts: PublicationFacts | null;
    readonly entity: { readonly label: string; readonly taxpayerId: string };
    readonly fiscalYear: number;
    readonly statements: { readonly setId: string; readonly revision: number; readonly contentHash: string; readonly framework: string; readonly currency: string; readonly approvedAt: string };
    /** Each component of the profile: in the statement set, attached, or left out and why. */
    readonly components: readonly {
        readonly component: string; readonly source: 'STATEMENT_SET' | 'ATTACHMENT' | 'OMITTED';
        readonly evidenceReference: string | null; readonly sha256: string | null; readonly omissionCode: string | null;
    }[];
    readonly signatures: readonly { readonly signerRole: SignerRole; readonly signedOn: string; readonly evidenceReference: string; readonly sha256: string }[];
    /** The decision of the competent body that adopted the statements. */
    readonly adoption: EvidenceRef & { readonly adoptedOn: string };
    /** What gives the person who files the right to act for the company. */
    readonly representative: EvidenceRef;
}

/** The components the profile includes and nobody attached yet, and any attached that it leaves out. */
export function attachmentProblem(
    components: readonly ProfileComponent[], attachments: readonly Attachment[], attached: readonly AttachedComponent[],
): { readonly missing: readonly string[]; readonly unexpected: readonly string[] } | null {
    const needed = components.filter((c) => c.included && (attached as readonly string[]).includes(c.component)).map((c) => c.component as string);
    const given = attachments.map((a) => a.component as string);
    const missing = needed.filter((c) => !given.includes(c));
    const unexpected = given.filter((c, i) => !needed.includes(c) || given.indexOf(c) !== i);
    return missing.length === 0 && unexpected.length === 0 ? null : { missing, unexpected };
}

export function manifestComponents(components: readonly ProfileComponent[], attachments: readonly Attachment[]): PublicationManifest['components'] {
    return components.map((c) => {
        const a = attachments.find((x) => x.component === c.component);
        return {
            component: c.component, source: !c.included ? 'OMITTED' : a ? 'ATTACHMENT' : 'STATEMENT_SET',
            evidenceReference: a?.evidenceReference ?? null, sha256: a?.sha256 ?? null, omissionCode: c.omissionCode ?? null,
        } as const;
    });
}
