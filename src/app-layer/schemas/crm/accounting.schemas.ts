/**
 * Request shapes of CRM's accounting connections and links (Inflect Business
 * P07.2). Every body is strict: a member the route does not take is a 400,
 * never ignored, so a body cannot carry a credential, a capability result, a
 * link basis or a workspace. A link names its record, the book's id (or null
 * to remove it) and the effective link it replaces; the server asks the book.
 */
import { z } from 'zod';
import type { CrmAccountingProvider } from '@prisma/client';

const id = z.string().min(1).max(64);
const commandKey = z.string().max(200);
const booleanParam = z.enum(['true', 'false']).transform((v) => v === 'true');

/** Spelled out so a request never depends on which build of the client runs; a unit test holds them to the enum. */
export const CRM_ACCOUNTING_PROVIDER_VALUES = ['FIXTURE', 'NULA'] as const satisfies readonly CrmAccountingProvider[];
export const CRM_ACCOUNTING_LINK_KIND_VALUES = ['CUSTOMER', 'ITEM'] as const;

/** Connect a book: a provider and finance's own name for it. */
export const CrmAccountingConnectionCreateBody = z
    .object({
        provider: z.enum(CRM_ACCOUNTING_PROVIDER_VALUES),
        connectionLabel: z.string().max(400),
    })
    .strict();

/** Rename, disable or re-enable, or turn issuing on or off, naming the version read. */
export const CrmAccountingConnectionUpdateBody = z
    .object({
        expectedVersion: z.number().int().min(1),
        connectionLabel: z.string().max(400).optional(),
        disabled: z.boolean().optional(),
        writesEnabled: z.boolean().optional(),
    })
    .strict();

/** Run the capability check against the version read. */
export const CrmAccountingCheckBody = z
    .object({
        expectedVersion: z.number().int().min(1),
    })
    .strict();

/** The connection list's filter. */
export const CrmAccountingConnectionListQuery = z
    .object({
        includeDisabled: booleanParam.optional(),
    })
    .strip();

/** Link a record to the book's id, replace its link, or remove it (`externalId: null`). */
export const CrmAccountingLinkBody = z
    .object({
        kind: z.enum(CRM_ACCOUNTING_LINK_KIND_VALUES),
        localId: id,
        externalId: z.string().min(1).max(64).nullable(),
        expectedLinkId: id.nullable(),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/** A connection's links of one kind. */
export const CrmAccountingLinkListQuery = z
    .object({
        kind: z.enum(CRM_ACCOUNTING_LINK_KIND_VALUES),
        includeRetired: booleanParam.optional(),
        localId: id.optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: z.string().max(100).optional(),
    })
    .strip();

/** One page of the book's customers or items. */
export const CrmAccountingProviderRecordsQuery = z
    .object({
        kind: z.enum(CRM_ACCOUNTING_LINK_KIND_VALUES),
        page: z.coerce.number().int().min(1).max(10_000).optional(),
    })
    .strip();
