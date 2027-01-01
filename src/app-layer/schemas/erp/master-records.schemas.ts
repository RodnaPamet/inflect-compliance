/**
 * Request schemas for ERP's master records (Inflect Business P14.1). Strict:
 * a `tenantId`, `createdByUserId`, `source` or number in a body is a 400,
 * never ignored. Values are normalised and checked again in the usecases.
 */
import { z } from 'zod';

const id = z.string().min(1).max(64);
const name = z.string().max(300);
const countryCode = z.string().max(4);
const currency = z.string().max(8);
const decimal = z.string().max(24);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const version = z.number().int().min(1);
const status = z.enum(['ACTIVE', 'ARCHIVED']);
const partyKind = z.enum(['COMPANY', 'PERSON']);
const commandId = z.string().min(8).max(200);

export const ErpListQuery = z
    .object({
        q: z.string().max(200).optional(),
        status: status.optional(),
        cursor: id.optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
    })
    .strip();

/** The lists of customers and suppliers: a set of books adds each row's numbers and address state there. */
export const ErpPartyListQuery = ErpListQuery.extend({ bookId: id.optional() });

export const ErpTaxRegistrationBody = z
    .object({
        registrationKind: z.enum(['VAT', 'COMPANY']),
        countryCode,
        registrationNumber: z.string().max(40),
        validFrom: date,
    })
    .strict();

export const ErpTaxRegistrationEndBody = z.object({ validTo: date }).strict();

export const ErpCustomerCreateBody = z
    .object({
        legalName: name,
        partyKind: partyKind.optional(),
        countryCode,
        currency: currency.optional(),
        registrations: z.array(ErpTaxRegistrationBody).max(5).optional(),
    })
    .strict();

export const ErpCustomerUpdateBody = z
    .object({
        expectedVersion: version,
        legalName: name.optional(),
        countryCode: countryCode.optional(),
        currency: currency.optional(),
        status: status.optional(),
    })
    .strict();

export const ErpSupplierCreateBody = z
    .object({
        legalName: name,
        partyKind: partyKind.optional(),
        countryCode,
        currency: currency.optional(),
        paymentTermsDays: z.number().int().min(0).max(365).optional(),
        vendorId: id.nullable().optional(),
        notTheVendor: z.boolean().optional(),
        registrations: z.array(ErpTaxRegistrationBody).max(5).optional(),
    })
    .strict();

export const ErpSupplierUpdateBody = ErpCustomerUpdateBody.extend({
    paymentTermsDays: z.number().int().min(0).max(365).optional(),
}).strict();

export const ErpSupplierVendorLinkBody = z.object({ vendorId: id, expectedVersion: version }).strict();

export const ErpUnitCreateBody = z
    .object({ unitCode: z.string().max(10), unitLabel: z.string().max(60), quantityDecimals: z.number().int().min(0).max(6).optional() })
    .strict();

export const ErpItemCreateBody = z
    .object({
        sku: z.string().max(40),
        itemLabel: name,
        itemKind: z.enum(['GOODS', 'SERVICE']).optional(),
        unitId: id,
        listPrice: decimal,
        currency: currency.optional(),
        vatRateBp: z.number().int().min(0).max(10000),
    })
    .strict();

export const ErpItemUpdateBody = z
    .object({
        expectedVersion: version,
        itemLabel: name.optional(),
        listPrice: decimal.optional(),
        vatRateBp: z.number().int().min(0).max(10000).optional(),
        status: status.optional(),
    })
    .strict();

export const ErpCrmMappingBody = z
    .object({
        commandId,
        crmEntity: z.enum(['CRM_ACCOUNT', 'CRM_PRODUCT']),
        crmRecordId: id,
        erpRecordId: id,
        replacesMappingId: id.nullable().optional(),
    })
    .strict();

export const ErpCrmMappingListQuery = z
    .object({ crmEntity: z.enum(['CRM_ACCOUNT', 'CRM_PRODUCT']).optional(), includeEnded: z.enum(['true', 'false']).optional() })
    .strip();

const partyLine = z
    .object({
        legalName: name,
        partyKind: partyKind.optional(),
        countryCode,
        currency: currency.optional(),
        paymentTermsDays: z.number().int().min(0).max(365).optional(),
        vendorId: id.nullable().optional(),
        notTheVendor: z.boolean().optional(),
        registrations: z.array(ErpTaxRegistrationBody).max(5).optional(),
    })
    .strict();

export const ErpImportBody = z.discriminatedUnion('importKind', [
    z.object({ importKey: commandId, importKind: z.literal('CUSTOMERS'), lines: z.array(partyLine.omit({ paymentTermsDays: true, vendorId: true, notTheVendor: true })).min(1).max(1000) }).strict(),
    z.object({ importKey: commandId, importKind: z.literal('SUPPLIERS'), lines: z.array(partyLine).min(1).max(1000) }).strict(),
    z.object({ importKey: commandId, importKind: z.literal('ITEMS'), lines: z.array(ErpItemCreateBody).min(1).max(1000) }).strict(),
]);
