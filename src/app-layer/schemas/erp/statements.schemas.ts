/**
 * Request schemas for ERP's annual statements (Inflect Business P18.3).
 * Strict: a status, a hash of the content, a signer's name or a signing
 * credential in a body is a 400, never ignored. Amounts are decimal text.
 */
import { z } from 'zod';
import {
    ACTIVITY_STATUSES, ATTACHED_COMPONENTS, ENTITY_SIZES, GROUP_POSITIONS, OMISSION_CODES, REPORTING_COMPONENTS, REPORTING_FRAMEWORKS, SIGNER_ROLES,
} from '@/lib/erp/statements/profile';
import { PUBLICATION_ROUTES } from '@/lib/erp/statements/publication';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().min(1).max(64);
const commandId = z.string().min(8).max(200);
const version = z.number().int().min(1);
const ref = z.string().min(1).max(120);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const line = z.string().regex(/^[A-Z]{2}\.[A-Z0-9.]{1,20}$/);
const accountCode = z.string().min(1).max(40);
const fiscalYear = z.number().int().min(2000).max(2100);
const yearQuery = z.coerce.number().int().min(2000).max(2100).optional();
const basis = z.enum(['PROVISIONAL', 'FINAL']);
const limit = z.coerce.number().int().min(1).max(200).optional();
const evidence = { evidenceReference: ref, sha256 };

export const ErpStatementYearQuery = z.object({ fiscalYear: yearQuery }).strict();
export const ErpStatementSetListQuery = z.object({ fiscalYear: yearQuery, basis: basis.optional(), cursor: id.optional(), limit }).strict();
export const ErpStatementLedgerQuery = z.object({ cursor: id.optional(), limit }).strict();
export const ErpStatementFileQuery = z.object({ lang: z.enum(['bg', 'en']).optional() }).strict();
export const ErpStatementFileKind = z.enum(['csv', 'json']);

export const ErpStatementSetBody = z.object({ commandId, fiscalYear, basis }).strict();
export const ErpStatementVersionBody = z.object({ expectedVersion: version }).strict();
export const ErpStatementSetDecisionBody = z.discriminatedUnion('decision', [
    z.object({ expectedVersion: version, decision: z.literal('APPROVE') }).strict(),
    z.object({
        expectedVersion: version, decision: z.literal('RETURN'), code: z.enum(['FIGURES_WRONG', 'MAPPING_WRONG', 'COMPARATIVES_WRONG', 'PROFILE_WRONG', 'OTHER']),
    }).strict(),
]);

export const ErpReportingProfileBody = z.object({
    commandId, fiscalYear, framework: z.enum(REPORTING_FRAMEWORKS), entitySize: z.enum(ENTITY_SIZES), auditRequired: z.boolean(),
    activityStatus: z.enum(ACTIVITY_STATUSES), groupPosition: z.enum(GROUP_POSITIONS), evidenceReference: ref,
    components: z.array(z.object({
        component: z.enum(REPORTING_COMPONENTS), included: z.boolean(), omissionCode: z.enum(OMISSION_CODES).optional(), omissionBasis: ref.optional(),
    }).strict()).min(1).max(REPORTING_COMPONENTS.length),
}).strict();
/** One decision for a reporting profile and for prior year figures. */
export const ErpStatementYearDecisionBody = z.discriminatedUnion('decision', [
    z.object({ expectedVersion: version, decision: z.literal('APPROVE') }).strict(),
    z.object({ expectedVersion: version, decision: z.literal('REJECT'), code: z.enum(['FACTS_WRONG', 'EVIDENCE_MISSING', 'OTHER']) }).strict(),
]);

export const ErpStatementComparativeBody = z.object({
    commandId, fiscalYear, currency: z.enum(['BGN', 'EUR']), statedIn: z.enum(['EXACT', 'THOUSANDS']), evidenceReference: ref,
    lines: z.array(z.object({ line, amount: z.string().min(1).max(20) }).strict()).min(1).max(200),
}).strict();

export const ErpStatementMappingBody = z.object({ accountCode, cashFlowLine: line.nullable(), equityColumn: line.nullable(), expectedRevision: z.number().int().min(0) }).strict();

export const ErpStatementSignatureBody = z.object({ signerRole: z.enum(SIGNER_ROLES), contentHash: sha256, signedOn: day, evidenceReference: ref, evidenceSha256: sha256 }).strict();

export const ErpPublicationPackageBody = z.object({
    commandId, setId: id, route: z.enum(PUBLICATION_ROUTES).optional(), adoption: z.object({ ...evidence, adoptedOn: day }).strict(), representative: z.object(evidence).strict(),
    attachments: z.array(z.object({ component: z.enum(ATTACHED_COMPONENTS), ...evidence }).strict()).max(ATTACHED_COMPONENTS.length),
}).strict();
export const ErpPublicationFiledBody = z.object({ expectedVersion: version, externalReference: ref, filedOn: day }).strict();
export const ErpPublicationWithdrawBody = z.object({ expectedVersion: version, code: z.enum(['ATTACHMENT_WRONG', 'STATEMENTS_CORRECTED', 'REFUSED_BY_REGISTRY', 'OTHER']) }).strict();
