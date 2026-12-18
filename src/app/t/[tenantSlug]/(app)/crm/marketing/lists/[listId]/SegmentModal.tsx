'use client';

/**
 * Add or edit a segment of a list (Inflect Business P09.1b): a name and
 * rules that narrow the list's people. Every rule is optional and they all
 * apply together; none means everybody on the list. Editing sends only what
 * changed, with the version on screen, so a change somebody else made first
 * is never overwritten.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../../../_shared/crm-ui';
import { useCrmT } from '../../../_shared/use-crm-ui';
import {
    CRM_ACCOUNT_STATUSES,
    CRM_MARKETING_LANGUAGES,
    sameSegmentRules,
    segmentDraftOf,
    segmentRulesOf,
    type SegmentDraft,
    type SegmentWire,
} from '../../marketing-ui';

export type SegmentSaveOutcome = 'created' | 'saved' | 'stale';

function toggled<T>(values: readonly T[], value: T, on: boolean): T[] {
    return on ? [...values.filter((v) => v !== value), value] : values.filter((v) => v !== value);
}

export function SegmentModal({
    listId,
    segment,
    onClose,
    onSaved,
}: {
    listId: string;
    /** The segment being edited, or null to add one. */
    segment: SegmentWire | null;
    onClose: () => void;
    onSaved: (outcome: SegmentSaveOutcome) => void | Promise<void>;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [draft, setDraft] = useState<SegmentDraft>(() => segmentDraftOf(segment));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [dateError, setDateError] = useState<'subscribedFrom' | 'subscribedUntil' | 'range' | null>(null);

    const parsed = segmentRulesOf(draft);
    const label = draft.label.trim();
    const changed =
        segment === null || label !== segment.label || !parsed.ok || !sameSegmentRules(segment.rules, parsed.rules);

    async function save() {
        setError(null);
        if (!parsed.ok) {
            setDateError(parsed.field);
            return;
        }
        setDateError(null);
        setSaving(true);
        const result =
            segment === null
                ? await crmSend<SegmentWire>(
                      apiUrl(`/crm/marketing/lists/${listId}/segments`),
                      'POST',
                      { label, rules: parsed.rules },
                      t('crm.marketing.segments.form.failed'),
                  )
                : await crmSend<SegmentWire>(
                      apiUrl(`/crm/marketing/segments/${segment.id}`),
                      'PATCH',
                      {
                          expectedVersion: segment.version,
                          ...(label !== segment.label ? { label } : {}),
                          ...(sameSegmentRules(segment.rules, parsed.rules) ? {} : { rules: parsed.rules }),
                      },
                      t('crm.marketing.segments.form.failed'),
                  );
        setSaving(false);
        if (!result.ok) {
            if (result.reason === 'CRM_STALE_VERSION') {
                await onSaved('stale');
                return;
            }
            setError(result.message);
            return;
        }
        await onSaved(segment === null ? 'created' : 'saved');
    }

    const title = t(segment === null ? 'crm.marketing.segments.form.newTitle' : 'crm.marketing.segments.form.editTitle');
    const description = t('crm.marketing.segments.form.description');
    const dateMessage =
        dateError === 'range'
            ? t('crm.marketing.segments.form.rangeInvalid')
            : dateError
              ? t('crm.marketing.segments.form.dateInvalid')
              : undefined;
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
            size="md"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('crm.marketing.segments.form.label')}>
                        <Input
                            id="crm-marketing-segment-label"
                            value={draft.label}
                            maxLength={200}
                            onChange={(e) => setDraft((d) => ({ ...d, label: e.target.value }))}
                        />
                    </FormField>
                    <FormField label={t('crm.marketing.segments.form.accountStatuses')} description={t('crm.marketing.segments.form.accountStatusesHint')}>
                        <div role="group" aria-label={t('crm.marketing.segments.form.accountStatuses')} className="flex flex-wrap gap-default">
                            {CRM_ACCOUNT_STATUSES.map((status) => (
                                <label key={status} className="flex items-center gap-compact text-sm">
                                    <Checkbox
                                        id={`crm-marketing-segment-status-${status}`}
                                        size="sm"
                                        checked={draft.accountStatuses.includes(status)}
                                        onCheckedChange={(v) =>
                                            setDraft((d) => ({ ...d, accountStatuses: toggled(d.accountStatuses, status, v === true) }))
                                        }
                                    />
                                    {t(`crm.marketing.accountStatus.${status}`)}
                                </label>
                            ))}
                        </div>
                    </FormField>
                    <FormField label={t('crm.marketing.segments.form.languages')} description={t('crm.marketing.segments.form.languagesHint')}>
                        <div role="group" aria-label={t('crm.marketing.segments.form.languages')} className="flex flex-wrap gap-default">
                            {CRM_MARKETING_LANGUAGES.map((language) => (
                                <label key={language} className="flex items-center gap-compact text-sm">
                                    <Checkbox
                                        id={`crm-marketing-segment-language-${language}`}
                                        size="sm"
                                        checked={draft.languages.includes(language)}
                                        onCheckedChange={(v) =>
                                            setDraft((d) => ({ ...d, languages: toggled(d.languages, language, v === true) }))
                                        }
                                    />
                                    {t(`crm.marketing.language.${language}`)}
                                </label>
                            ))}
                        </div>
                    </FormField>
                    <div className="grid gap-default md:grid-cols-2">
                        <FormField
                            label={t('crm.marketing.segments.form.subscribedFrom')}
                            error={dateError === 'subscribedFrom' || dateError === 'range' ? dateMessage : undefined}
                        >
                            <DatePicker
                                id="crm-marketing-segment-from"
                                className="w-full"
                                clearable
                                align="start"
                                value={parseYMD(draft.subscribedFrom)}
                                onChange={(next) => setDraft((d) => ({ ...d, subscribedFrom: toYMD(next) ?? '' }))}
                            />
                        </FormField>
                        <FormField
                            label={t('crm.marketing.segments.form.subscribedUntil')}
                            error={dateError === 'subscribedUntil' ? dateMessage : undefined}
                        >
                            <DatePicker
                                id="crm-marketing-segment-until"
                                className="w-full"
                                clearable
                                align="start"
                                value={parseYMD(draft.subscribedUntil)}
                                onChange={(next) => setDraft((d) => ({ ...d, subscribedUntil: toYMD(next) ?? '' }))}
                            />
                        </FormField>
                    </div>
                    <p className="text-xs text-content-muted">{t('crm.marketing.segments.form.rulesNote')}</p>
                    {error && (
                        <InlineNotice variant="error" id="crm-marketing-segment-error">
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
                    <Button
                        variant="primary"
                        onClick={() => void save()}
                        disabled={saving || label.length === 0 || !changed}
                        loading={saving}
                        id="crm-marketing-segment-save"
                    >
                        {t(segment === null ? 'crm.marketing.segments.form.create' : 'crm.marketing.segments.form.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
