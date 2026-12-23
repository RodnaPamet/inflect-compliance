/**
 * Whom an automation rule acts as.
 *
 * The person who last decided WHAT the rule does: `decidedByUserId` once
 * somebody has changed its trigger, its conditions, its action or the action's
 * settings, or has turned it on; its author until then (NULL). Their authority
 * is read when the rule fires (`resolveActorCtx` in `action-executor.ts`), so
 * nobody can have a rule do something under somebody else's name by editing it.
 *
 * `createdByUserId` stays what it says: who wrote the rule. A module's rule
 * (`sourceModule`) is not covered: its module names its own actor.
 */
import { canonicalJson } from '@/lib/canonical-json';
import { openWebhookConfig } from './webhook-destination';
import { effectiveWebhookSecret, withoutSecretRef } from './webhook-secret';

export function actingUserIdOf(rule: {
    createdByUserId: string | null;
    decidedByUserId?: string | null;
}): string | null {
    return rule.decidedByUserId ?? rule.createdByUserId;
}

/** The columns that say what a rule does. */
export interface RuleDecision {
    triggerEvent: string;
    triggerFilterJson: unknown;
    scheduleConfigJson: unknown;
    actionType: string;
    actionConfigJson: unknown;
    webhookDestinationEncrypted: string | null;
    webhookSecretEncrypted: string | null;
}

/** One comparable form: key order, `undefined` members and SQL NULL do not count. */
const comparable = (value: unknown): string => canonicalJson(JSON.parse(JSON.stringify(value ?? null)));

function decisionOf(rule: RuleDecision): string {
    return comparable({
        triggerEvent: rule.triggerEvent,
        filter: rule.triggerFilterJson,
        schedule: rule.scheduleConfigJson,
        actionType: rule.actionType,
        // The EFFECTIVE settings, so sealing an older rule's values, or sending
        // their masked form back, is not a decision.
        config:
            rule.actionType === 'WEBHOOK'
                ? (openWebhookConfig(rule) ?? rule.actionConfigJson)
                : withoutSecretRef(rule.actionConfigJson),
        signingKey: rule.actionType === 'WEBHOOK' ? effectiveWebhookSecret(rule) : null,
    });
}

/** Would this write change what the rule does? */
export function decidesWhatItDoes(before: RuleDecision, after: RuleDecision): boolean {
    return decisionOf(before) !== decisionOf(after);
}
