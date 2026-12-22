/**
 * Automation Epic 1 — rule input schema validation.
 *
 * The (actionType, actionConfig) pair must agree: a NOTIFY_USER rule can't
 * ship a webhook config. The schema enforces this via superRefine.
 */
import {
    CreateAutomationRuleSchema,
    UpdateAutomationRuleSchema,
} from '@/app-layer/schemas/automation.schemas';

describe('CreateAutomationRuleSchema', () => {
    it('accepts a well-formed NOTIFY_USER rule', () => {
        const res = CreateAutomationRuleSchema.safeParse({
            name: 'Notify owner',
            triggerEvent: 'RISK_CREATED',
            actionType: 'NOTIFY_USER',
            actionConfig: { userIds: ['u1'], message: 'Heads up' },
        });
        expect(res.success).toBe(true);
    });

    const notifyWithLink = (linkUrl: string) =>
        CreateAutomationRuleSchema.safeParse({
            name: 'Notify owner',
            triggerEvent: 'RISK_CREATED',
            actionType: 'NOTIFY_USER',
            actionConfig: { userIds: ['u1'], message: 'Heads up', linkUrl },
        }).success;

    it.each(['https://example.com/a?b=c', 'http://example.com', '/t/acme/risks/r1'])(
        'accepts the notification link %s',
        (link) => expect(notifyWithLink(link)).toBe(true),
    );

    it.each(['javascript:void(0)', 'data:text/html,x', 'ftp://example.com/x', '//example.com/x', '/\\example.com', 'risks/r1'])(
        'refuses the notification link %s: only an in-app path or http(s)',
        (link) => expect(notifyWithLink(link)).toBe(false),
    );

    it('holds the breach notification to the same link rule', () => {
        const res = UpdateAutomationRuleSchema.safeParse({
            slaBreachConfig: { userIds: ['u1'], message: 'm', linkUrl: 'javascript:void(0)' },
        });
        expect(res.success).toBe(false);
    });

    it('refuses a webhook address that is not http(s)', () => {
        const res = CreateAutomationRuleSchema.safeParse({
            name: 'Hook',
            triggerEvent: 'RISK_CREATED',
            actionType: 'WEBHOOK',
            actionConfig: { url: 'ftp://example.com/x' },
        });
        expect(res.success).toBe(false);
    });

    it('rejects a NOTIFY_USER rule carrying a webhook config', () => {
        const res = CreateAutomationRuleSchema.safeParse({
            name: 'Mismatch',
            triggerEvent: 'RISK_CREATED',
            actionType: 'NOTIFY_USER',
            actionConfig: { url: 'https://example.com/hook' },
        });
        expect(res.success).toBe(false);
        if (!res.success) {
            expect(res.error.issues.some((i) => i.path.includes('actionConfig'))).toBe(true);
        }
    });

    it('accepts an UPDATE_STATUS rule targeting a server-implemented entity', () => {
        const res = CreateAutomationRuleSchema.safeParse({
            name: 'Auto-close risk',
            triggerEvent: 'RISK_CREATED',
            actionType: 'UPDATE_STATUS',
            actionConfig: { entityType: 'Risk', field: 'status', toStatus: 'CLOSED' },
        });
        expect(res.success).toBe(true);
    });

    it('rejects an UPDATE_STATUS rule targeting Issue (no executor handler)', () => {
        // Schema↔executor drift: the executor's STATUS_ALLOWLIST only implements
        // Risk/Task/Control, so an 'Issue' rule is unrunnable and must not persist.
        const res = CreateAutomationRuleSchema.safeParse({
            name: 'Auto-close issue',
            triggerEvent: 'RISK_CREATED',
            actionType: 'UPDATE_STATUS',
            actionConfig: { entityType: 'Issue', field: 'status', toStatus: 'CLOSED' },
        });
        expect(res.success).toBe(false);
        if (!res.success) {
            expect(res.error.issues.some((i) => i.path.includes('actionConfig'))).toBe(true);
        }
    });

    it('rejects an empty name', () => {
        const res = CreateAutomationRuleSchema.safeParse({
            name: '',
            triggerEvent: 'RISK_CREATED',
            actionType: 'WEBHOOK',
            actionConfig: { url: 'https://example.com/hook' },
        });
        expect(res.success).toBe(false);
    });

    it('accepts a FilterGroup trigger filter (DSL v2)', () => {
        const res = CreateAutomationRuleSchema.safeParse({
            name: 'Grouped',
            triggerEvent: 'RISK_CREATED',
            triggerFilter: {
                logic: 'AND',
                conditions: [
                    { field: 'severity', operator: 'in', value: ['HIGH', 'CRITICAL'] },
                    {
                        logic: 'OR',
                        conditions: [{ field: 'score', operator: 'gt', value: 15 }],
                    },
                ],
            },
            actionType: 'NOTIFY_USER',
            actionConfig: { userIds: ['u1'], message: 'hi' },
        });
        expect(res.success).toBe(true);
    });

    it('still accepts the legacy flat trigger filter', () => {
        const res = CreateAutomationRuleSchema.safeParse({
            name: 'Legacy',
            triggerEvent: 'RISK_CREATED',
            triggerFilter: { severity: 'CRITICAL' },
            actionType: 'NOTIFY_USER',
            actionConfig: { userIds: ['u1'], message: 'hi' },
        });
        expect(res.success).toBe(true);
    });

    it('accepts a valid WEBHOOK rule with method + headers', () => {
        const res = CreateAutomationRuleSchema.safeParse({
            name: 'Slack push',
            triggerEvent: 'ISSUE_CREATED',
            actionType: 'WEBHOOK',
            actionConfig: {
                url: 'https://hooks.slack.com/x',
                method: 'POST',
                headers: { 'X-Token': 'abc' },
            },
        });
        expect(res.success).toBe(true);
    });
});

describe('UpdateAutomationRuleSchema', () => {
    it('allows a partial update (priority only) with no action config', () => {
        const res = UpdateAutomationRuleSchema.safeParse({ priority: 7 });
        expect(res.success).toBe(true);
    });

    it('validates config when both actionType and actionConfig are present', () => {
        const res = UpdateAutomationRuleSchema.safeParse({
            actionType: 'CREATE_TASK',
            actionConfig: { severity: 'HIGH' }, // missing required `title`
        });
        expect(res.success).toBe(false);
    });
});
