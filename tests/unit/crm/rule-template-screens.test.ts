/**
 * Inflect Business P11.3b2 — the pure helpers behind CRM's rule-template
 * screens: the organization's page (where templates and their versions are
 * written) and each workspace's admin section (where a sales manager applies
 * a version and rolls it back).
 *
 * The form is checked as the server checks it, so a refusal names the field
 * before anything is sent; where a workspace stands with a template, and what
 * an apply or a rollback would send, are read off the server's own answers.
 */
import {
    OUTCOME_VARIANT,
    STANDING_VARIANT,
    TEMPLATE_FIELDS,
    isDaysField,
    isNumberField,
    newTemplateCommandId,
    newTemplateForm,
    oneLine,
    outcomeOf,
    sameTemplateValues,
    templateFormOf,
    templateFormValues,
} from '@/lib/crm/rule-template-screens';
import {
    CRM_RULE_TEMPLATE_DEFAULTS,
    CRM_RULE_TEMPLATE_NAME_MAX,
    CRM_TEMPLATE_FIELDS,
    type CrmRuleTemplateValues,
} from '@/lib/crm/rule-templates';
import { CRM_RULE_LABEL_MAX, CRM_RULE_NUMBERS } from '@/lib/crm/automation-rules';
import {
    APPLY_PLAN_KINDS,
    ROLLBACK_PLAN_KINDS,
    TEMPLATES_PATH,
    applyBody,
    applyHoldOf,
    newerVersionOf,
    rollbackBody,
    standingOf,
    templateApplicationsPath,
    templateApplyPath,
    templateRollbackPath,
    type ApplicationWire,
    type ApplyPlanWire,
    type RollbackPlanWire,
    type WorkspaceTemplateWire,
} from '@/app/t/[tenantSlug]/(app)/admin/crm/rule-templates/rule-template-ui';
import {
    ORG_TEMPLATES_API,
    adoptionStandingOf,
    orgTemplateStatusApi,
    orgTemplateVersionsApi,
    orgTemplatesPagePath,
    versionChanges,
    writeKeyOf,
    type OrgTemplateAdoptionWire,
    type OrgTemplateVersionWire,
} from '@/app/org/[orgSlug]/(app)/crm/templates/org-template-ui';

const VALUES: CrmRuleTemplateValues = {
    label: 'Idle deals',
    idleDays: 7,
    cooldownDays: 7,
    dailyLimit: 50,
    taskTitle: 'Follow up on the deal',
    taskDueInDays: 1,
};

function application(overrides: Partial<ApplicationWire> = {}): ApplicationWire {
    return {
        id: 'app-1',
        sequence: 1,
        kind: 'APPLY',
        outcome: 'CREATED',
        templateVersion: 1,
        automationRuleId: 'rule-1',
        fromRuleRevision: null,
        toRuleRevision: 1,
        linked: true,
        changed: [],
        keptLocal: [],
        undoesApplicationId: null,
        actorUserId: 'user-1',
        createdAt: '2026-12-19T08:00:00.000Z',
        ...overrides,
    };
}

function template(latest: ApplicationWire | null, latestVersion = 1): WorkspaceTemplateWire {
    return {
        id: 'tpl-1',
        label: 'Idle deals',
        status: 'ACTIVE',
        latestVersion,
        current: VALUES,
        updatedAt: '2026-12-19T08:00:00.000Z',
        latest,
    };
}

function applyPlan(overrides: Partial<ApplyPlanWire> = {}): ApplyPlanWire {
    return {
        templateId: 'tpl-1',
        version: 2,
        kind: 'UPDATE',
        ruleId: 'rule-1',
        next: VALUES,
        fields: [],
        changed: ['idleDays'],
        keptLocal: [],
        nameTaken: false,
        retired: false,
        expectedApplicationId: 'app-1',
        ...overrides,
    };
}

