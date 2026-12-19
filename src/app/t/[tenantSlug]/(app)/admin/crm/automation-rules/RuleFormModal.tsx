'use client';

/**
 * Makes an idle-deal rule or changes one (Inflect Business P11.3a2).
 *
 * The numbers are checked here as the server checks them, and a change sends
 * only what differs, with the revision read; a stale refusal reloads the rule
 * and asks the person to make the change again. Preview asks the server what
 * the form would do now, over the rule's own follow-ups when it exists, and
 * writes nothing. A new rule starts paused: it is turned on from its sheet
 * once its preview reads right.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Eye } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Heading } from '@/components/ui/typography';
import { CRM_RULE_LABEL_MAX, CRM_RULE_TASK_TITLE_MAX } from '@/lib/crm/automation-rules';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { RulePreview } from './RulePreview';
import {
    createRuleBody,
    newRuleForm,
    previewBody,
    RULE_NUMBER_FIELDS,
    ruleChangeBody,
    ruleFormOf,
    rulePath,
    RULES_PATH,
    RULES_PREVIEW_PATH,
    type RuleChangeWire,
    type RuleDetailWire,
    type RuleForm,
    type RuleFormProblem,
    type RulePreviewWire,
    type RuleWire,
} from './automation-rule-ui';

export interface PipelineOption {
    id: string;
    name: string;
    isDefault: boolean;
}

/** The pipeline picker's value for "every pipeline". */
const EVERY_PIPELINE = '';

