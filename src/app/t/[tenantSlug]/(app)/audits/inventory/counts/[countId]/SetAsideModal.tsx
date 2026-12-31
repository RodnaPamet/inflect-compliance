'use client';

/** Set a test count aside, with why (Infleqt Audit 7b). It and all it holds stay; it cannot be taken back. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import type { CountView } from '@/app-layer/usecases/audit-inventory-counts';
import { apiPatch } from '@/lib/api-client';
import { REASON_MAX, SET_ASIDE_CODES, type SetAsideCode } from '@/lib/audit-inventory/count';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import { countPath, useCountWords } from '../_components/count-ui';

export function SetAsideModal({ count, onClose, onSetAside }: { count: CountView; onClose: () => void; onSetAside: (count: CountView) => void }) {
    const words = useCountWords();
    const { t } = words;
    const tc = useTranslations('common');
    const apiUrl = useTenantApiUrl();
    const [code, setCode] = useState<SetAsideCode | null>(null);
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
            onSetAside(await apiPatch<CountView>(apiUrl(countPath(count.id)), { setAside: { code, note: note.trim() || null }, expectedVersion: count.version }));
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
                    <FormField label={t('aside.why')} required error={missing === 'code' ? t('refused.REMARK_NEEDED') : undefined}>
                        <RadioGroup id="count-aside-code" aria-label={t('aside.why')} value={code ?? ''} onValueChange={(next) => setCode(next as SetAsideCode)} className="gap-0">
                            {SET_ASIDE_CODES.map((one) => (
                                <label key={one} htmlFor={`count-aside-${one}`} className="flex min-h-11 cursor-pointer items-center gap-compact text-sm text-content-default">
                                    <RadioGroupItem value={one} id={`count-aside-${one}`} />
                                    {t(`aside.code.${one}`)}
                                </label>
                            ))}
                        </RadioGroup>
                    </FormField>
                    <FormField label={t('enter.note')} required={code === 'OTHER_REASON'} error={missing === 'note' ? t('refused.NOTE_NEEDED') : undefined}>
                        <Textarea id="count-aside-note" rows={3} maxLength={REASON_MAX} value={note} onChange={(e) => setNote(e.target.value)} />
                    </FormField>
                    {error && (
                        <InlineNotice variant="error" id="count-aside-error">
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
                    <Button variant="primary" onClick={() => void save()} loading={saving} disabled={saving} id="count-aside-save">
                        {t('aside.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