describe('the template form', () => {
    it('shows the fields in the server’s order, and knows which count days', () => {
        expect(TEMPLATE_FIELDS).toEqual(CRM_TEMPLATE_FIELDS);
        expect(TEMPLATE_FIELDS.filter(isDaysField)).toEqual(['idleDays', 'cooldownDays', 'taskDueInDays']);
        expect(TEMPLATE_FIELDS.filter(isNumberField)).toEqual(['idleDays', 'cooldownDays', 'dailyLimit', 'taskDueInDays']);
        expect(isNumberField('label')).toBe(false);
        expect(isNumberField('taskTitle')).toBe(false);
    });

    it('starts a new template from the plan’s defaults: one follow-up after seven idle days', () => {
        const form = newTemplateForm();
        expect(form.name).toBe('');
        expect(form.numbers.idleDays).toBe('7');
        expect(form.numbers).toEqual({
            idleDays: String(CRM_RULE_TEMPLATE_DEFAULTS.idleDays),
            cooldownDays: String(CRM_RULE_TEMPLATE_DEFAULTS.cooldownDays),
            dailyLimit: String(CRM_RULE_TEMPLATE_DEFAULTS.dailyLimit),
            taskDueInDays: String(CRM_RULE_TEMPLATE_DEFAULTS.taskDueInDays),
        });
    });

    it('starts a next version from the newest values, and reads them back unchanged', () => {
        const form = templateFormOf('Idle deals', VALUES);
        const read = templateFormValues(form, false);
        expect(read).toEqual({ ok: true, name: 'Idle deals', values: VALUES });
    });

    it('folds text to one line, as the server does', () => {
        expect(oneLine('  Idle \n\t deals  ')).toBe('Idle deals');
        const form = { ...templateFormOf('  Our\nfirm  ', VALUES), label: ' Idle\n deals ' };
        const read = templateFormValues(form, true);
        expect(read.ok && read.name).toBe('Our firm');
        expect(read.ok && read.values.label).toBe('Idle deals');
    });

    it('asks for the template’s name only when writing a new template', () => {
        const form = templateFormOf('', VALUES);
        expect(templateFormValues(form, true)).toEqual({ ok: false, problem: { field: 'name', max: CRM_RULE_TEMPLATE_NAME_MAX } });
        expect(templateFormValues(form, false).ok).toBe(true);
        const long = templateFormOf('x'.repeat(CRM_RULE_TEMPLATE_NAME_MAX + 1), VALUES);
        expect(templateFormValues(long, true)).toEqual({ ok: false, problem: { field: 'name', max: CRM_RULE_TEMPLATE_NAME_MAX } });
    });

    it('names the first refused field in the form’s order, with the server’s bounds', () => {
        const noLabel = { ...templateFormOf('T', VALUES), label: '   ' };
        expect(templateFormValues(noLabel, false)).toEqual({ ok: false, problem: { field: 'label', max: CRM_RULE_LABEL_MAX } });

        const noTitle = { ...templateFormOf('T', VALUES), taskTitle: '' };
        expect(templateFormValues(noTitle, false)).toEqual({ ok: false, problem: { field: 'taskTitle', max: expect.any(Number) } });

        const tooIdle = templateFormOf('T', VALUES);
        tooIdle.numbers.idleDays = String(CRM_RULE_NUMBERS.idleDays.max + 1);
        expect(templateFormValues(tooIdle, false)).toEqual({
            ok: false,
            problem: { field: 'number', number: 'idleDays', ...CRM_RULE_NUMBERS.idleDays },
        });
    });

    it('takes only whole numbers of at most four digits', () => {
        for (const typed of ['', '1.5', '-1', '1e2', '12345', 'seven']) {
            const form = templateFormOf('T', VALUES);
            form.numbers.dailyLimit = typed;
            const read = templateFormValues(form, false);
            expect(read.ok).toBe(false);
            expect(!read.ok && read.problem).toEqual({ field: 'number', number: 'dailyLimit', ...CRM_RULE_NUMBERS.dailyLimit });
        }
        const zeroCooldown = templateFormOf('T', VALUES);
        zeroCooldown.numbers.cooldownDays = ' 0 ';
        const read = templateFormValues(zeroCooldown, false);
        expect(read.ok && read.values.cooldownDays).toBe(0);
    });

    it('compares two configurations field by field', () => {
        expect(sameTemplateValues(VALUES, { ...VALUES })).toBe(true);
        for (const field of TEMPLATE_FIELDS) {
            const other = { ...VALUES, [field]: typeof VALUES[field] === 'number' ? 99 : 'Other' };
            expect(sameTemplateValues(VALUES, other)).toBe(false);
        }
    });

    it('mints a command id the server accepts, a new one each time', () => {
        const a = newTemplateCommandId('crm-template-apply');
        const b = newTemplateCommandId('crm-template-apply');
        expect(a).not.toBe(b);
        // The server's shape: 8 to 200 letters, digits, `.`, `_`, `:` or `-`.
        const serverShape = /^[A-Za-z0-9._:-]{8,200}$/;
        expect(serverShape.test(a) && serverShape.test(b)).toBe(true);
        expect(a.startsWith('crm-template-apply-') && b.startsWith('crm-template-apply-')).toBe(true);
    });

    it('knows every outcome the server records, and none it does not', () => {
        for (const outcome of Object.keys(OUTCOME_VARIANT)) expect(outcomeOf(outcome)).toBe(outcome);
        expect(outcomeOf('LATER_OUTCOME')).toBeNull();
        expect(Object.keys(STANDING_VARIANT).sort()).toEqual(['IN_FORCE', 'NOT_APPLIED', 'UNLINKED']);
    });
});

