/**
 * Request schemas for the SAF-T export's settings (Inflect Business P19).
 * Strict: a figure, a tenant or an author in a body is a 400, never ignored.
 * Lengths here only keep a body small; what a field may hold is decided by
 * the rules the form uses too (`src/lib/erp/saft/profile-rules.ts`).
 */
import { z } from 'zod';
import { SAFT_ACCOUNTING_BASES, SAFT_IDENTIFIER_KINDS, SAFT_MAPPING_CHANGES_MAX, SAFT_VALUATION_CLASSES } from '@/lib/erp/saft/contract';
import { SAFT_ACCOUNT_TYPES, SAFT_MAPPING_KINDS } from '@/lib/erp/saft/mappings';

const id = z.string().min(1).max(64);
const text = z.string().max(500);
const maybe = text.nullable().optional();
const revision = z.number().int().min(0);
const partyKind = z.enum(['CUSTOMER', 'SUPPLIER']);
const page = { cursor: z.string().min(1).max(64).optional(), limit: z.coerce.number().int().min(1).max(100).optional() };

const address = z
    .object({ street: maybe, number: maybe, detail: maybe, building: maybe, city: text, postalCode: maybe, region: maybe, country: text })
    .strict();

export const ErpSaftBookQuery = z.object({ bookId: id }).strict();

export const ErpSaftProfileBody = z
    .object({
        bookId: id,
        /** 0 when the company had no details when they were read. */
        expectedRevision: revision,
        profile: z
            .object({
                companyName: text,
                address,
                contact: z.object({ firstName: text, lastName: text, telephone: text, email: text }).strict(),
                ibans: z.array(text).max(50),
                groupPosition: z.number().int().min(1).max(5),
                parents: z
                    .array(z.discriminatedUnion('place', [
                        z.object({ place: z.literal('BG'), name: text, companyNumber: text }).strict(),
                        z.object({ place: z.literal('ABROAD'), nameCyrillic: text, nameLatin: text, country: text }).strict(),
                    ]))
                    .max(10),
                accountingBasis: z.enum(SAFT_ACCOUNTING_BASES),
            })
            .strict(),
    })
    .strict();

export const ErpSaftPartiesQuery = z
    .object({ bookId: id, partyKind, search: z.string().trim().min(1).max(100).optional(), state: z.enum(['MISSING', 'SET']).optional(), ...page })
    .strict();
export const ErpSaftPartyQuery = z.object({ bookId: id, partyKind }).strict();

export const ErpSaftPartyBody = z
    .object({
        bookId: id,
        partyKind,
        expectedRevision: revision,
        details: z.object({ address, identifier: z.object({ kind: z.enum(SAFT_IDENTIFIER_KINDS), value: maybe }).strict(), related: z.boolean() }).strict(),
    })
    .strict();

export const ErpSaftMappingsQuery = z.object({ bookId: id, mappingKind: z.enum(SAFT_MAPPING_KINDS), ...page }).strict();

export const ErpSaftMappingsBody = z
    .object({
        bookId: id,
        mappingKind: z.enum(SAFT_MAPPING_KINDS),
        changes: z
            .array(
                z
                    .object({
                        sourceKey: z.string().min(1).max(200),
                        targetCode: z.string().max(40).nullable(),
                        detail: z.object({ accountType: z.enum(SAFT_ACCOUNT_TYPES).optional(), valuationClass: z.enum(SAFT_VALUATION_CLASSES).optional() }).strict().nullable().optional(),
                        expectedRevision: revision,
                    })
                    .strict(),
            )
            .min(1)
            .max(SAFT_MAPPING_CHANGES_MAX),
    })
    .strict();

export const ErpSaftUnitsQuery = z.object({ words: z.string().trim().min(1).max(60) }).strict();
export const ErpSaftReadinessQuery = z.object({ bookId: id, periodLabel: z.string().min(4).max(24) }).strict();