export function RuleFormModal({
    rule,
    pipelines,
    onClose,
    onDone,
    onStale,
}: {
    /** The rule as read, or null to make one. */
    rule: RuleWire | null;
    pipelines: PipelineOption[];
    onClose: () => void;
    /** After a change: the sentence to show, and the rule made or changed. */
    onDone: (text: string, ruleId: string | null) => void;
    /** After a stale refusal. */
    onStale: () => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [form, setForm] = useState<RuleForm>(() => (rule ? ruleFormOf(rule) : newRuleForm()));
    const [busy, setBusy] = useState<'save' | 'preview' | null>(null);
    const [error, setError] = useState<string | null>(null);
    /** The last preview, with the form it answered for: a changed form hides it. */
    const [preview, setPreview] = useState<{ form: RuleForm; result: RulePreviewWire } | null>(null);
    const shownPreview = preview && preview.form === form ? preview.result : null;

    const pipelineOptions: ComboboxOption[] = [
        { value: EVERY_PIPELINE, label: t('crm.settings.automation.everyPipeline') },
        ...pipelines.map((p) => ({ value: p.id, label: p.name })),
    ];
    const numberLabel = (field: string) => t(`crm.settings.automation.number.${field}` as Parameters<typeof t>[0]);

    function problemText(problem: RuleFormProblem): string {
        switch (problem.field) {
            case 'label':
                return t('crm.settings.automation.problem.label', { max: CRM_RULE_LABEL_MAX });
            case 'taskTitle':
                return t('crm.settings.automation.problem.taskTitle', { max: CRM_RULE_TASK_TITLE_MAX });
            case 'number':
                return t('crm.settings.automation.problem.number', { field: numberLabel(problem.number), min: problem.min, max: problem.max });
        }
    }

    async function runPreview() {
        setError(null);
        const built = previewBody(rule, form);
        if (!built.ok) {
            setError(problemText(built.problem));
            return;
        }
        const asked = form;
        setBusy('preview');
        const result = await crmSend<RulePreviewWire>(apiUrl(RULES_PREVIEW_PATH), 'POST', built.body, t('crm.settings.automation.previewFailed'));
        setBusy(null);
        if (result.ok) setPreview({ form: asked, result: result.body });
        else setError(result.message);
    }

    async function save() {
        setError(null);
        if (rule === null) {
            const built = createRuleBody(form);
            if (!built.ok) {
                setError(problemText(built.problem));
                return;
            }
            setBusy('save');
            const result = await crmSend<RuleDetailWire>(apiUrl(RULES_PATH), 'POST', built.body, t('crm.settings.saveFailed'));
            setBusy(null);
            if (result.ok) onDone(t('crm.settings.automation.added', { name: result.body.label }), result.body.id);
            else setError(result.message);
            return;
        }
        const built = ruleChangeBody(rule, form);
        if (!built.ok) {
            setError(problemText(built.problem));
            return;
        }
        if (built.body === null) {
            onClose();
            return;
        }
        setBusy('save');
        const result = await crmSend<RuleChangeWire>(apiUrl(rulePath(rule.id)), 'PATCH', built.body, t('crm.settings.saveFailed'));
        setBusy(null);
        if (result.ok) {
            onDone(
                result.body.rule.current.revision > rule.current.revision
                    ? t('crm.settings.automation.revised', { name: result.body.rule.label, revision: result.body.rule.current.revision })
                    : t('crm.settings.automation.saved', { name: result.body.rule.label }),
                rule.id,
            );
        } else if (result.reason === 'CRM_STALE_VERSION') onStale();
        else setError(result.message);
    }

    const title = rule ? rule.label : t('crm.settings.automation.addTitle');
    const description = rule ? t('crm.settings.automation.editBody') : t('crm.settings.automation.addBody');
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && busy === null) onClose();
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
                        <FormField label={t('crm.settings.automation.labelField')} required>
                            <Input
                                id="crm-automation-rule-label"
                                value={form.label}
                                maxLength={CRM_RULE_LABEL_MAX}
                                autoComplete="off"
                                disabled={busy !== null}
                                onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))}
                            />
                        </FormField>
                        <FormField label={t('crm.settings.automation.taskTitleField')} description={t('crm.settings.automation.taskTitleHint')} required>
                            <Input
                                id="crm-automation-rule-task-title"
                                value={form.taskTitle}
                                maxLength={CRM_RULE_TASK_TITLE_MAX}
                                autoComplete="off"
                                disabled={busy !== null}
                                onChange={(e) => setForm((f) => ({ ...f, taskTitle: e.target.value }))}
                            />
                        </FormField>
                        <FormField label={t('crm.settings.automation.pipelineField')} description={t('crm.settings.automation.pipelineHint')}>
                            <Combobox
                                hideSearch={pipelineOptions.length <= 8}
                                id="crm-automation-rule-pipeline"
                                options={pipelineOptions}
                                selected={pipelineOptions.find((o) => o.value === (form.pipelineId ?? EVERY_PIPELINE)) ?? null}
                                setSelected={(o) => o && setForm((f) => ({ ...f, pipelineId: o.value === EVERY_PIPELINE ? null : o.value }))}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full', disabled: busy !== null }}
                                caret
                            />
                        </FormField>
                    </div>

                    <section className="space-y-default" aria-labelledby="crm-automation-rule-numbers-heading">
                        <Heading level={3} id="crm-automation-rule-numbers-heading">
                            {t('crm.settings.automation.numbersHeading')}
                        </Heading>
                        <div className="grid gap-default md:grid-cols-2">
                            {RULE_NUMBER_FIELDS.map((field) => (
                                <FormField
                                    key={field}
                                    label={numberLabel(field)}
                                    description={t(`crm.settings.automation.numberHint.${field}` as Parameters<typeof t>[0])}
                                    required
                                >
                                    <Input
                                        id={`crm-automation-rule-${field}`}
                                        inputMode="numeric"
                                        value={form.numbers[field]}
                                        maxLength={4}
                                        disabled={busy !== null}
                                        onChange={(e) => setForm((f) => ({ ...f, numbers: { ...f.numbers, [field]: e.target.value } }))}
                                    />
                                </FormField>
                            ))}
                        </div>
                    </section>

                    <section className="space-y-default" aria-labelledby="crm-automation-rule-preview-heading">
                        <div className="flex flex-wrap items-start justify-between gap-default">
                            <div className="space-y-tight">
                                <Heading level={3} id="crm-automation-rule-preview-heading">
                                    {t('crm.settings.automation.previewHeading')}
                                </Heading>
                                <p className="text-sm text-content-muted">{t('crm.settings.automation.previewBody')}</p>
                            </div>
                            <Button
                                variant="secondary"
                                size="sm"
                                icon={<Eye />}
                                loading={busy === 'preview'}
                                disabled={busy !== null}
                                onClick={() => void runPreview()}
                                id="crm-automation-rule-preview"
                            >
                                {t('crm.settings.automation.preview')}
                            </Button>
                        </div>
                        {shownPreview && <RulePreview preview={shownPreview} />}
                    </section>

                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-automation-rule-error">
                            {error}
                        </p>
                    )}
                </form>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={busy !== null}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={busy !== null} loading={busy === 'save'} id="crm-automation-rule-save">
                        {rule ? t('crm.settings.save') : t('crm.settings.automation.addSave')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
