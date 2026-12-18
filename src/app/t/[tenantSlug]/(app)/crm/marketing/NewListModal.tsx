'use client';

/**
 * Make a marketing list (Inflect Business P09.1b): a name, the purpose its
 * people are kept for and the language they are written to by default. The
 * purpose is the code an intake form asks consent for; it decides whose
 * consent counts and never changes once the list is made. Lists are e-mail
 * lists.
 */
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../_shared/crm-ui';
import { useCrmT } from '../_shared/use-crm-ui';
import { CRM_MARKETING_LANGUAGES, isPurposeKey, type CrmMarketingLanguage, type MarketingListWire } from './marketing-ui';

export function NewListModal({ onClose, onCreated }: { onClose: () => void; onCreated: (list: MarketingListWire) => void }) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [label, setLabel] = useState('');
    const [purposeKey, setPurposeKey] = useState('');
    const [language, setLanguage] = useState<CrmMarketingLanguage>('bg');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [purposeWrong, setPurposeWrong] = useState(false);

    const languageOptions: ComboboxOption[] = useMemo(
        () => CRM_MARKETING_LANGUAGES.map((l) => ({ value: l, label: t(`crm.marketing.language.${l}`) })),
        [t],
    );

    async function create() {
        setError(null);
        const purpose = purposeKey.trim();
        if (!isPurposeKey(purpose)) {
            setPurposeWrong(true);
            return;
        }
        setPurposeWrong(false);
        setSaving(true);
        const result = await crmSend<MarketingListWire>(
            apiUrl('/crm/marketing/lists'),
            'POST',
            { label: label.trim(), purposeKey: purpose, defaultLanguage: language },
            t('crm.marketing.lists.form.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onCreated(result.body);
    }

    const title = t('crm.marketing.lists.form.title');
    const description = t('crm.marketing.lists.form.description');
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
            size="sm"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('crm.marketing.lists.form.label')}>
                        <Input id="crm-marketing-list-label" value={label} maxLength={200} onChange={(e) => setLabel(e.target.value)} />
                    </FormField>
                    <FormField
                        label={t('crm.marketing.lists.form.purpose')}
                        description={t('crm.marketing.lists.form.purposeHint')}
                        error={purposeWrong ? t('crm.marketing.lists.form.purposeInvalid') : undefined}
                    >
                        <Input
                            id="crm-marketing-list-purpose"
                            value={purposeKey}
                            maxLength={40}
                            autoComplete="off"
                            spellCheck={false}
                            onChange={(e) => setPurposeKey(e.target.value)}
                        />
                    </FormField>
                    <FormField label={t('crm.marketing.lists.form.language')}>
                        <Combobox
                            hideSearch
                            matchTriggerWidth
                            options={languageOptions}
                            selected={languageOptions.find((o) => o.value === language) ?? null}
                            setSelected={(o) => {
                                if (o && (CRM_MARKETING_LANGUAGES as readonly string[]).includes(o.value)) setLanguage(o.value as CrmMarketingLanguage);
                            }}
                            id="crm-marketing-list-language"
                        />
                    </FormField>
                    {error && (
                        <InlineNotice variant="error" id="crm-marketing-list-error">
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
                        onClick={() => void create()}
                        disabled={saving || label.trim().length === 0 || purposeKey.trim().length === 0}
                        loading={saving}
                        id="crm-marketing-list-create"
                    >
                        {t('crm.marketing.lists.form.create')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
