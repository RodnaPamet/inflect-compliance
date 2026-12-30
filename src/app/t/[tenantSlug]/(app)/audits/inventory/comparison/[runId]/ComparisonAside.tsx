'use client';

/** Set a comparison aside, with why, and download it as an Excel file (Infleqt Audit 7e). */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { FileSpreadsheet } from 'lucide-react';

import { exportRefusalReason, fileNameOf } from '@/components/evidence-requests/ExportExcelButton';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import type { ComparisonRunView } from '@/app-layer/usecases/audit-inventory-comparison';
import { apiPatch } from '@/lib/api-client';
import { REASON_MAX } from '@/lib/audit-inventory/count';
import { RUN_SET_ASIDE_CODES, type RunSetAsideCode } from '@/lib/audit-inventory/runs';
import { saveBlob } from '@/lib/save-blob';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { runPath } from '../../valuation/_components/valuation-ui';
import { useComparisonWords } from '../_components/comparison-ui';

export function SetComparisonAside({ run, onClose, onSetAside }: { run: ComparisonRunView; onClose: () => void; onSetAside: (run: ComparisonRunView) => void }) {
    const words = useComparisonWords();
    const { t, tCount } = words;
    const tc = useTranslations('common');
    const apiUrl = useTenantApiUrl();
    const [code, setCode] = useState<RunSetAsideCode | null>(null);
    const [note, setNote] = useState('');
    const [missing, setMissing] = useState<'code' | 'note' | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function save() {
        const lacks = code === null ? 'code' : code === 'OTHER_REASON' && note.trim() === '' ? 'note' : null;
        setMissing(lacks);
        if (lacks) return;
        setSaving(true);
        setError(null);
        try {
            onSetAside(await apiPatch<ComparisonRunView>(apiUrl(runPath(run.id)), { setAside: { code, note: note.trim() || null } }));
        } catch (err) {
            setError(words.refusal(err));
            setSaving(false);
        }
    }
    return (
        <Modal showModal setShowModal={(next) => !next && !saving && onClose()} title={t('aside.title')} description={t('aside.text')}>
            <Modal.Header title={t('aside.title')} description={t('aside.text')} />
            <Modal.Body>
                <div className="space-y-default">
                    <FormField label={t('aside.why')} required error={missing === 'code' ? t('refused.CODE_NEEDED') : undefined}>
                        <RadioGroup id="comparison-aside-code" aria-label={t('aside.why')} value={code ?? ''} onValueChange={(next) => (setMissing(null), setCode(next as RunSetAsideCode))} className="gap-0">
                            {RUN_SET_ASIDE_CODES.map((one) => (
                                <label key={one} htmlFor={`comparison-aside-${one}`} className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                                    <RadioGroupItem value={one} id={`comparison-aside-${one}`} />
                                    {t(`aside.code.${one}`)}
                                </label>
                            ))}
                        </RadioGroup>
                    </FormField>
                    <FormField label={tCount('enter.note')} required={code === 'OTHER_REASON'} error={missing === 'note' ? t('refused.NOTE_NEEDED') : undefined}>
                        <Textarea id="comparison-aside-note" rows={3} maxLength={REASON_MAX} value={note} onChange={(e) => (setMissing(null), setNote(e.target.value))} />
                    </FormField>
                    {error && (
                        <InlineNotice variant="error" id="comparison-aside-error">
                            {error}
                        </InlineNotice>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {tc('cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} loading={saving} disabled={saving} id="comparison-aside-save">
                        {t('aside.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}

const EXPORT_MS = 120_000;

/** Fetched, so a refusal is said in words and not saved as a file. */
export function ExportComparison({ runId }: { runId: string }) {
    const words = useComparisonWords();
    const { t } = words;
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [busy, setBusy] = useState(false);
    async function download() {
        setBusy(true);
        try {
            const res = await fetch(apiUrl(`${runPath(runId)}/export`), { signal: AbortSignal.timeout(EXPORT_MS) });
            if (!res.ok) {
                const reason = exportRefusalReason(await res.json().catch(() => null));
                const why = words.refusal({ status: res.status, details: reason === null ? undefined : { reason } });
                toast.error(reason !== null || res.status === 404 ? t('result.excelRefused', { why }) : t('result.excelFailed'));
                return;
            }
            saveBlob(await res.blob(), fileNameOf(res.headers.get('Content-Disposition'), 'count-comparison.xlsx'));
        } catch {
            toast.error(t('result.excelFailed'));
        } finally {
            setBusy(false);
        }
    }
    return (
        <Button variant="secondary" size="sm" onClick={() => void download()} loading={busy} disabled={busy} id="comparison-export" icon={<FileSpreadsheet className="size-4" aria-hidden="true" />}>
            {t('result.excel')}
        </Button>
    );
}
