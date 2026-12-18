'use client';

/**
 * A campaign's message (Inflect Business P09.2b): the current revision as a
 * person would receive it, one language at a time, rendered by the server for
 * an example person; the form and review pages it links; and its test sends.
 * A submission needs a test send of the current revision in each language,
 * and a test send reaches only the simulated mail sink, addressed to the
 * marketer. Message text is shown as text, never as markup.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../../../_shared/crm-ui';
import { useCrmT, useMemberName } from '../../../_shared/use-crm-ui';
import {
    CAMPAIGN_LANGUAGES,
    campaignPreviewPath,
    newCampaignCommandId,
    shortHash,
    type CampaignDetailWire,
    type CampaignPreviewWire,
} from '../../marketing-ui';
import { serverSentenceOf } from '../../use-marketing';

type Language = (typeof CAMPAIGN_LANGUAGES)[number];

export function CampaignMessagePanel({
    detail,
    onWrite,
    onTestSent,
    onStale,
}: {
    detail: CampaignDetailWire;
    onWrite: () => void;
    onTestSent: (language: Language) => void;
    onStale: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const nameOf = useMemberName(t('crm.marketing.campaign.someone'));
    const { campaign, revision, can } = detail;
    const [language, setLanguage] = useState<Language>('bg');
    const [sending, setSending] = useState<Language | null>(null);
    const [error, setError] = useState<string | null>(null);
    const preview = useTenantSWR<CampaignPreviewWire>(revision ? campaignPreviewPath(campaign.id, language, revision.id) : null);

    async function testSend(lang: Language) {
        if (!revision) return;
        setError(null);
        setSending(lang);
        const result = await crmSend<unknown>(
            apiUrl(`/crm/marketing/campaigns/${campaign.id}/test-sends`),
            'POST',
            { language: lang, revisionId: revision.id, commandId: newCampaignCommandId('crm-campaign-test') },
            t('crm.marketing.campaign.testSendFailed'),
        );
        setSending(null);
        if (!result.ok) {
            if (result.reason === 'CRM_CAMPAIGN_REVISION_CHANGED') {
                onStale();
                return;
            }
            setError(result.message);
            return;
        }
        onTestSent(lang);
    }

    const blocker = campaign.status === 'READY' ? detail.submitBlocker : null;

    if (!revision) {
        return (
            <section className="space-y-default" aria-labelledby="crm-marketing-campaign-message-title" id="crm-marketing-campaign-message">
                <Heading level={3} id="crm-marketing-campaign-message-title">
                    {t('crm.marketing.campaign.message.title')}
                </Heading>
                <p className="text-sm text-content-muted" id="crm-marketing-campaign-message-none">
                    {t('crm.marketing.campaign.message.none')}
                </p>
                <p className="text-sm text-content-muted">{t('crm.marketing.campaign.message.noneHint')}</p>
                {can.revise && (
                    <Button variant="secondary" onClick={onWrite} id="crm-marketing-campaign-write">
                        {t('crm.marketing.campaign.message.write')}
                    </Button>
                )}
            </section>
        );
    }

    const sentHere = detail.testSends.filter((s) => s.revisionId === revision.id);
    return (
        <div className="space-y-section">
            <section className="space-y-default" aria-labelledby="crm-marketing-campaign-message-title" id="crm-marketing-campaign-message">
                <div className="flex flex-wrap items-center justify-between gap-compact">
                    <Heading level={3} id="crm-marketing-campaign-message-title">
                        {t('crm.marketing.campaign.message.title')}
                    </Heading>
                    <div className="flex flex-wrap items-center gap-compact">
                        <ToggleGroup
                            size="sm"
                            ariaLabel={t('crm.marketing.campaign.message.language')}
                            selected={language}
                            selectAction={(value) => {
                                if ((CAMPAIGN_LANGUAGES as readonly string[]).includes(value)) setLanguage(value as Language);
                            }}
                            options={CAMPAIGN_LANGUAGES.map((value) => ({
                                value,
                                id: `crm-marketing-campaign-language-${value}`,
                                label: t(`crm.marketing.language.${value}`),
                            }))}
                        />
                        {can.revise && (
                            <Button variant="secondary" size="sm" onClick={onWrite} id="crm-marketing-campaign-write">
                                {t('crm.marketing.campaign.message.edit')}
                            </Button>
                        )}
                    </div>
                </div>
                <p className="text-xs text-content-muted" id="crm-marketing-campaign-revision">
                    {t('crm.marketing.campaign.message.revision', {
                        number: revision.revisionNumber,
                        who: nameOf(revision.authorUserId),
                        when: formatDateTime(revision.createdAt),
                        hash: shortHash(revision.contentHash),
                    })}
                </p>
                <div className="space-y-tight rounded-lg border border-border-subtle p-4" id="crm-marketing-campaign-preview" lang={language}>
                    {preview.data && preview.data.revisionId === revision.id && preview.data.language === language ? (
                        <>
                            <p className="text-xs text-content-muted">{t('crm.marketing.campaign.message.subject')}</p>
                            <p className="font-medium text-content-default" id="crm-marketing-campaign-preview-subject">
                                {preview.data.message.subject}
                            </p>
                            <p className="whitespace-pre-wrap break-words pt-2 text-sm text-content-default" id="crm-marketing-campaign-preview-body">
                                {preview.data.message.body}
                            </p>
                        </>
                    ) : preview.error ? (
                        <p className="text-sm text-content-error" role="alert">
                            {serverSentenceOf(preview.error) ?? t('crm.marketing.campaign.message.previewFailed')}
                        </p>
                    ) : (
                        <p className="text-sm text-content-muted" aria-live="polite">
                            {t('crm.marketing.campaign.message.previewReading')}
                        </p>
                    )}
                </div>
                <p className="text-xs text-content-muted">{t('crm.marketing.campaign.message.sampleNote')}</p>
                <ul className="space-y-tight text-sm" id="crm-marketing-campaign-links">
                    <li className="text-content-default">
                        {revision.formId
                            ? t('crm.marketing.campaign.message.formLinked', {
                                  form: revision.formTitle ?? t('crm.marketing.campaign.message.formUnnamed'),
                                  page: revision.formPageUrl ?? '—',
                              })
                            : t('crm.marketing.campaign.message.formNone')}
                    </li>
                    <li className="text-content-default">
                        {revision.reviewPageUrl
                            ? t('crm.marketing.campaign.message.reviewLinked', { page: revision.reviewPageUrl })
                            : t('crm.marketing.campaign.message.reviewNone')}
                    </li>
                </ul>
            </section>

            <section className="space-y-default" aria-labelledby="crm-marketing-campaign-tests-title" id="crm-marketing-campaign-tests">
                <Heading level={3} id="crm-marketing-campaign-tests-title">
                    {t('crm.marketing.campaign.tests.title')}
                </Heading>
                <p className="text-sm text-content-muted">{t('crm.marketing.campaign.tests.note')}</p>
                {blocker && (
                    <InlineNotice variant="info" id="crm-marketing-campaign-blocker">
                        {t(`crm.marketing.campaign.blocker.${blocker}`)}
                    </InlineNotice>
                )}
                {sentHere.length === 0 ? (
                    <p className="text-sm text-content-muted" id="crm-marketing-campaign-tests-none">
                        {t('crm.marketing.campaign.tests.none')}
                    </p>
                ) : (
                    <ul className="divide-y divide-border-subtle" id="crm-marketing-campaign-tests-list">
                        {sentHere.map((s) => (
                            <li key={s.id} className="flex flex-wrap items-baseline justify-between gap-x-default gap-y-tight py-2 text-sm" data-language={s.language}>
                                <span className="font-medium text-content-default">{t(`crm.marketing.language.${s.language}`)}</span>
                                <span className="text-content-muted">
                                    {t('crm.marketing.campaign.tests.sentBy', { who: nameOf(s.requestedByUserId), when: formatDateTime(s.sentAt) })}
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
                {can.testSend && (
                    <div className="flex flex-wrap gap-compact">
                        {CAMPAIGN_LANGUAGES.map((lang) => (
                            <Button
                                key={lang}
                                variant="secondary"
                                size="sm"
                                onClick={() => void testSend(lang)}
                                disabled={sending !== null}
                                loading={sending === lang}
                                id={`crm-marketing-campaign-test-${lang}`}
                            >
                                {t('crm.marketing.campaign.tests.send', { language: t(`crm.marketing.language.${lang}`) })}
                            </Button>
                        ))}
                    </div>
                )}
                {error && (
                    <InlineNotice variant="error" id="crm-marketing-campaign-tests-error">
                        {error}
                    </InlineNotice>
                )}
            </section>
        </div>
    );
}
