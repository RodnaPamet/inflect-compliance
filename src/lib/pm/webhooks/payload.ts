/**
 * A webhook delivery's body (Islestone module A37c; Islestone's
 * `src/lib/api/v1/serialize.ts`, "Webhook payloads", same licensor; its owner
 * decision 654). An event's data are ids, enum values, field names and counts;
 * beside them a delivery names the item's key, title, status and project, and
 * nothing else of what anybody wrote.
 */

/**
 * An event's own data in public names: a workflow state is a status, a
 * person's `…UserId` is the public `…Id` (a person waited on is `waitingOn`),
 * and the automation engine's cascade mark is never sent. The agent behind the
 * change is the actor's to say. Ids, enums, field names and counts only.
 */
const EVENT_DATA_NAMES: Readonly<Record<string, string>> = {
    stateId: 'statusId',
    fromStateId: 'fromStatusId',
    toStateId: 'toStatusId',
    stateCategory: 'statusCategory',
    fromCategory: 'fromStatusCategory',
    toCategory: 'toStatusCategory',
    fromUserId: 'fromWaitingOnId',
    toUserId: 'toWaitingOnId',
    fromFirmId: 'fromWaitingOnFirmId',
    toFirmId: 'toWaitingOnFirmId',
    authorUserId: 'authorId',
    editorUserId: 'editorId',
    signerUserId: 'signerId',
};

export function serializeEventData(data: Readonly<Record<string, unknown>>): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
        if (key === '__automationChain' || key === 'tenantId' || key === 'viaAgentId') continue;
        out[EVENT_DATA_NAMES[key] ?? key] = value;
    }
    return out;
}

/**
 * Who caused the event, in public words: a member (by a key or the app), an automation, or the system.
 * `via`: an agent did it with that member's rights and nobody's approval (6.3e).
 */
export type WebhookActor = { kind: 'member'; memberId: string; via?: 'agent'; agentId?: string } | { kind: 'api_key'; memberId: string } | { kind: 'automation' } | { kind: 'system' };

export function webhookActorOf(actorType: string | null, actorUserId: string | null, isSystemUser: (id: string) => boolean, viaAgentId?: unknown): WebhookActor {
    if (actorType === 'AUTOMATION') return { kind: 'automation' };
    if (!actorUserId || isSystemUser(actorUserId) || actorType === 'SYSTEM' || actorType === 'JOB') return { kind: 'system' };
    if (actorType === 'API_KEY') return { kind: 'api_key', memberId: actorUserId };
    return { kind: 'member', memberId: actorUserId, ...(typeof viaAgentId === 'string' ? { via: 'agent' as const, agentId: viaAgentId } : {}) };
}

/**
 * A work item's names in a delivery: read when the delivery is
 * built, under the webhook's scope; all `null` for an item no longer there (a
 * purged one).
 */
export interface WebhookWorkItemNames {
    id: string;
    key: string | null;
    version: number | null;
    title: string | null;
    statusName: string | null;
    projectKey: string | null;
}

/**
 * One delivery's body: `{ type, id, occurredAt, workspace, actor, data }`,
 * with `data.workItem` for an event about a work item or one of its comments.
 * `id` is the `webhook-id` header, the same on every attempt and "Send again".
 */
export function serializeWebhookPayload(input: {
    deliveryKey: string;
    type: string;
    occurredAt: Date;
    workspaceSlug: string | null;
    actor: WebhookActor;
    data: Readonly<Record<string, unknown>>;
    workItem?: WebhookWorkItemNames | null;
}): Record<string, unknown> {
    return {
        type: input.type,
        id: input.deliveryKey,
        occurredAt: input.occurredAt.toISOString(),
        workspace: { slug: input.workspaceSlug },
        actor: input.actor,
        data: {
            ...serializeEventData(input.data),
            ...(input.workItem !== undefined ? { workItem: input.workItem } : {}),
        },
    };
}
