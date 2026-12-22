'use client';

/**
 * Add everybody whose consent for the list's purpose is on record (Inflect
 * Business P09.1b): each person who agreed to this purpose for an address they
 * hold and never withdrew. Each one added carries that consent's date and
 * policy version as their basis. The window says beforehand that nobody is
 * named here, and afterwards how many were added and why the rest were not.
 */
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../../../_shared/crm-ui';
import { useCrmT } from '../../../_shared/use-crm-ui';
import { CRM_MARKETING_LANGUAGES, type ConsentedAddWire, type CrmMarketingLanguage, type MarketingListWire } from '../../marketing-ui';

export function AddConsentedModal({ list, onClose, onAdded }: { list: MarketingListWire; onClose: () => void; onAdded: (added: number) => void }) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [language, setLanguage] = useState<CrmMarketingLanguage>(
        (CRM_MARKETING_LANGUAGES as readonly string[]).includes(list.defaultLanguage) ? (list.defaultLanguage as CrmMarketingLanguage) : 'bg',
    );
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<ConsentedAddWire | null>(null);
    const languageOptions: ComboboxOption[] = useMemo(
        () => CRM_MARKETING_LANGUAGES.map((l) => ({ value: l, label: t(`crm.marketing.language.${l}`) })),
        [t],
    );

    async function add() {
        setError(null);
        setSaving(true);
        const sent = await crmSend<ConsentedAddWire>(
            apiUrl(`/crm/marketing/lists/${list.id}/subscriptions/consented`),
            'POST',
            { language },
            t('crm.marketing.members.consentedForm.failed'),
        );
        setSaving(false);
        if (!sent.ok) {
            setError(sent.message);
            return;
        }
        setResult(sent.body);
    }

    const skipped = result ? result.skipped.filter((s) => s.count > 0) : [];
    const title = t('crm.marketing.members.consentedForm.title');
    const description = t('crm.marketing.members.consentedForm.description', { purpose: list.purposeKey });
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) {
                    if (result) onAdded(result.added);
                    else onClose();
                }
            }}
            title={title}
            description={description}
            size="sm"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    {!result && (
                        <FormField label={t('crm.marketing.members.addForm.language')}>
                            <Combobox
                                hideSearch
                                matchTriggerWidth
                                options={languageOptions}
                                selected={languageOptions.find((o) => o.value === language) ?? null}
                                setSelected={(o) => {
                                    if (o && (CRM_MARKETING_LANGUAGES as readonly string[]).includes(o.value)) setLanguage(o.value as CrmMarketingLanguage);
                                }}
                                id="crm-marketing-consented-language"
                            />
                        </FormField>
                    )}
                    {error && (
                        <InlineNotice variant="error" id="crm-marketing-consented-error">
                            {error}
                        </InlineNotice>
                    )}
                    {result && (
                        <div className="space-y-tight" id="crm-marketing-consented-outcome">
                            <p className="text-sm text-content-default">{t('crm.marketing.members.consentedForm.added', { count: result.added })}</p>
                            {skipped.length > 0 && (
                                <ul className="space-y-tight text-sm">
                                    {skipped.map((s) => (
                                        <li key={s.reason} className="flex justify-between gap-compact" data-reason={s.reason}>
                                            <span className="text-content-muted">{t(`crm.marketing.members.consentedForm.skipped.${s.reason}`)}</span>
                                            <span className="tabular-nums text-content-muted">{s.count}</span>
                                        </li>
                                    ))}
                                </ul>
                            )}
                        </div>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    {!result && (
                        <Button variant="ghost" onClick={onClose} disabled={saving}>
                            {t('crm.common.cancel')}
                        </Button>
                    )}
                    <Button
                        variant="primary"
                        onClick={() => (result ? onAdded(result.added) : void add())}
                        disabled={saving}
                        loading={saving}
                        id={result ? 'crm-marketing-consented-done' : 'crm-marketing-consented-confirm'}
                    >
                        {t(result ? 'crm.marketing.members.consentedForm.done' : 'crm.marketing.members.consentedForm.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
