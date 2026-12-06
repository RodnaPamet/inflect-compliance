/**
 * The vendor document types: which ones a row can carry, and which ones a
 * person may record (#6017, ISA 402, Track 3 of docs/isa-integration-design.md).
 *
 * `VendorDocumentType` is a database enum. A Prisma client that meets a value it
 * was not generated with fails the whole read, so a new value lands in two
 * deploys, as the AI_ADMIN role did (#3699):
 *
 *   deploy 1  the value exists in the database and every reader handles it;
 *             no writer accepts it (`SERVICE_ORGANISATION_REPORT_TYPES_RECORDABLE`
 *             is false);
 *   deploy 2  the brake is set to true and a person can record it.
 *
 * Deploy 2 shipped once production ran a build carrying deploy 1 (#6026 is in
 * `40c493c1`). Setting the brake back to false stops new rows and leaves every
 * stored one readable.
 *
 * Client-safe on purpose (no `@prisma/client` value import): the vendor page
 * reads the same lists the API schema is built from, so the form can never
 * offer a type the server refuses, or hide one a row already carries.
 */

/**
 * True since deploy 2 (#6017): a person may record a service-organisation report.
 * It stays as the brake. False again refuses the three types at the API schema
 * and in `addVendorDocument`, while every stored row still reads.
 */
export const SERVICE_ORGANISATION_REPORT_TYPES_RECORDABLE = true;

/**
 * The reports a user auditor relies on under ISA 402. SOC 1 Type 1 / Type 2
 * also stand for ISAE 3402 reports issued outside the US. A bridge letter is the
 * service organisation's own statement covering the gap between a report's
 * period and the user entity's year end.
 */
export const SERVICE_ORGANISATION_REPORT_TYPES = ['SOC1_TYPE1', 'SOC1_TYPE2', 'BRIDGE_LETTER'] as const;

/** Every value `VendorDocument.type` can carry, in display order. */
export const VENDOR_DOCUMENT_TYPES = [
    'CONTRACT',
    'SOC2',
    ...SERVICE_ORGANISATION_REPORT_TYPES,
    'ISO_CERT',
    'DPA',
    'SECURITY_POLICY',
    'PEN_TEST',
    'OTHER',
] as const;
export type VendorDocumentTypeValue = (typeof VENDOR_DOCUMENT_TYPES)[number];

const NOT_YET_RECORDABLE: ReadonlySet<string> = new Set(
    SERVICE_ORGANISATION_REPORT_TYPES_RECORDABLE ? [] : SERVICE_ORGANISATION_REPORT_TYPES,
);

/** The types a person may record now. Every stored type is still READ and shown. */
export const RECORDABLE_VENDOR_DOCUMENT_TYPES = VENDOR_DOCUMENT_TYPES.filter((t) => !NOT_YET_RECORDABLE.has(t)) as [
    VendorDocumentTypeValue,
    ...VendorDocumentTypeValue[],
];

export function isRecordableVendorDocumentType(type: string): type is VendorDocumentTypeValue {
    return (RECORDABLE_VENDOR_DOCUMENT_TYPES as readonly string[]).includes(type);
}

/**
 * The reports that list complementary user entity controls: the controls the
 * CLIENT must operate for the vendor's own controls to work (#6017). A
 * client-side control may name one of these as its source. A bridge letter
 * covers a period gap and names none, so it is not a source.
 */
export const CLIENT_CONTROL_SOURCE_DOCUMENT_TYPES = ['SOC1_TYPE1', 'SOC1_TYPE2', 'SOC2'] as const;

export function isClientControlSourceDocumentType(type: string): boolean {
    return (CLIENT_CONTROL_SOURCE_DOCUMENT_TYPES as readonly string[]).includes(type);
}

/**
 * The reports whose period matters (#6017): the add-document form asks for a
 * period start and end for these, and the report-coverage check reads them.
 */
export const REPORT_PERIOD_DOCUMENT_TYPES = ['SOC1_TYPE1', 'SOC1_TYPE2', 'SOC2', 'BRIDGE_LETTER'] as const;

export function asksForReportPeriod(type: string): boolean {
    return (REPORT_PERIOD_DOCUMENT_TYPES as readonly string[]).includes(type);
}

/**
 * The documents that make the ISA 402 report-coverage check apply to a vendor:
 * a vendor with none of these is not relied on through a SOC 1 report, and the
 * check says so rather than raising a gap.
 */
export const SOC1_COVERAGE_DOCUMENT_TYPES = ['SOC1_TYPE1', 'SOC1_TYPE2', 'BRIDGE_LETTER'] as const;
