'use client';

/**
 * Writes a new rule template, or a template's next version (Inflect Business
 * P11.3b2). Every value is checked here as the server checks it, and a
 * refusal names the field. The same change sent again after a lost answer
 * keeps its command id, so the server answers with the first result; a
 * changed form is a new command. A new version names the version read, and a
 * stale refusal closes the form so the page reads the template again.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Heading } from '@/components/ui/typography';
import { templateFieldLabel } from '@/components/crm/RuleTemplateValues';
import {
    TEMPLATE_NUMBER_FIELDS,
    newTemplateCommandId,
    newTemplateForm,
    templateFormOf,
    templateFormValues,
    type TemplateForm,
    type TemplateFormProblem,
} from '@/lib/crm/rule-template-screens';
import { CRM_RULE_TEMPLATE_NAME_MAX } from '@/lib/crm/rule-templates';
import { crmSend } from '@/lib/crm/send';
import { useOrgApiUrl } from '@/lib/org-context-provider';
import { ORG_TEMPLATES_API, orgTemplateVersionsApi, writeKeyOf, type OrgTemplateDetailWire, type OrgTemplateWriteWire } from './org-template-ui';

export function TemplateFormModal({
    template,
    onClose,
    onDone,
    onStale,
}: {
    /** The template as read, to write its next version, or null to write a new template. */
    template: OrgTemplateDetailWire | null;
    onClose: () => void;
    /** After a write: the sentence to show, and the template written. */
    onDone: (text: string, templateId: string) => void;
    /** After a stale refusal. */
    onStale: () => void;
}) {
    const t = useTranslations('modules');
    const orgApi = useOrgApiUrl();
    const [form, setForm] = useState<TemplateForm>(() => (template ? templateFormOf(template.label, template.current.values) : newTemplateForm()));
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    /** The command id of the last change sent, kept while the same change is sent again. */
    const [command, setCommand] = useState<{ key: string; id: string } | null>(null);

    function problemText(problem: TemplateFormProblem): string {
        switch (problem.field) {
            case 'name':
                return t('crm.settings.templates.org.problemName', { max: problem.max });
            case 'label':
                return t('crm.settings.automation.problem.label', { max: problem.max });
            case 'taskTitle':
                return t('crm.settings.automation.problem.taskTitle', { max: problem.max });
            case 'number':
                return t('crm.settings.automation.problem.number', {
                    field: templateFieldLabel(t, problem.number),
                    min: problem.min,
                    max: problem.max,
                });
        }
    }

    async function save() {
        setError(null);
        const built = templateFormValues(form, template === null);
        if (!built.ok) {
            setError(problemText(built.problem));
            return;
        }
        const change = template
            ? { values: built.values, expectedVersion: template.latestVersion }
            : { name: built.name, values: built.values };
        const key = writeKeyOf(change);
        const commandId = command && command.key === key ? command.id : newTemplateCommandId(template ? 'crm-template-version' : 'crm-template-create');
        setCommand({ key, id: commandId });
        setBusy(true);
        const url = orgApi(template ? orgTemplateVersionsApi(template.id) : ORG_TEMPLATES_API);
        const result = await crmSend<OrgTemplateWriteWire>(url, 'POST', { ...change, commandId }, t('crm.settings.saveFailed'));
        setBusy(false);
        if (result.ok) {
            const written = result.body.template;
            const text = !template
                ? t('crm.settings.templates.org.added', { name: written.label })
                : result.body.changed === false
                  ? t('crm.settings.templates.org.unchanged')
                  : t('crm.settings.templates.org.versioned', { name: written.label, version: written.latestVersion });
            onDone(text, written.id);
        } else if (result.reason === 'CRM_STALE_VERSION') {
            onStale();
        } else {
            setError(result.message);
        }
    }

    const title = template ? t('crm.settings.templates.org.versionTitle', { name: template.label }) : t('crm.settings.templates.org.addTitle');
    const description = template ? t('crm.settings.templates.org.versionBody') : t('crm.settings.templates.org.addBody');
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !busy) onClose();
            }}
            title={title}
            description={description}
            size="xl"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <form
                    className="space-y-section"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void save();
                    }}
                >
                    <div className="space-y-default">
                        {template === null && (
                            <FormField label={t('crm.settings.templates.org.nameField')} description={t('crm.settings.templates.org.nameHint')} required>
                                <Input
                                    id="org-crm-rule-template-name"
                                    value={form.name}
                                    maxLength={CRM_RULE_TEMPLATE_NAME_MAX}
                                    autoComplete="off"
                                    disabled={busy}
                                    onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                                />
                            </FormField>
                        )}
                        <FormField label={t('crm.settings.automation.labelField')} description={t('crm.settings.templates.org.ruleNameHint')} required>
                            <Input
                                id="org-crm-rule-template-label"
                                value={form.label}
                                autoComplete="off"
                                disabled={busy}
                                onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
                            />
                        </FormField>
                        <FormField
                            label={t('crm.settings.automation.taskTitleField')}
                            description={t('crm.settings.automation.taskTitleHint')}
                            required
                        >
                            <Input
                                id="org-crm-rule-template-task-title"
                                value={form.taskTitle}
                                autoComplete="off"
                                disabled={busy}
                                onChange={(e) => setForm((f) => ({ ...f, taskTitle: e.target.value }))}
                            />
                        </FormField>
                    </div>

                    <section className="space-y-default" aria-labelledby="org-crm-rule-template-numbers-heading">
                        <Heading level={3} id="org-crm-rule-template-numbers-heading">
                            {t('crm.settings.templates.org.numbersHeading')}
                        </Heading>
                        <div className="grid gap-default md:grid-cols-2">
                            {TEMPLATE_NUMBER_FIELDS.map((field) => (
                                <FormField
                                    key={field}
                                    label={templateFieldLabel(t, field)}
                                    description={t(`crm.settings.automation.numberHint.${field}` as Parameters<typeof t>[0])}
                                    required
                                >
                                    <Input
                                        id={`org-crm-rule-template-${field}`}
                                        inputMode="numeric"
                                        value={form.numbers[field]}
                                        maxLength={4}
                                        disabled={busy}
                                        onChange={(e) => setForm((f) => ({ ...f, numbers: { ...f.numbers, [field]: e.target.value } }))}
                                    />
                                </FormField>
                            ))}
                        </div>
                    </section>

                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="org-crm-rule-template-error">
                            {error}
                        </p>
                    )}
                </form>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={busy}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={busy} loading={busy} id="org-crm-rule-template-save">
                        {t('crm.settings.templates.org.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
