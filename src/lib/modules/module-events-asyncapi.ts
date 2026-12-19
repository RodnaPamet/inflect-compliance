/**
 * The published document of the module event contracts (Inflect Business,
 * microservice enabler E1): AsyncAPI 3.0, built from the contract registry
 * and nothing else.
 *
 * Committed at `MODULE_EVENTS_ASYNCAPI_PATH` and held equal to this builder by
 * `tests/unit/module-event-contracts.test.ts`; regenerate it with
 * `UPDATE_MODULE_EVENTS_ASYNCAPI=1 npx jest tests/unit/module-event-contracts.test.ts`.
 * A contract that changes without its document fails CI, so what another
 * process could consume is always what the code writes.
 *
 * Each contract is one message, `<name>.v<version>`, on the channel of the job
 * that consumes it (its queue name), with one `send` operation (the module
 * writes it in the transaction of its change) and one `receive` operation (the
 * consumer applies it once). The payload is the envelope every consumer is
 * handed: identifiers only, never a record's content.
 *
 * Pure: reads the registry, writes nothing.
 */
import { moduleEventContracts, type RegisteredModuleEventContract } from './event-contracts';

export const MODULE_EVENTS_ASYNCAPI_PATH = 'docs/inflect-business/module-events.asyncapi.json';

/** The longest model name or row id an event may name (as `appendModuleEvent` holds). */
const MAX_IDENTIFIER_LENGTH = 200;

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

/**
 * The document's own version: the minor counts contracts, the patch counts
 * version raises, so adding a contract or raising one always moves it.
 */
function documentVersion(contracts: readonly RegisteredModuleEventContract[]): string {
    const raises = contracts.reduce((n, c) => n + (c.version - 1), 0);
    return `1.${contracts.length}.${raises}`;
}

function messageIdOf(c: RegisteredModuleEventContract): string {
    return `${c.name}.v${c.version}`;
}

function envelopeOf(c: RegisteredModuleEventContract): Json {
    return {
        type: 'object',
        additionalProperties: false,
        required: ['tenantId', 'outboxEventId', 'entityType', 'entityId', 'policyRevision', 'eventName', 'eventVersion'],
        properties: {
            tenantId: { type: 'string', description: 'The workspace the event belongs to. A consumer works for it alone.' },
            outboxEventId: {
                type: 'string',
                description: 'The outbox row. The consumer stamps it consumed in the transaction of its effect, once.',
            },
            entityType: { type: 'string', enum: [...c.entityTypes], description: "The module's own model the event names." },
            entityId: {
                type: 'string',
                minLength: 1,
                maxLength: MAX_IDENTIFIER_LENGTH,
                description: 'The row of that model. The consumer reloads it; the event carries no content.',
            },
            policyRevision: {
                type: 'integer',
                minimum: 1,
                description: "The writer's module policy revision. A consumer of an older revision leaves the event alone.",
            },
            eventName: { type: 'string', const: c.name },
            eventVersion: { type: 'integer', const: c.version },
        },
    };
}

/** The AsyncAPI document, as committed. */
export function moduleEventsAsyncApi(): Json {
    const contracts = moduleEventContracts();
    const channels: Record<string, { [key: string]: Json; messages: Record<string, Json> }> = {};
    const operations: Record<string, Json> = {};
    const messages: Record<string, Json> = {};

    for (const c of contracts) {
        const messageId = messageIdOf(c);
        const channelId = c.consumer;
        const channel = (channels[channelId] ??= {
            address: c.consumer,
            title: c.consumer,
            description: `The ${c.module} background job \`${c.consumer}\`: its queue, which the outbox dispatcher publishes to.`,
            messages: {},
        });
        channel.messages[messageId] = { $ref: `#/components/messages/${messageId}` };
        const ref = { $ref: `#/channels/${channelId}` };
        const messageRef = { $ref: `#/channels/${channelId}/messages/${messageId}` };
        operations[`${messageId}.send`] = {
            action: 'send',
            channel: ref,
            messages: [messageRef],
            summary: `${c.module} writes it in the transaction of the change; the outbox dispatcher publishes it once, while the workspace holds ${c.module}.`,
        };
        operations[`${messageId}.receive`] = {
            action: 'receive',
            channel: ref,
            messages: [messageRef],
            summary: `\`${c.consumer}\` applies it once, while the workspace holds ${c.module}.`,
        };
        messages[messageId] = {
            name: c.name,
            title: `${c.name} (version ${c.version})`,
            summary: c.summary,
            contentType: 'application/json',
            payload: envelopeOf(c),
            'x-inflect-module': c.module,
            'x-inflect-event-version': c.version,
        };
    }

    return {
        asyncapi: '3.0.0',
        info: {
            title: 'Inflect Business module events',
            version: documentVersion(contracts),
            description: [
                "Every event a module appends to its transactional outbox, by name and version. Generated from each module's",
                'declaration (src/lib/modules/<module>/events.ts); do not edit by hand.',
                '',
                'An event is written in the transaction of the change it reports, so it exists exactly when that change',
                "committed. It carries identifiers only: the consumer reloads the record under the workspace's current",
                'grant. Delivery is at least once; a consumer applies an event once by stamping it in the transaction of its',
                'effect. An event is published only while the workspace holds its module, and one held back is never',
                'published later. A worker that does not know an event\'s contract at its version leaves it for one that does.',
            ].join('\n'),
        },
        defaultContentType: 'application/json',
        channels,
        operations,
        components: { messages },
    };
}

/** The committed text of the document: two-space JSON and a final newline. */
export function moduleEventsAsyncApiText(): string {
    return `${JSON.stringify(moduleEventsAsyncApi(), null, 2)}\n`;
}
