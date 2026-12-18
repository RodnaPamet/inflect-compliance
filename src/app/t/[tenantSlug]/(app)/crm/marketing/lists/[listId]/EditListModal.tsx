'use client';

/**
 * Rename a marketing list or change the language its people are written to
 * by default (Inflect Business P09.1b). The purpose and the channel never
 * change once a list is made: whose consent counts depends on them. Sends
 * only what changed, with the version on screen.
 */
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../../../_shared/crm-ui';
import { useCrmT } from '../../../_shared/use-crm-ui';
import { CRM_MARKETING_LANGUAGES, type CrmMarketingLanguage, type MarketingListWire } from '../../marketing-ui';

export type EditListOutcome = { kind: 'saved'; list: MarketingListWire } | { kind: 'stale' };

export function EditListModal({
    list,
    onClose,
    onSaved,
}: {
    list: MarketingListWire;
    onClose: () => void;
    onSaved: (outcome: EditListOutcome) => void | Promise<void>;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [label, setLabel] = useState(list.label);
    const [language, setLanguage] = useState<CrmMarketingLanguage>(list.defaultLanguage as CrmMarketingLanguage);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const languageOptions: ComboboxOption[] = useMemo(
        () => CRM_MARKETING_LANGUAGES.map((l) => ({ value: l, label: t(`crm.marketing.language.${l}`) })),
        [t],
    );
    const trimmed = label.trim();
    const changed = trimmed !== list.label || language !== list.defaultLanguage;

    async function save() {
        setError(null);
        setSaving(true);
        const result = await crmSend<MarketingListWire>(
            apiUrl(`/crm/marketing/lists/${list.id}`),
            'PATCH',
            {
                expectedVersion: list.version,
                ...(trimmed !== list.label ? { label: trimmed } : {}),
                ...(language !== list.defaultLanguage ? { defaultLanguage: language } : {}),
            },
            t('crm.marketing.lists.form.saveFailed'),
        );
        setSaving(false);
        if (!result.ok) {
            if (result.reason === 'CRM_STALE_VERSION') {
                await onSaved({ kind: 'stale' });
                return;
            }
            setError(result.message);
            return;
        }
        await onSaved({ kind: 'saved', list: result.body });
    }

    const title = t('crm.marketing.lists.form.editTitle');
    const description = t('crm.marketing.lists.form.editDescription');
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
                        <Input id="crm-marketing-list-edit-label" value={label} maxLength={200} onChange={(e) => setLabel(e.target.value)} />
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
                            id="crm-marketing-list-edit-language"
                        />
                    </FormField>
                    {error && (
                        <InlineNotice variant="error" id="crm-marketing-list-edit-error">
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
                        disabled={saving || trimmed.length === 0 || !changed}
                        loading={saving}
                        id="crm-marketing-list-edit-save"
                    >
                        {t('crm.marketing.lists.form.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
