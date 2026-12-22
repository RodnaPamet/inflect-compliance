'use client';

/**
 * The medical part of an absence (Inflect Business P22.3). Mounted only for a
 * reader who may see it; the server records every reading.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@/components/ui/typography';
import type { MedicalView } from '@/lib/erp/hr/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { ERP_STALE, hrTimePath } from '../_time/time-ui';
import { useHrSend, useHrTimeT } from '../_time/use-hr-time';

export function MedicalPanel({ absenceId, mayEdit, onSaved }: { absenceId: string; mayEdit: boolean; onSaved: () => void }) {
    const t = useHrTimeT();
    const send = useHrSend();
    const path = hrTimePath.medical(absenceId);
    const { data, error, mutate } = useTenantSWR<MedicalView>(path);
    const [draft, setDraft] = useState<{ certificate: string; note: string } | null>(null);
    const [saving, setSaving] = useState(false);
    const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);

    async function save() {
        if (!data || !draft) return;
        setSaving(true);
        setNotice(null);
        const body = {
            medicalCertificateRef: draft.certificate.trim() || null,
            medicalNote: draft.note.trim() || null,
            expectedVersion: data.version,
        };
        const result = await send(path, body, t('erp.hrTime.medical.failed'), 'PUT');
        setSaving(false);
        void mutate();
        // A refusal keeps what was typed, beside the record as it is now.
        if (!result.ok) return setNotice({ tone: 'error', text: result.reason === ERP_STALE ? t('erp.hrTime.common.stale') : result.message });
        setDraft(null);
        setNotice({ tone: 'success', text: t('erp.hrTime.medical.saved') });
        onSaved();
    }

    return (
        <section className="space-y-default" aria-labelledby="hr-medical-heading" data-testid="hr-medical-panel">
            <Heading level={3} id="hr-medical-heading">
                {t('erp.hrTime.medical.heading')}
            </Heading>
            {notice && <InlineNotice variant={notice.tone}>{notice.text}</InlineNotice>}
            {error && !data && <InlineNotice variant="error">{t('erp.hrTime.common.loadFailed')}</InlineNotice>}
            {data && (
                <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm md:grid-cols-[auto_1fr]">
                    <dt className="text-content-muted">{t('erp.hrTime.medical.certificate')}</dt>
                    <dd>{data.medicalCertificateRef ?? t('erp.hrTime.common.notRecorded')}</dd>
                    <dt className="text-content-muted">{t('erp.hrTime.medical.note')}</dt>
                    <dd className="whitespace-pre-wrap">{data.medicalNote ?? t('erp.hrTime.common.notRecorded')}</dd>
                </dl>
            )}
            {data && mayEdit && !draft && (
                <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setDraft({ certificate: data.medicalCertificateRef ?? '', note: data.medicalNote ?? '' })}
                    id="hr-medical-edit"
                >
                    {t('erp.hrTime.medical.edit')}
                </Button>
            )}
            {draft && (
                <div className="space-y-default">
                    <FormField label={t('erp.hrTime.medical.certificate')}>
                        <Input id="hr-medical-certificate" autoComplete="off" value={draft.certificate} onChange={(e) => setDraft({ ...draft, certificate: e.target.value })} />
                    </FormField>
                    <FormField label={t('erp.hrTime.medical.note')}>
                        <Textarea id="hr-medical-note" rows={3} value={draft.note} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
                    </FormField>
                    <div className="flex flex-wrap justify-end gap-compact">
                        <Button variant="secondary" size="sm" onClick={() => setDraft(null)} disabled={saving}>
                            {t('erp.hrTime.common.cancel')}
                        </Button>
                        <Button variant="primary" size="sm" onClick={() => void save()} disabled={saving} loading={saving} id="hr-medical-save">
                            {t('erp.hrTime.medical.save')}
                        </Button>
                    </div>
                </div>
            )}
        </section>
    );
}
