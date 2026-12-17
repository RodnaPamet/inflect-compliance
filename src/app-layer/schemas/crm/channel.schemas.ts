/**
 * Request shapes of CRM's mailbox and calendar connections (Inflect Business
 * P08.1). Every body is strict: a member the route does not take is a 400,
 * never ignored, so a body cannot carry a token, a scope list, a sync result
 * or a workspace. The provider is asked for the access the opt-ins name; a
 * body never names scopes itself.
 */
import { z } from 'zod';
import type { CrmChannelKind, CrmChannelProvider } from '@prisma/client';

const booleanParam = z.enum(['true', 'false']).transform((v) => v === 'true');

/** Spelled out so a request never depends on which build of the client runs; a unit test holds them to the enums. */
export const CRM_CHANNEL_KIND_VALUES = ['MAILBOX', 'CALENDAR'] as const satisfies readonly CrmChannelKind[];
export const CRM_CHANNEL_PROVIDER_VALUES = ['SYNTHETIC'] as const satisfies readonly CrmChannelProvider[];

/** Connect a team mailbox or a calendar: its kind, provider, address and the manager's own name for it. */
export const CrmChannelConnectionCreateBody = z
    .object({
        kind: z.enum(CRM_CHANNEL_KIND_VALUES),
        provider: z.enum(CRM_CHANNEL_PROVIDER_VALUES),
        connectionLabel: z.string().max(400),
        channelAddress: z.string().max(400),
    })
    .strict();

/** Rename, turn an opt-in on or off, name the members, or pause or resume synchronisation, naming the version read. */
export const CrmChannelConnectionUpdateBody = z
    .object({
        expectedVersion: z.number().int().min(1),
        connectionLabel: z.string().max(400).optional(),
        content: z.boolean().optional(),
        reply: z.boolean().optional(),
        write: z.boolean().optional(),
        assigneeUserIds: z.array(z.string().min(1).max(64)).max(200).optional(),
        syncPaused: z.boolean().optional(),
    })
    .strict();

/** Revoke the grant, naming the version read. */
export const CrmChannelConnectionRevokeBody = z
    .object({
        expectedVersion: z.number().int().min(1),
    })
    .strict();

/** The connection list's filters. */
export const CrmChannelConnectionListQuery = z
    .object({
        kind: z.enum(CRM_CHANNEL_KIND_VALUES).optional(),
        includeRevoked: booleanParam.optional(),
    })
    .strip();
