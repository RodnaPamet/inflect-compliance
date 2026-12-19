/**
 * P11.3b — CRM rule templates, the pure rules (Inflect Business).
 *
 * A template's values are configuration only and are checked like a rule's;
 * the three-way merge takes the template's value only where the workspace
 * never changed the field, so a local override survives an apply and a
 * rollback alike; a rollback of the application that made the rule archives
 * it only while the workspace never changed it.
 */
import {
    CRM_TEMPLATE_FIELDS,
    defaultTemplateValues,
    localOverrides,
    mergeTemplateValues,
    parseTemplateValues,
    planTemplateRollback,
    templatePersonAddressRuleIds,
    templateValuesHashInput,
    templateValuesRefusal,
    type CrmRuleTemplateValues,
} from '@/lib/crm/rule-templates';

const V1: CrmRuleTemplateValues = defaultTemplateValues('Idle deals', 'Call the customer');
const V2: CrmRuleTemplateValues = { ...V1, idleDays: 10, taskTitle: 'Call the customer today' };

describe('a template’s values', () => {
    it('start from one follow-up after seven idle days', () => {
        expect(V1).toEqual({ label: 'Idle deals', taskTitle: 'Call the customer', idleDays: 7, cooldownDays: 7, dailyLimit: 50, taskDueInDays: 1 });
        expect(templateValuesRefusal(V1)).toBeNull();
    });

    it('are refused outside a rule’s own bounds', () => {
        expect(templateValuesRefusal({ ...V1, label: '' })).toMatchObject({ reason: 'CRM_RULE_TEMPLATE_TEXT', field: 'label' });
        expect(templateValuesRefusal({ ...V1, taskTitle: 'x'.repeat(500) })).toMatchObject({ reason: 'CRM_RULE_TEMPLATE_TEXT', field: 'taskTitle' });
        expect(templateValuesRefusal({ ...V1, idleDays: 0 })).toMatchObject({ reason: 'CRM_RULE_TEMPLATE_NUMBER', field: 'idleDays' });
        expect(templateValuesRefusal({ ...V1, dailyLimit: 1.5 })).toMatchObject({ reason: 'CRM_RULE_TEMPLATE_NUMBER', field: 'dailyLimit' });
    });

    it('hash over exactly the six fields, and read back only when they are a template’s', () => {
        expect(Object.keys(templateValuesHashInput(V1)).sort()).toEqual([...CRM_TEMPLATE_FIELDS].sort());
        expect(parseTemplateValues(JSON.parse(JSON.stringify(V2)))).toEqual(V2);
        expect(parseTemplateValues({ ...V2, pipelineId: 'p1' })).toBeNull();
        expect(parseTemplateValues({ ...V2, idleDays: -1 })).toBeNull();
        expect(parseTemplateValues(null)).toBeNull();
        expect(parseTemplateValues([V2])).toBeNull();
    });
});

describe('the three-way merge', () => {
    it('takes the template’s value where the workspace never changed the field', () => {
        const merge = mergeTemplateValues(V1, V1, V2);
        expect(merge.next).toEqual(V2);
        expect(merge.changed).toEqual(['idleDays', 'taskTitle']);
        expect(merge.keptLocal).toEqual([]);
    });

    it('keeps a local override, and reports it kept where the template also moved it', () => {
        const local = { ...V1, idleDays: 14, dailyLimit: 5 };
        const merge = mergeTemplateValues(V1, local, V2);
        expect(merge.next).toEqual({ ...V2, idleDays: 14, dailyLimit: 5 });
        expect(merge.changed).toEqual(['taskTitle']);
        // dailyLimit: the template did not move it, so it is a difference kept.
        expect(merge.keptLocal).toEqual(['idleDays', 'dailyLimit']);
        expect(merge.fields.find((f) => f.field === 'idleDays')).toEqual({ field: 'idleDays', current: 14, next: 14, template: 10, keptLocal: true });
    });

    it('changes nothing without a baseline: every difference is the workspace’s', () => {
        const merge = mergeTemplateValues(null, V1, V2);
        expect(merge.next).toEqual(V1);
        expect(merge.changed).toEqual([]);
        expect(merge.keptLocal).toEqual(['idleDays', 'taskTitle']);
    });

    it('names the workspace’s own changes against what the template last set', () => {
        expect(localOverrides(V1, V1)).toEqual([]);
        expect(localOverrides(V1, { ...V1, cooldownDays: 3 })).toEqual(['cooldownDays']);
    });
});

describe('a rollback', () => {
    it('reverts towards the previous application, keeping local overrides', () => {
        const local = { ...V2, dailyLimit: 5 };
        const plan = planTemplateRollback(V2, V1, local, false);
        expect(plan.kind).toBe('REVERT');
        expect(plan.merge?.next).toEqual({ ...V1, dailyLimit: 5 });
        expect(plan.keptLocal).toEqual(['dailyLimit']);
    });

    it('keeps an override the template also moved, whichever way the merge runs', () => {
        // The workspace set idleDays to 14 after V1; V2 moved it to 10 and the
        // workspace kept 14; the rollback to V1 keeps 14 as well.
        const afterApply = mergeTemplateValues(V1, { ...V1, idleDays: 14 }, V2).next;
        const plan = planTemplateRollback(V2, V1, afterApply, false);
        expect(plan.merge?.next).toEqual({ ...V1, idleDays: 14 });
        expect(plan.keptLocal).toEqual(['idleDays']);
    });

    it('archives the rule the undone application made, only while the workspace never changed it', () => {
        expect(planTemplateRollback(V1, null, V1, false)).toEqual({ kind: 'ARCHIVE', merge: null, keptLocal: [] });
        expect(planTemplateRollback(V1, null, { ...V1, taskDueInDays: 5 }, false)).toEqual({ kind: 'UNLINK', merge: null, keptLocal: ['taskDueInDays'] });
        // A rule scoped to one of the workspace's pipelines was changed too.
        expect(planTemplateRollback(V1, null, V1, true)).toEqual({ kind: 'UNLINK', merge: null, keptLocal: [] });
    });
});

describe('a person’s address in a template’s text (P11.H)', () => {
    it('is found as an e-mail address', () => {
        expect(templatePersonAddressRuleIds({ taskTitle: 'Call ana.petrova@example.test today' })).toEqual(['crm.template.email_address']);
    });

    it('is found as an international telephone number', () => {
        expect(templatePersonAddressRuleIds({ label: 'Ring +359 88 123 4567' })).toEqual(['crm.template.telephone_number']);
        expect(templatePersonAddressRuleIds({ label: 'Ring +44(20)7946-0958' })).toEqual(['crm.template.telephone_number']);
    });

    it('is not read into ordinary configuration text', () => {
        expect(templatePersonAddressRuleIds({ label: 'Idle deals', taskTitle: 'Call the customer within 10 days' })).toEqual([]);
        expect(templatePersonAddressRuleIds({ taskTitle: 'Follow up by 2026-12-19 @ 10:00' })).toEqual([]);
        expect(templatePersonAddressRuleIds({ taskTitle: 'Offer +15% on renewal' })).toEqual([]);
    });
});