describe('a workspace’s templates', () => {
    it('takes the workspace’s own template routes', () => {
        expect(TEMPLATES_PATH).toBe('/admin/crm/rule-templates');
        expect(templateApplyPath('tpl 1')).toBe('/admin/crm/rule-templates/tpl%201/apply');
        expect(templateApplyPath('tpl-1', 3)).toBe('/admin/crm/rule-templates/tpl-1/apply?version=3');
        expect(templateRollbackPath('tpl-1')).toBe('/admin/crm/rule-templates/tpl-1/rollback');
        expect(templateApplicationsPath('tpl-1')).toBe('/admin/crm/rule-templates/tpl-1/applications');
    });

    it('reads where the workspace stands from its latest act', () => {
        expect(standingOf(template(null))).toEqual({ standing: 'NOT_APPLIED', version: null });
        expect(standingOf(template(application({ templateVersion: 2 }), 2))).toEqual({ standing: 'IN_FORCE', version: 2 });
        const reverted = application({ kind: 'ROLLBACK', outcome: 'REVERTED', templateVersion: 1, linked: true });
        expect(standingOf(template(reverted, 2))).toEqual({ standing: 'IN_FORCE', version: 1 });
        const unlinked = application({ kind: 'ROLLBACK', outcome: 'ARCHIVED', linked: false });
        expect(standingOf(template(unlinked))).toEqual({ standing: 'UNLINKED', version: null });
    });

    it('offers a newer version only over a version in force', () => {
        expect(newerVersionOf(template(null, 3))).toBeNull();
        expect(newerVersionOf(template(application({ templateVersion: 3 }), 3))).toBeNull();
        expect(newerVersionOf(template(application({ templateVersion: 1 }), 3))).toBe(3);
        expect(newerVersionOf(template(application({ linked: false, outcome: 'UNLINKED' }), 3))).toBeNull();
    });

    it('holds the apply back for the reasons the server would refuse it, in its order', () => {
        expect(applyHoldOf(applyPlan())).toBeNull();
        expect(applyHoldOf(applyPlan({ kind: 'CREATE', ruleId: null, expectedApplicationId: null }))).toBeNull();
        expect(applyHoldOf(applyPlan({ kind: 'ALREADY_APPLIED' }))).toBe('ALREADY_APPLIED');
        expect(applyHoldOf(applyPlan({ nameTaken: true, kind: 'ALREADY_APPLIED' }))).toBe('NAME_TAKEN');
        expect(applyHoldOf(applyPlan({ retired: true, nameTaken: true }))).toBe('RETIRED');
    });

    it('sends the version previewed and names the act the preview follows', () => {
        expect(applyBody(applyPlan(), 'cmd-12345678')).toEqual({ version: 2, expectedApplicationId: 'app-1', commandId: 'cmd-12345678' });
        expect(applyBody(applyPlan({ kind: 'CREATE', expectedApplicationId: null }), 'cmd-12345678')).toEqual({
            version: 2,
            expectedApplicationId: null,
            commandId: 'cmd-12345678',
        });
        const rollback: RollbackPlanWire = {
            templateId: 'tpl-1',
            kind: 'REVERT',
            ruleId: 'rule-1',
            restoresVersion: 1,
            fields: [],
            changed: ['idleDays'],
            keptLocal: ['label'],
            nameTaken: false,
            expectedApplicationId: 'app-2',
        };
        expect(rollbackBody(rollback, 'cmd-87654321')).toEqual({ expectedApplicationId: 'app-2', commandId: 'cmd-87654321' });
    });

    it('has a sentence for every plan kind the server answers', () => {
        expect([...APPLY_PLAN_KINDS].sort()).toEqual(['ALREADY_APPLIED', 'CREATE', 'UNCHANGED', 'UPDATE']);
        expect([...ROLLBACK_PLAN_KINDS].sort()).toEqual(['ARCHIVE', 'REVERT', 'UNLINK']);
    });
});

