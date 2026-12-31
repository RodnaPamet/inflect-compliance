'use client';

/**
 * How long the client's files are kept (Infleqt Audit, owner decision 24), on
 * a client workspace's Members page beside the client's people. A partner or
 * manager picks a number of years, or none.
 *
 * Before a period is saved the server says how many files are already past it.
 * None, and it is saved; otherwise the person confirms those numbers, and the
 * save names them, so a number that moved meanwhile is asked about again.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { Heading } from '@/components/ui/typography';
import { InlineNotice } from '@/components/ui/inline-notice';
import { apiRefusalMessage } from '@/lib/api-error';
import { CLIENT_FILE_RETENTION_YEARS, totalPastDue, type ClientFilesPastDue } from '@/lib/client/file-retention';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

const NONE = 'none';
const PATH = '/admin/client-people/file-retention';

interface Refusal {
    error?: { details?: { reason?: string; years?: number | null; pastDue?: ClientFilesPastDue } };
}

export function ClientFileRetentionSection() {
    const t = useTranslations('admin');
    const apiUrl = useTenantApiUrl();
    /** The period in force; undefined until it is read. */
    const [stored, setStored] = useState<number | null | undefined>(undefined);
    const [chosen, setChosen] = useState<number | null>(null);
    const [saving, setSaving] = useState(false);
    const [confirming, setConfirming] = useState<ClientFilesPastDue | null>(null);
    const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

    const options: ComboboxOption[] = useMemo(
        () => [
            { value: NONE, label: t('clientPeople.retention.none') },
            ...CLIENT_FILE_RETENTION_YEARS.map((years) => ({
                value: String(years),
                label: t('clientPeople.retention.years', { years }),
            })),
        ],
        [t],
    );

    const show = useCallback((years: number | null) => {
        setStored(years);
        setChosen(years);
    }, []);

    useEffect(() => {
        void (async () => {
            const res = await fetch(apiUrl(PATH)).catch(() => null);
            const body = res?.ok ? ((await res.json().catch(() => null)) as { years?: number | null } | null) : null;
            if (body && (body.years === null || typeof body.years === 'number')) show(body.years);
            else setNotice({ tone: 'error', text: t('clientPeople.retention.loadFailed') });
        })();
    }, [apiUrl, show, t]);

    const save = useCallback(
        async (confirmed?: ClientFilesPastDue) => {
            setNotice(null);
            setSaving(true);
            try {
                if (chosen !== null && !confirmed) {
                    const res = await fetch(apiUrl(`${PATH}?years=${chosen}`));
                    if (!res.ok) throw new Error('unread');
                    const { pastDue } = (await res.json()) as { pastDue: ClientFilesPastDue };
                    if (totalPastDue(pastDue) > 0) {
                        setConfirming(pastDue);
                        return;
                    }
                }
                const res = await fetch(apiUrl(PATH), {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ years: chosen, expectedYears: stored, ...(confirmed ? { confirmed } : {}) }),
                });
                if (res.ok) {
                    setStored(chosen);
                    setNotice({ tone: 'success', text: t('clientPeople.retention.saved') });
                    return;
                }
                const body = (await res.json().catch(() => null)) as Refusal | null;
                const details = body?.error?.details;
                if (details?.reason === 'CLIENT_FILE_RETENTION_NOT_CONFIRMED' && details.pastDue) {
                    setConfirming(details.pastDue);
                    return;
                }
                if (details?.reason === 'CLIENT_FILE_RETENTION_CHANGED_MEANWHILE') show(details.years ?? null);
                const fallback = t('clientPeople.retention.saveFailed');
                setNotice({ tone: 'error', text: res.status >= 500 ? fallback : apiRefusalMessage(body, fallback) });
            } catch {
                setNotice({ tone: 'error', text: t('clientPeople.retention.saveFailed') });
            } finally {
                setSaving(false);
            }
        },
        [apiUrl, chosen, show, stored, t],
    );

    return (
        <section className="space-y-default" aria-labelledby="client-file-retention-heading" data-testid="client-file-retention-section">
            <div>
                <Heading level={2} id="client-file-retention-heading">
                    {t('clientPeople.retention.title')}
                </Heading>
                <p className="text-sm text-content-muted">{t('clientPeople.retention.description')}</p>
            </div>
            {notice && (
                <InlineNotice variant={notice.tone} icon={null}>
                    <span data-testid="client-file-retention-notice">{notice.text}</span>
                </InlineNotice>
            )}
            <div className="flex flex-wrap items-end gap-compact">
                <div className="w-full md:w-80">
                    <FormField label={t('clientPeople.retention.label')}>
                        <Combobox
                            hideSearch
                            matchTriggerWidth
                            id="client-file-retention-years"
                            options={options}
                            selected={stored === undefined ? null : (options.find((o) => o.value === String(chosen ?? NONE)) ?? null)}
                            setSelected={(option) => {
                                if (option) setChosen(option.value === NONE ? null : Number(option.value));
                            }}
                            disabled={stored === undefined || saving}
                        />
                    </FormField>
                </div>
                <Button
                    variant="secondary"
                    id="client-file-retention-save"
                    onClick={() => void save()}
                    disabled={stored === undefined || saving || chosen === stored}
                    loading={saving}
                >
                    {t('clientPeople.retention.save')}
                </Button>
            </div>
            <p className="text-sm text-content-muted">{t('clientPeople.retention.hintRequest')}</p>
            <p className="text-sm text-content-muted">{t('clientPeople.retention.hintEvidence')}</p>

            <ConfirmDialog
                showModal={confirming !== null}
                setShowModal={(open) => {
                    if (!open) setConfirming(null);
                }}
                tone="danger"
                confirmLabel={t('clientPeople.retention.confirmLabel')}
                title={t('clientPeople.retention.confirmTitle')}
                description={
                    confirming
                        ? [
                              confirming.requestFiles > 0 &&
                                  t('clientPeople.retention.confirmRequest', { count: confirming.requestFiles }),
                              confirming.evidenceFiles > 0 &&
                                  t('clientPeople.retention.confirmEvidence', { count: confirming.evidenceFiles }),
                          ]
                              .filter(Boolean)
                              .join(' ')
                        : undefined
                }
                // Not awaited: the dialog closes now, and opens again if the numbers moved.
                onConfirm={() => {
                    if (confirming) void save(confirming);
                }}
                onCancel={() => setConfirming(null)}
            />
        </section>
    );
}
