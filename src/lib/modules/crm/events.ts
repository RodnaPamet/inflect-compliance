/**
 * CRM's published event contracts (Inflect Business, microservice enabler E1).
 *
 * Every event CRM appends to the module outbox is declared here, by name and
 * version, with the job that consumes it and the models it may name.
 * `appendModuleEvent` refuses an event no contract declares, the dispatcher
 * leaves a row of a version this build does not know for a build that does,
 * and the published AsyncAPI document is built from this list. The contract
 * registry (`src/lib/modules/event-contracts.ts`) imports this file, a seam in
 * `eslint-rules/module-boundaries.js`; nothing else does.
 *
 * Raise a contract's version when what a consumer may rely on changes; add a
 * contract for a new event. Never rename one or reuse a name.
 */
import type { ModuleEventContract } from '../event-contract-types';

export const CRM_EVENT_CONTRACTS: readonly ModuleEventContract[] = [
    {
        name: 'crm.deal.stage_changed',
        version: 1,
        consumer: 'crm-deal-stage-changed',
        entityTypes: ['CrmStageChange'],
        summary: "A deal moved stage: a person's move, a transfer between pipelines or a retired stage's migration.",
    },
    {
        name: 'crm.channel.sync_requested',
        version: 1,
        consumer: 'crm-channel-sync',
        entityTypes: ['CrmChannelConnection'],
        summary: 'A mailbox or calendar connection was asked to be read.',
    },
    {
        name: 'crm.mail_reply.queued',
        version: 1,
        consumer: 'crm-mail-reply-send',
        entityTypes: ['CrmMailReply'],
        summary: 'A person queued an inbox reply; the consumer asks everything again before it sends.',
    },
    {
        name: 'crm.campaign.dispatch_requested',
        version: 1,
        consumer: 'crm-campaign-dispatch',
        entityTypes: ['CrmCampaign'],
        summary: 'A sending campaign has a batch to hand to the marketing sink.',
    },
    {
        name: 'crm.marketing.optout_recorded',
        version: 1,
        consumer: 'crm-marketing-optout-push',
        entityTypes: ['CrmSuppression', 'CrmConsentEvent', 'CrmIntakeSubmission'],
        summary: "An e-mail suppression or its lift, a consent withdrawal, or one intake submission's grants were recorded for the sink's own stop record.",
    },
    {
        name: 'crm.marketing.sink_events_received',
        version: 1,
        consumer: 'crm-marketing-sink-events',
        entityTypes: ['CrmMarketingSinkEvent'],
        summary: 'The marketing sink reported what happened to messages it accepted.',
    },
];
