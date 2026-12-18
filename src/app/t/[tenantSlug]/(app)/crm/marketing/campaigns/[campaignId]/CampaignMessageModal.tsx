'use client';

/**
 * Write a campaign's message (Inflect Business P09.2b): a subject and a
 * plain-text body in Bulgarian and in English, an optional published form
 * with the address of the page it is on, and an optional review page. Saving
 * makes a new revision, which becomes current; a message equal to the
 * current one writes nothing. A revision made after a submission or an
 * approval sends the campaign back to be submitted again.
 *
 * The texts are checked here with the server's own rules
 * (`checkCampaignTexts`), so each field says what is wrong before anything is
 * sent; a refusal from the server is shown the same way. One command id is
 * kept while the message stays the same, so a save sent again after a lost
 * answer replays the first one rather than writing a second revision.
 */
import { useMemo, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import {
    CRM_CAMPAIGN_BODY_MAX,
    CRM_CAMPAIGN_LINK_FIELDS,
    CRM_CAMPAIGN_PAGE_URL_MAX,
    CRM_CAMPAIGN_PERSON_FIELDS,
    CRM_CAMPAIGN_SUBJECT_MAX,
    campaignPageUrlOf,
    checkCampaignTexts,
    type CrmCampaignTemplateProblem,
    type CrmCampaignTextPart,
    type CrmCampaignTexts,
} from '@/lib/crm/campaign-template';
import { crmSend } from '../../../_shared/crm-ui';
import { useCrmT } from '../../../_shared/use-crm-ui';
import { newCampaignCommandId, type CampaignDetailWire, type CampaignWire } from '../../marketing-ui';

export type CampaignMessageOutcome = { kind: 'saved'; unchanged: boolean } | { kind: 'stale' };

type Revision = NonNullable<CampaignDetailWire['revision']>;
type FormOption = { id: string; title: string };
type PageField = 'formPageUrl' | 'reviewPageUrl';

/** The value the form picker carries for "no form". */
const NO_FORM = '';

/** The published forms, the first hundred. */
const PUBLISHED_FORMS_PATH = '/crm/forms?status=PUBLISHED&limit=100';

function problemsOf(value: unknown): CrmCampaignTemplateProblem[] {
    if (!Array.isArray(value)) return [];
    return value.filter(
        (p): p is CrmCampaignTemplateProblem =>
            Boolean(p) && typeof p === 'object' && typeof (p as { part?: unknown }).part === 'string' && typeof (p as { reason?: unknown }).reason === 'string',
    );
}

export function CampaignMessageModal({
    campaign,
    revision,
    onClose,
    onDone,
}: {
    campaign: CampaignWire;
    revision: Revision | null;
    onClose: () => void;
    onDone: (outcome: CampaignMessageOutcome) => void | Promise<void>;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const forms = useTenantSWR<{ items: FormOption[] }>(PUBLISHED_FORMS_PATH);
    const [texts, setTexts] = useState<CrmCampaignTexts>({
        subjectBg: revision?.subjectBg ?? '',
        subjectEn: revision?.subjectEn ?? '',
        bodyBg: revision?.bodyBg ?? '',
        bodyEn: revision?.bodyEn ?? '',
    });
    const [formId, setFormId] = useState<string>(revision?.formId ?? NO_FORM);
    const [formPageUrl, setFormPageUrl] = useState(revision?.formPageUrl ?? '');
    const [reviewPageUrl, setReviewPageUrl] = useState(revision?.reviewPageUrl ?? '');
    const [attempted, setAttempted] = useState(false);
    const [serverProblems, setServerProblems] = useState<CrmCampaignTemplateProblem[] | null>(null);
    const [serverPageField, setServerPageField] = useState<PageField | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const command = useRef<{ key: string; id: string } | null>(null);

    const formOptions = useMemo<ComboboxOption[]>(() => {
        const published = (forms.data?.items ?? []).map((f) => ({ value: f.id, label: f.title }));
        const options: ComboboxOption[] = [{ value: NO_FORM, label: t('crm.marketing.campaign.messageForm.noForm') }, ...published];
        // The form the current revision links stays choosable while the list cannot say so (unread, or no longer published).
        if (revision?.formId && !published.some((o) => o.value === revision.formId)) {
            options.push({ value: revision.formId, label: revision.formTitle ?? t('crm.marketing.campaign.message.formUnnamed') });
        }
        return options;
    }, [forms.data, revision, t]);

    const hasForm = formId !== NO_FORM;
    const formPage = hasForm ? campaignPageUrlOf(formPageUrl) : null;
    const reviewPage = reviewPageUrl.trim() === '' ? null : campaignPageUrlOf(reviewPageUrl);
    const reviewTyped = reviewPageUrl.trim() !== '';
    const localProblems = checkCampaignTexts(texts, { hasForm, hasReview: reviewTyped });
    const shownProblems = serverProblems ?? (attempted ? localProblems : []);

    const pageError = (field: PageField): string | undefined => {
        if (serverPageField === field) return t('crm.marketing.campaign.messageForm.pageInvalid');
        if (!attempted) return undefined;
        if (field === 'formPageUrl' && hasForm && formPage === null) return t('crm.marketing.campaign.messageForm.pageInvalid');
        if (field === 'reviewPageUrl' && reviewTyped && reviewPage === null) return t('crm.marketing.campaign.messageForm.pageInvalid');
        return undefined;
    };

    const partError = (part: CrmCampaignTextPart): string | undefined => {
        const sentences = shownProblems
            .filter((p) => p.part === part)
            .map((p) => t(`crm.marketing.campaign.problem.${p.reason}`, { field: p.field ?? '' }));
        return sentences.length > 0 ? sentences.join(' ') : undefined;
    };

    const setText = (part: CrmCampaignTextPart, value: string) => {
        setServerProblems(null);
        setTexts((prev) => ({ ...prev, [part]: value }));
    };

    async function save() {
        setError(null);
        setAttempted(true);
        setServerProblems(null);
        setServerPageField(null);
        if (localProblems.length > 0 || (hasForm && formPage === null) || (reviewTyped && reviewPage === null)) return;
        const payload = {
            subjectBg: texts.subjectBg,
            subjectEn: texts.subjectEn,
            bodyBg: texts.bodyBg,
            bodyEn: texts.bodyEn,
            formId: hasForm ? formId : null,
            formPageUrl: hasForm ? formPage : null,
            reviewPageUrl: reviewPage,
        };
        const key = JSON.stringify(payload);
        if (!command.current || command.current.key !== key) command.current = { key, id: newCampaignCommandId('crm-campaign-revise') };
        setSaving(true);
        const result = await crmSend<{ unchanged: boolean }>(
            apiUrl(`/crm/marketing/campaigns/${campaign.id}/revisions`),
            'POST',
            { expectedVersion: campaign.version, commandId: command.current.id, ...payload },
            t('crm.marketing.campaign.messageForm.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            if (result.reason === 'CRM_STALE_VERSION') {
                await onDone({ kind: 'stale' });
                return;
            }
            if (result.reason === 'CRM_CAMPAIGN_TEMPLATE_INVALID') {
                const problems = problemsOf(result.details?.problems);
                if (problems.length > 0) {
                    setServerProblems(problems);
                    return;
                }
            }
            if (result.reason === 'CRM_CAMPAIGN_PAGE_URL') {
                const field = result.details?.field;
                if (field === 'formPageUrl' || field === 'reviewPageUrl') {
                    setServerPageField(field);
                    return;
                }
            }
            setError(result.message);
            return;
        }
        await onDone({ kind: 'saved', unchanged: Boolean(result.body?.unchanged) });
    }

    const title = t(revision ? 'crm.marketing.campaign.messageForm.editTitle' : 'crm.marketing.campaign.messageForm.title');
    const description = t('crm.marketing.campaign.messageForm.description');
    const personFields = CRM_CAMPAIGN_PERSON_FIELDS.map((f) => `{{${f}}}`).join(', ');
    const linkFields = CRM_CAMPAIGN_LINK_FIELDS.map((f) => `{{${f}}}`).join(', ');

    const languageBlock = (language: 'bg' | 'en') => {
        const subject: CrmCampaignTextPart = language === 'bg' ? 'subjectBg' : 'subjectEn';
        const body: CrmCampaignTextPart = language === 'bg' ? 'bodyBg' : 'bodyEn';
        return (
            <section className="space-y-default" aria-labelledby={`crm-marketing-message-${language}-title`} lang={language}>
                <Heading level={3} id={`crm-marketing-message-${language}-title`}>
                    {t(`crm.marketing.language.${language}`)}
                </Heading>
                <FormField label={t('crm.marketing.campaign.messageForm.subject')} error={partError(subject)} required>
                    <Input
                        id={`crm-marketing-message-subject-${language}`}
                        value={texts[subject]}
                        maxLength={CRM_CAMPAIGN_SUBJECT_MAX}
                        onChange={(e) => setText(subject, e.target.value)}
                    />
                </FormField>
                <FormField label={t('crm.marketing.campaign.messageForm.body')} error={partError(body)} required>
                    <Textarea
                        id={`crm-marketing-message-body-${language}`}
                        value={texts[body]}
                        rows={8}
                        maxLength={CRM_CAMPAIGN_BODY_MAX}
                        onChange={(e) => setText(body, e.target.value)}
                    />
                </FormField>
            </section>
        );
    };

    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
            size="lg"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-section">
                    <p className="text-sm text-content-muted" id="crm-marketing-message-fields">
                        {t('crm.marketing.campaign.messageForm.fieldsHint', {
                            person: personFields,
                            links: linkFields,
                            example: '{{first_name|there}}',
                        })}
                    </p>
                    {languageBlock('bg')}
                    {languageBlock('en')}
                    <section className="space-y-default" aria-labelledby="crm-marketing-message-pages-title">
                        <Heading level={3} id="crm-marketing-message-pages-title">
                            {t('crm.marketing.campaign.messageForm.pages')}
                        </Heading>
                        <FormField label={t('crm.marketing.campaign.messageForm.form')} description={t('crm.marketing.campaign.messageForm.formHint')}>
                            <Combobox
                                hideSearch
                                matchTriggerWidth
                                options={formOptions}
                                selected={formOptions.find((o) => o.value === formId) ?? null}
                                setSelected={(o) => {
                                    setServerProblems(null);
                                    setFormId(o?.value ?? NO_FORM);
                                }}
                                id="crm-marketing-message-form"
                            />
                        </FormField>
                        {forms.error && !forms.data && (
                            <InlineNotice variant="warning" id="crm-marketing-message-forms-unread">
                                {t('crm.marketing.campaign.messageForm.formsUnread')}
                            </InlineNotice>
                        )}
                        {hasForm && (
                            <FormField
                                label={t('crm.marketing.campaign.messageForm.formPage')}
                                description={t('crm.marketing.campaign.messageForm.formPageHint')}
                                error={pageError('formPageUrl')}
                                required
                            >
                                <Input
                                    id="crm-marketing-message-form-page"
                                    type="url"
                                    inputMode="url"
                                    value={formPageUrl}
                                    maxLength={CRM_CAMPAIGN_PAGE_URL_MAX}
                                    placeholder={t('crm.marketing.campaign.messageForm.pagePlaceholder')}
                                    onChange={(e) => {
                                        setServerPageField(null);
                                        setFormPageUrl(e.target.value);
                                    }}
                                />
                            </FormField>
                        )}
                        <FormField
                            label={t('crm.marketing.campaign.messageForm.reviewPage')}
                            description={t('crm.marketing.campaign.messageForm.reviewPageHint')}
                            error={pageError('reviewPageUrl')}
                        >
                            <Input
                                id="crm-marketing-message-review-page"
                                type="url"
                                inputMode="url"
                                value={reviewPageUrl}
                                maxLength={CRM_CAMPAIGN_PAGE_URL_MAX}
                                placeholder={t('crm.marketing.campaign.messageForm.pagePlaceholder')}
                                onChange={(e) => {
                                    setServerPageField(null);
                                    setServerProblems(null);
                                    setReviewPageUrl(e.target.value);
                                }}
                            />
                        </FormField>
                    </section>
                    {campaign.status === 'PENDING_APPROVAL' || campaign.status === 'APPROVED' ? (
                        <InlineNotice variant="warning" id="crm-marketing-message-resubmit">
                            {t('crm.marketing.campaign.messageForm.resubmit')}
                        </InlineNotice>
                    ) : null}
                    {attempted && (serverProblems ?? localProblems).length > 0 && (
                        <InlineNotice variant="error" id="crm-marketing-message-problems">
                            {t('crm.marketing.campaign.messageForm.problems')}
                        </InlineNotice>
                    )}
                    {error && (
                        <InlineNotice variant="error" id="crm-marketing-message-error">
                            {error}
                        </InlineNotice>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id="crm-marketing-message-save">
                        {t('crm.marketing.campaign.messageForm.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
