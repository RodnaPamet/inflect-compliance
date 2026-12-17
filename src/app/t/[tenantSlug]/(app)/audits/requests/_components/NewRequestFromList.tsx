'use client';
/**
 * The all-requests list's own "Request" button (Infleqt Audit 3d, #6239;
 * owner decision 72). A request belongs to one audit, so the button first asks
 * which: the workspace's open audits (not completed or cancelled, which take
 * no new request), newest first. Then the same request form the audit's own
 * panel opens, for that audit. Offered only to somebody doing audit fieldwork,
 * as the server's create route requires.
 */
import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from '@inflect/ui/components/ui/icons/glyphs';

import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { isAuditReadOnly } from '@/lib/audit-lifecycle';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { unwrapCappedList, type CappedList } from '@/lib/list-backfill-cap';
import { CACHE_KEYS } from '@/lib/swr-keys';

import { RequestFormModal } from './RequestFormModal';
import type { EvidenceRequestRow } from './request-types';

interface AuditChoice {
    id: string;
    title: string;
    status: string;
    createdAt?: string;
}

/** The audits a new request may belong to: open ones, newest first. */
export function openAuditChoices(audits: readonly AuditChoice[]): AuditChoice[] {
    return audits
        .filter((a) => !isAuditReadOnly(a.status))
        .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
}

export function NewRequestFromList({ tenantSlug, onSaved }: { tenantSlug: string; onSaved: (row: EvidenceRequestRow) => void }) {
    const t = useTranslations('audits');
    const [choosing, setChoosing] = useState(false);
    const [picked, setPicked] = useState<ComboboxOption | null>(null);
    const [auditId, setAuditId] = useState<string | null>(null);
    const auditsQuery = useTenantSWR<CappedList<AuditChoice> | AuditChoice[]>(choosing ? CACHE_KEYS.audits.list() : null);
    const options = useMemo<ComboboxOption[] | undefined>(() => {
        if (!auditsQuery.data) return undefined;
        return openAuditChoices(unwrapCappedList(auditsQuery.data)).map((a) => ({ value: a.id, label: a.title }));
    }, [auditsQuery.data]);

    return (
        <>
            <Button
                variant="secondary"
                size="sm"
                icon={<Plus />}
                id="evidence-requests-new"
                onClick={() => {
                    setPicked(null);
                    setChoosing(true);
                }}
            >
                {t('evidenceRequests.panel.new')}
            </Button>
            {choosing && (
                <Modal showModal setShowModal={(o) => { if (!o) setChoosing(false); }}>
                    <Modal.Header title={t('evidenceRequests.chooseAudit.title')} />
                    <Modal.Body>
                        <div className="space-y-default">
                            <p className="text-sm text-content-muted">{t('evidenceRequests.chooseAudit.hint')}</p>
                            {options && options.length === 0 ? (
                                <p className="text-sm text-content-muted" id="evidence-requests-new-no-audit">
                                    {t('evidenceRequests.chooseAudit.none')}
                                </p>
                            ) : (
                                <FormField label={t('evidenceRequests.chooseAudit.label')}>
                                    <Combobox
                                        id="evidence-requests-new-audit"
                                        options={options}
                                        selected={picked}
                                        setSelected={setPicked}
                                        placeholder={t('evidenceRequests.chooseAudit.placeholder')}
                                        matchTriggerWidth
                                        forceDropdown
                                    />
                                </FormField>
                            )}
                        </div>
                    </Modal.Body>
                    <Modal.Footer>
                        <Modal.Actions>
                            <Button variant="ghost" size="sm" onClick={() => setChoosing(false)}>
                                {t('evidenceRequests.form.cancel')}
                            </Button>
                            <Button
                                variant="primary"
                                size="sm"
                                id="evidence-requests-new-continue"
                                disabled={!picked}
                                onClick={() => {
                                    if (!picked) return;
                                    setChoosing(false);
                                    setAuditId(picked.value);
                                }}
                            >
                                {t('evidenceRequests.chooseAudit.continue')}
                            </Button>
                        </Modal.Actions>
                    </Modal.Footer>
                </Modal>
            )}
            {auditId && (
                <RequestFormModal
                    open
                    setOpen={(o) => { if (!o) setAuditId(null); }}
                    tenantSlug={tenantSlug}
                    auditId={auditId}
                    onSaved={(row) => {
                        setAuditId(null);
                        onSaved(row);
                    }}
                />
            )}
        </>
    );
}
