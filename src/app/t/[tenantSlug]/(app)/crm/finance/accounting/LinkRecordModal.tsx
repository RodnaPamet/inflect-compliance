'use client';

/**
 * Links a CRM customer or product to the book's id (Inflect Business P07.2b),
 * or replaces the link a record has. The record is chosen by name, the book's
 * id typed or carried from the book's list. Once a record is chosen its
 * current link is read, shown, and named in the request, so a change made
 * meanwhile is refused rather than overwritten. The server asks the book
 * first: an id the book does not hold is refused, and a book this deployment
 * cannot reach records the id as typed.
 *
 * One command id per change: the same record, id and replaced link sent
 * again after a lost answer replays the first result; anything else is a new
 * command.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AsyncCombobox, type AsyncOption } from '@/components/ui/async-combobox';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { apiGet } from '@/lib/api-client';
import { crmSend } from '@/lib/crm/send';
import type { AccountingLinkKindValue } from '@/lib/crm/accounting/screens';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { commandFor, linkBody, linkCommandPath, linkListPath, type LinkPage, type LinkResultWire, type LinkWire } from './accounting-links-ui';

export interface LinkRecordStart {
    localId: string | null;
    localLabel: string | null;
    externalId: string;
}

/** The record's link as last read: still reading, or the link (null when it has none). */
type Current = { state: 'idle' } | { state: 'reading' } | { state: 'read'; link: LinkWire | null } | { state: 'failed' };

export function LinkRecordModal({
    connectionId,
    kind,
    start,
    onClose,
    onDone,
}: {
    connectionId: string;
    kind: AccountingLinkKindValue;
    start: LinkRecordStart;
    onClose: () => void;
    onDone: (result: LinkResultWire) => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [localId, setLocalId] = useState<string | null>(start.localId);
    const [externalId, setExternalId] = useState(start.externalId);
    // The read is kept with the record it answers for, so a change of record
    // reads as "reading" until its own answer arrives, with no state set in
    // the effect itself.
    const [currentRead, setCurrentRead] = useState<{ forId: string; result: Current } | null>(null);
    const current: Current = !localId
        ? { state: 'idle' }
        : currentRead && currentRead.forId === localId
          ? currentRead.result
          : { state: 'reading' };
    const [command, setCommand] = useState<{ key: string; id: string } | null>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [warning, setWarning] = useState<string | null>(null);

    useEffect(() => {
        if (!localId) return;
        let live = true;
        apiGet<LinkPage>(apiUrl(linkListPath(connectionId, kind, { localId }))).then(
            (page) => {
                if (live) setCurrentRead({ forId: localId, result: { state: 'read', link: page.links[0] ?? null } });
            },
            () => {
                if (live) setCurrentRead({ forId: localId, result: { state: 'failed' } });
            },
        );
        return () => {
            live = false;
        };
    }, [apiUrl, connectionId, kind, localId]);

    const search = useCallback(
        async (query: string, signal: AbortSignal): Promise<AsyncOption[]> => {
            const params = new URLSearchParams({ limit: '20' });
            if (query.trim()) params.set('q', query.trim());
            try {
                if (kind === 'CUSTOMER') {
                    const page = await apiGet<{ items: Array<{ id: string; name: string }> }>(apiUrl(`/crm/accounts?${params.toString()}`), undefined, {
                        signal,
                    });
                    return page.items.map((a) => ({ value: a.id, label: a.name }));
                }
                const page = await apiGet<{ products: Array<{ id: string; productName: string }> }>(apiUrl(`/crm/products?${params.toString()}`), undefined, {
                    signal,
                });
                return page.products.map((p) => ({ value: p.id, label: p.productName }));
            } catch {
                return [];
            }
        },
        [apiUrl, kind],
    );

    async function save() {
        if (current.state === 'reading') return;
        if (current.state === 'failed' || (localId && current.state !== 'read')) {
            setError(t('crm.finance.accounting.form.currentUnread'));
            return;
        }
        const draft = { kind, localId, externalId, expectedLinkId: current.state === 'read' ? (current.link?.id ?? null) : null };
        const next = commandFor(command, draft);
        const built = linkBody(draft, next.id);
        if (!built.ok) {
            setError(t(`crm.finance.accounting.form.missing.${built.missing === 'record' ? kind : built.missing}` as Parameters<typeof t>[0]));
            return;
        }
        setCommand(next);
        setSaving(true);
        setError(null);
        setWarning(null);
        const result = await crmSend<LinkResultWire>(apiUrl(linkCommandPath(connectionId)), 'POST', built.body, t('crm.finance.accounting.sendFailed'));
        setSaving(false);
        if (result.ok) {
            onDone(result.body);
            return;
        }
        if (result.reason === 'CRM_ACCOUNTING_LINK_CHANGED') {
            const latest = result.details?.current;
            setCurrentRead({ forId: built.body.localId, result: { state: 'read', link: latest && typeof latest === 'object' ? (latest as LinkWire) : null } });
            setWarning(t('crm.finance.accounting.form.changed'));
            return;
        }
        setError(result.message);
    }

    const title = t(`crm.finance.accounting.form.title.${kind}` as Parameters<typeof t>[0]);
    const description = t('crm.finance.accounting.form.body');
    const recordOption = start.localId && start.localLabel ? [{ value: start.localId, label: start.localLabel }] : undefined;
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <form
                    className="space-y-default"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void save();
                    }}
                >
                    <FormField label={t(`crm.finance.accounting.form.record.${kind}` as Parameters<typeof t>[0])} required>
                        <AsyncCombobox
                            id="crm-accounting-link-record"
                            value={localId}
                            onChange={(o) => {
                                setLocalId(o?.value ?? null);
                                setWarning(null);
                            }}
                            onSearch={search}
                            initialOptions={recordOption}
                            placeholder={t(`crm.finance.accounting.form.recordPlaceholder.${kind}` as Parameters<typeof t>[0])}
                            searchPlaceholder={t('crm.finance.accounting.form.recordSearch')}
                            matchTriggerWidth
                        />
                    </FormField>
                    {current.state === 'read' && current.link && (
                        <p className="text-sm text-content-muted" id="crm-accounting-link-current">
                            {t('crm.finance.accounting.form.replaces', { id: current.link.externalId })}
                        </p>
                    )}
                    <FormField
                        label={t('crm.finance.accounting.form.externalId')}
                        description={t(`crm.finance.accounting.form.externalIdHint.${kind}` as Parameters<typeof t>[0])}
                        required
                    >
                        <Input
                            id="crm-accounting-link-external"
                            value={externalId}
                            maxLength={64}
                            autoComplete="off"
                            inputMode={kind === 'CUSTOMER' ? 'numeric' : undefined}
                            onChange={(e) => setExternalId(e.target.value)}
                        />
                    </FormField>
                    {warning && (
                        <InlineNotice variant="warning" id="crm-accounting-link-warning">
                            {warning}
                        </InlineNotice>
                    )}
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-accounting-link-error">
                            {error}
                        </p>
                    )}
                </form>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button
                        variant="primary"
                        onClick={() => void save()}
                        disabled={saving || current.state === 'reading'}
                        loading={saving}
                        id="crm-accounting-link-save"
                    >
                        {t('crm.finance.accounting.form.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
