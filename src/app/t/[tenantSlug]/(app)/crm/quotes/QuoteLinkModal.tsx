'use client';

/**
 * Make a customer link to an approved offer (Inflect Business P06.3c): the
 * offer PDF in one language, readable without signing in until the link
 * expires (1 to 30 days) or is revoked.
 *
 * The server keeps only a digest of the link, so its address is shown here
 * once, right after it is made, for the person to copy and send themselves;
 * nothing is emailed. One command id per opening: a make sent twice makes
 * one link, and the replay carries no address (it was never kept), which the
 * dialog says plainly rather than showing nothing.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { CopyText } from '@/components/ui/copy-text';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { newQuoteCommandId, QUOTE_DOCUMENT_LOCALES, type QuoteDocumentLocaleValue } from './quote-ui';

/** The lifetimes offered, in days; the server takes 1 to 30. */
export const QUOTE_LINK_DAY_CHOICES = [3, 7, 14, 30] as const;

/** The public address of a customer link token. */
export function customerLinkAddress(origin: string, token: string): string {
    return `${origin}/api/crm-quote-document/${encodeURIComponent(token)}`;
}

export function QuoteLinkModal({
    revisionId,
    defaultLocale,
    open,
    onClose,
    onMade,
}: {
    revisionId: string;
    defaultLocale: QuoteDocumentLocaleValue;
    open: boolean;
    onClose: () => void;
    /** Called once the server made (or replayed) the link, so the list is read again. */
    onMade: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [locale, setLocale] = useState<QuoteDocumentLocaleValue>(defaultLocale);
    const [days, setDays] = useState<number>(14);
    const [commandId, setCommandId] = useState<string>(() => newQuoteCommandId('crm-quote-link'));
    const [made, setMade] = useState<{ address: string | null } | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setLocale(defaultLocale);
        setDays(14);
        setCommandId(newQuoteCommandId('crm-quote-link'));
        setMade(null);
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    async function make() {
        setSaving(true);
        setError(null);
        const result = await crmSend<{ token: string | null }>(
            apiUrl(`/crm/quote-revisions/${revisionId}/document-links`),
            'POST',
            { locale, expiresInDays: days, commandId },
            t('crm.quotes.link.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        setMade({ address: result.body.token ? customerLinkAddress(window.location.origin, result.body.token) : null });
        onMade();
    }

    const localeOptions = QUOTE_DOCUMENT_LOCALES.map((l) => ({ value: l, label: t(`crm.quotes.locale.${l}`), id: `crm-quote-link-locale-${l}` }));
    const dayOptions: ComboboxOption[] = QUOTE_LINK_DAY_CHOICES.map((d) => ({ value: String(d), label: t('crm.quotes.link.days', { days: d }) }));
    const title = t('crm.quotes.link.title');
    const description = t('crm.quotes.link.description');
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                {made ? (
                    <div className="space-y-default" id="crm-quote-link-made">
                        {made.address ? (
                            <>
                                <InlineNotice variant="warning">{t('crm.quotes.link.shownOnce')}</InlineNotice>
                                <FormField label={t('crm.quotes.link.address')}>
                                    <CopyText value={made.address} truncate label={t('crm.quotes.link.copy')}>
                                        <span id="crm-quote-link-address">{made.address}</span>
                                    </CopyText>
                                </FormField>
                            </>
                        ) : (
                            <InlineNotice variant="info">{t('crm.quotes.link.replayed')}</InlineNotice>
                        )}
                    </div>
                ) : (
                    <div className="space-y-default">
                        <FormField label={t('crm.quotes.field.language')}>
                            <ToggleGroup
                                size="sm"
                                options={localeOptions}
                                selected={locale}
                                selectAction={(v) => setLocale(v === 'en' ? 'en' : 'bg')}
                                ariaLabel={t('crm.quotes.field.language')}
                            />
                        </FormField>
                        <FormField label={t('crm.quotes.field.linkExpiry')}>
                            <Combobox
                                hideSearch
                                id="crm-quote-link-days"
                                options={dayOptions}
                                selected={dayOptions.find((o) => o.value === String(days)) ?? null}
                                setSelected={(o) => setDays(o ? Number(o.value) : 14)}
                                matchTriggerWidth
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                        {error && (
                            <p className="text-sm text-content-error" role="alert" id="crm-quote-link-error">
                                {error}
                            </p>
                        )}
                    </div>
                )}
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    {!made && (
                        <Button variant="ghost" onClick={onClose} disabled={saving}>
                            {t('crm.common.cancel')}
                        </Button>
                    )}
                    <Button
                        variant="primary"
                        onClick={made ? onClose : () => void make()}
                        disabled={saving}
                        loading={saving}
                        id="crm-quote-link-confirm"
                    >
                        {made ? t('crm.quotes.link.done') : t('crm.quotes.link.make')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
