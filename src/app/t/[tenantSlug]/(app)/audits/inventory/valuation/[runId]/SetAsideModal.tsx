'use client';

/** Set a valuation aside, with why (Infleqt Audit 7c). It and all it holds stay; it cannot be taken back. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import type { RunView } from '@/app-layer/usecases/audit-inventory-runs';
import { apiPatch } from '@/lib/api-client';
import { REASON_MAX } from '@/lib/audit-inventory/count';
import { RUN_SET_ASIDE_CODES, type RunSetAsideCode } from '@/lib/audit-inventory/runs';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { runPath, useValuationWords } from '../_components/valuation-ui';

export function SetAsideModal({ run, onClose, onSetAside }: { run: RunView; onClose: () => void; onSetAside: (run: RunView) => void }) {
    const words = useValuationWords();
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
            onSetAside(await apiPatch<RunView>(apiUrl(runPath(run.id)), { setAside: { code, note: note.trim() || null } }));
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
                        <RadioGroup id="valuation-aside-code" aria-label={t('aside.why')} value={code ?? ''} onValueChange={(next) => (setMissing(null), setCode(next as RunSetAsideCode))} className="gap-0">
                            {RUN_SET_ASIDE_CODES.map((one) => (
                                <label key={one} htmlFor={`valuation-aside-${one}`} className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                                    <RadioGroupItem value={one} id={`valuation-aside-${one}`} />
                                    {t(`aside.code.${one}`)}
                                </label>
                            ))}
                        </RadioGroup>
                    </FormField>
                    <FormField label={tCount('enter.note')} required={code === 'OTHER_REASON'} error={missing === 'note' ? t('refused.NOTE_NEEDED') : undefined}>
                        <Textarea id="valuation-aside-note" rows={3} maxLength={REASON_MAX} value={note} onChange={(e) => (setMissing(null), setNote(e.target.value))} />
                    </FormField>
                    {error && (
                        <InlineNotice variant="error" id="valuation-aside-error">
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
                    <Button variant="primary" onClick={() => void save()} loading={saving} disabled={saving} id="valuation-aside-save">
                        {t('aside.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