describe('the organization’s templates', () => {
    function version(n: number, values: Partial<CrmRuleTemplateValues> = {}): OrgTemplateVersionWire {
        return {
            id: `v-${n}`,
            version: n,
            values: { ...VALUES, ...values },
            valuesHash: `hash-${n}`,
            createdByUserId: 'user-1',
            createdAt: '2026-12-19T08:00:00.000Z',
        };
    }

    it('takes the organization’s template routes and opens one beside the list', () => {
        expect(ORG_TEMPLATES_API).toBe('/crm/rule-templates');
        expect(orgTemplateVersionsApi('tpl 1')).toBe('/crm/rule-templates/tpl%201/versions');
        expect(orgTemplateStatusApi('tpl-1')).toBe('/crm/rule-templates/tpl-1/status');
        expect(orgTemplatesPagePath('firm', null)).toBe('/org/firm/crm/templates');
        expect(orgTemplatesPagePath('firm', 'tpl 1')).toBe('/org/firm/crm/templates?template=tpl%201');
    });

    it('names the fields each version changed from the one before it', () => {
        const changes = versionChanges([version(3, { idleDays: 10, label: 'Stalled deals' }), version(2, { idleDays: 10 }), version(1)]);
        expect(changes.get(1)).toEqual([]);
        expect(changes.get(2)).toEqual(['idleDays']);
        expect(changes.get(3)).toEqual(['label']);
    });

    it('reads a workspace’s standing from its latest act', () => {
        const adoption: OrgTemplateAdoptionWire = {
            workspaceId: 'w-1',
            workspaceSlug: 'acme',
            workspaceName: 'Acme',
            applicationId: 'app-1',
            kind: 'APPLY',
            outcome: 'CREATED',
            templateVersion: 1,
            linked: true,
            at: '2026-12-19T08:00:00.000Z',
        };
        expect(adoptionStandingOf(adoption)).toBe('IN_FORCE');
        expect(adoptionStandingOf({ ...adoption, kind: 'ROLLBACK', outcome: 'UNLINKED', linked: false })).toBe('UNLINKED');
    });

    it('keeps a command id under the same change, and a new one for another', () => {
        const body = { values: VALUES, expectedVersion: 2 };
        expect(writeKeyOf(body)).toBe(writeKeyOf({ values: { ...VALUES }, expectedVersion: 2 }));
        expect(writeKeyOf(body)).not.toBe(writeKeyOf({ values: { ...VALUES, idleDays: 8 }, expectedVersion: 2 }));
    });
});
