'use client';

/**
 * Put people on a list by hand (Inflect Business P09.1b): find each one,
 * then add them together (up to a hundred at a time). Being on a list is not
 * consent: the window says, for each person added, what their consent for
 * the list's purpose is on record, and the audience asks it again every time.
 *
 * A person the server cannot add is listed with why (not found, private, no
 * e-mail address); one already on the list is listed as such.
 */
import { useCallback, useMemo, useState } from 'react';
import { AsyncCombobox, type AsyncOption } from '@/components/ui/async-combobox';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { apiGet } from '@/lib/api-client';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../../../_shared/crm-ui';
import { useCrmT } from '../../../_shared/use-crm-ui';
import {
    CRM_MARKETING_LANGUAGES,
    type CrmMarketingLanguage,
    type MarketingListWire,
    type SubscriptionAddRowWire,
} from '../../marketing-ui';

/** The most people one request adds. */
const ADD_MAX = 100;

export function AddPeopleModal({ list, onClose, onAdded }: { list: MarketingListWire; onClose: () => void; onAdded: () => void }) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [chosen, setChosen] = useState<Array<{ id: string; name: string }>>([]);
    const [language, setLanguage] = useState<CrmMarketingLanguage>(
        (CRM_MARKETING_LANGUAGES as readonly string[]).includes(list.defaultLanguage) ? (list.defaultLanguage as CrmMarketingLanguage) : 'bg',
    );
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [outcome, setOutcome] = useState<Array<SubscriptionAddRowWire & { name: string }> | null>(null);

    const languageOptions: ComboboxOption[] = useMemo(
        () => CRM_MARKETING_LANGUAGES.map((l) => ({ value: l, label: t(`crm.marketing.language.${l}`) })),
        [t],
    );

    const searchPeople = useCallback(
        async (query: string, signal: AbortSignal): Promise<AsyncOption[]> => {
            const params = new URLSearchParams({ limit: '20' });
            if (query.trim()) params.set('q', query.trim());
            try {
                const page = await apiGet<{ items: Array<{ id: string; fullName: string }> }>(apiUrl(`/crm/people?${params.toString()}`), undefined, {
                    signal,
                });
                return page.items.map((p) => ({ value: p.id, label: p.fullName }));
            } catch {
                return [];
            }
        },
        [apiUrl],
    );

    async function add() {
        if (chosen.length === 0) return;
        setError(null);
        setSaving(true);
        const names = new Map(chosen.map((p) => [p.id, p.name]));
        const result = await crmSend<{ list: MarketingListWire; rows: SubscriptionAddRowWire[] }>(
            apiUrl(`/crm/marketing/lists/${list.id}/subscriptions`),
            'POST',
            { personIds: chosen.map((p) => p.id), language },
            t('crm.marketing.members.addForm.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        setOutcome(result.body.rows.map((r) => ({ ...r, name: names.get(r.personId) ?? t('crm.marketing.members.privatePerson') })));
        setChosen([]);
        onAdded();
    }

    function outcomeLine(row: SubscriptionAddRowWire): string {
        if (row.outcome === 'EXCLUDED') return t(`crm.marketing.members.addForm.excluded.${row.reason ?? 'NOT_FOUND'}`);
        const consent = row.consent ? t(`crm.marketing.members.addForm.consent.${row.consent}`) : '';
        return `${t(`crm.marketing.members.addForm.outcome.${row.outcome}`)}${consent ? ` · ${consent}` : ''}`;
    }

    const title = t('crm.marketing.members.addForm.title');
    const description = t('crm.marketing.members.addForm.description');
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
                    <FormField label={t('crm.marketing.members.addForm.person')} description={t('crm.marketing.members.addForm.personHint', { max: ADD_MAX })}>
                        <AsyncCombobox
                            id="crm-marketing-add-person"
                            value={null}
                            onChange={(o) => {
                                if (!o) return;
                                setChosen((prev) =>
                                    prev.some((p) => p.id === o.value) || prev.length >= ADD_MAX ? prev : [...prev, { id: o.value, name: String(o.label) }],
                                );
                            }}
                            onSearch={searchPeople}
                            placeholder={t('crm.marketing.members.addForm.personPlaceholder')}
                            searchPlaceholder={t('crm.marketing.members.addForm.personSearch')}
                            matchTriggerWidth
                        />
                    </FormField>
                    {chosen.length > 0 && (
                        <ul className="flex flex-wrap gap-tight" id="crm-marketing-add-chosen" aria-label={t('crm.marketing.members.addForm.chosen')}>
                            {chosen.map((p) => (
                                <li key={p.id}>
                                    <Button
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => setChosen((prev) => prev.filter((x) => x.id !== p.id))}
                                        aria-label={t('crm.marketing.members.addForm.unchoose', { name: p.name })}
                                    >
                                        {p.name} ×
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    )}
                    <FormField label={t('crm.marketing.members.addForm.language')}>
                        <Combobox
                            hideSearch
                            matchTriggerWidth
                            options={languageOptions}
                            selected={languageOptions.find((o) => o.value === language) ?? null}
                            setSelected={(o) => {
                                if (o && (CRM_MARKETING_LANGUAGES as readonly string[]).includes(o.value)) setLanguage(o.value as CrmMarketingLanguage);
                            }}
                            id="crm-marketing-add-language"
                        />
                    </FormField>
                    {error && (
                        <InlineNotice variant="error" id="crm-marketing-add-error">
                            {error}
                        </InlineNotice>
                    )}
                    {outcome && (
                        <div className="space-y-tight" id="crm-marketing-add-outcome">
                            <p className="text-sm text-content-default">{t('crm.marketing.members.addForm.outcomeTitle')}</p>
                            <ul className="space-y-tight text-sm">
                                {outcome.map((row) => (
                                    <li key={row.personId} className="flex flex-wrap justify-between gap-compact" data-outcome={row.outcome}>
                                        <span className="text-content-default">{row.name}</span>
                                        <span className="text-content-muted">{outcomeLine(row)}</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t(outcome ? 'crm.marketing.members.addForm.close' : 'crm.common.cancel')}
                    </Button>
                    <Button
                        variant="primary"
                        onClick={() => void add()}
                        disabled={saving || chosen.length === 0}
                        loading={saving}
                        id="crm-marketing-add-confirm"
                    >
                        {t('crm.marketing.members.addForm.confirm', { count: chosen.length })}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
