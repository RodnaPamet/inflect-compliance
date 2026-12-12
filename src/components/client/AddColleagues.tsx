'use client';
/**
 * A Client manager adds colleagues to a request (Infleqt Audit 3c, #6238;
 * owner decisions 46, 47, 67, 68). It only adds, so the picker offers the
 * company's people not yet on the request; the server holds every rule.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';

import type { Act } from './ClientRequestDetail';

/** At most this many people answer a request, as the server holds it. */
const MAX_REQUESTEES = 5;

export function AddColleagues({ tenantSlug, onRequest, onAct }: { tenantSlug: string; onRequest: readonly string[]; onAct: Act }) {
    const t = useTranslations('clientRequests');
    const [open, setOpen] = useState(false);
    const [options, setOptions] = useState<ComboboxOption[] | undefined>(undefined);
    const [failed, setFailed] = useState(false);
    const [picked, setPicked] = useState<ComboboxOption[]>([]);
    const [busy, setBusy] = useState(false);
    const room = MAX_REQUESTEES - onRequest.length;

    const start = async () => {
        setOpen(true);
        setPicked([]);
        setFailed(false);
        setOptions(undefined);
        try {
            const res = await fetch(`/api/t/${encodeURIComponent(tenantSlug)}/client/colleagues`);
            const body = (await res.json().catch(() => null)) as { colleagues?: Array<{ id: string; name: string | null }> } | null;
            if (!res.ok || !Array.isArray(body?.colleagues)) throw new Error(String(res.status));
            const on = new Set(onRequest);
            setOptions(
                body.colleagues
                    .filter((c) => !on.has(c.id))
                    .map((c) => ({ value: c.id, label: c.name ?? t('someone') })),
            );
        } catch {
            setFailed(true);
            setOptions([]);
        }
    };

    const save = async () => {
        setBusy(true);
        const ok = await onAct(
            '/colleagues',
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ userIds: picked.map((o) => o.value) }),
            },
            t('colleaguesFailed'),
        );
        setBusy(false);
        if (ok) setOpen(false);
    };

    return (
        <>
            <Button variant="secondary" size="sm" icon={<Plus />} id="client-request-add-colleagues" onClick={() => void start()} disabled={room <= 0}>
                {t('colleagues')}
            </Button>
            {open && (
                <Modal showModal setShowModal={(o) => { if (!o) setOpen(false); }}>
                    <Modal.Header title={t('colleaguesTitle')} />
                    <Modal.Body>
                        <div className="space-y-default">
                            <p className="text-sm text-content-muted">{t('colleaguesHint', { room })}</p>
                            {failed ? (
                                <InlineNotice variant="error" icon={null}>{t('colleaguesLoadFailed')}</InlineNotice>
                            ) : options && options.length === 0 ? (
                                <p className="text-sm text-content-muted" id="client-request-colleagues-none">{t('colleaguesNone')}</p>
                            ) : (
                                <FormField label={t('colleaguesLabel')}>
                                    <Combobox
                                        id="client-request-colleagues"
                                        multiple
                                        options={options}
                                        selected={picked}
                                        setSelected={(next) => setPicked(next.slice(0, Math.max(room, 0)))}
                                        placeholder={t('colleaguesPlaceholder')}
                                        matchTriggerWidth
                                        forceDropdown
                                    />
                                </FormField>
                            )}
                        </div>
                    </Modal.Body>
                    <Modal.Footer>
                        <Modal.Actions>
                            <Button variant="secondary" onClick={() => setOpen(false)}>{t('cancel')}</Button>
                            <Button
                                variant="primary"
                                id="client-request-colleagues-save"
                                onClick={() => void save()}
                                disabled={busy || picked.length === 0}
                            >
                                {t('colleaguesSave')}
                            </Button>
                        </Modal.Actions>
                    </Modal.Footer>
                </Modal>
            )}
        </>
    );
}
