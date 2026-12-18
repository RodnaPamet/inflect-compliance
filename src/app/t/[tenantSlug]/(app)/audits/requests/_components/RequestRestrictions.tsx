'use client';

/**
 * A request's restrictions on the client (Infleqt Audit 4Ul; owner decisions
 * 148-151): who sees it, who downloads its files, whether a client adds
 * colleagues. All off unless the firm turns one on.
 *
 *   • `RestrictionChoices` — the three switches, used by the request form and
 *     by the dialog on the request page.
 *   • `RequestRestrictionsField` — the request page's fact: the restrictions
 *     in force, and "Change" while the server says the caller may change them
 *     (`clientRestrictions.editable`).
 *
 * Shown only in an audit firm's client workspace: a request elsewhere has no
 * client, and the server neither sends nor takes them there.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { useToast } from '@/components/ui/hooks';
import { Modal } from '@/components/ui/modal';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import {
    NO_RESTRICTIONS,
    REQUEST_RESTRICTIONS,
    type RequestRestriction,
    type RequestRestrictions,
} from '@/lib/audit-evidence-requests/restrictions';
import { EVIDENCE_REQUESTS_ENDPOINT, refusalMessage, type EvidenceRequestRow } from './request-types';

export function RestrictionChoices({
    idPrefix,
    value,
    onChange,
    disabled,
}: {
    idPrefix: string;
    value: RequestRestrictions;
    onChange: (next: RequestRestrictions) => void;
    disabled?: boolean;
}) {
    const t = useTranslations('audits.evidenceRequests.restrictions');
    return (
        <ul className="space-y-default" id={`${idPrefix}-choices`}>
            {REQUEST_RESTRICTIONS.map((key) => {
                const id = `${idPrefix}-${key}`;
                return (
                    <li key={key}>
                        {/* The label wraps its checkbox, so the whole line toggles it. */}
                        <label className="flex items-start gap-tight text-sm text-content-default">
                            <Checkbox
                                id={id}
                                checked={value[key]}
                                disabled={disabled}
                                onCheckedChange={(v) => onChange({ ...value, [key]: v === true })}
                                aria-describedby={`${id}-hint`}
                            />
                            <span>
                                <span className="block font-medium">{t(`option.${key}`)}</span>
                                <span className="block text-content-muted" id={`${id}-hint`}>
                                    {t(`hint.${key}`)}
                                </span>
                            </span>
                        </label>
                    </li>
                );
            })}
        </ul>
    );
}

/** The switches that are on, in the fixed order. */
export function restrictionsInForce(r: RequestRestrictions): RequestRestriction[] {
    return REQUEST_RESTRICTIONS.filter((k) => r[k]);
}

export function RequestRestrictionsField({
    request,
    onChanged,
}: {
    request: EvidenceRequestRow;
    onChanged: (row: EvidenceRequestRow) => void;
}) {
    const t = useTranslations('audits.evidenceRequests.restrictions');
    const apiUrl = useTenantApiUrl();
    const toast = useToast();
    const [open, setOpen] = useState(false);
    const [draft, setDraft] = useState<RequestRestrictions>(NO_RESTRICTIONS);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const current = request.clientRestrictions;
    if (!current) return null;
    const inForce = restrictionsInForce(current.set);

    async function save() {
        setSaving(true);
        setError(null);
        try {
            const res = await fetch(
                apiUrl(`${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(request.id)}/restrictions`),
                {
                    method: 'PUT',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(draft),
                },
            );
            if (!res.ok) {
                setError(await refusalMessage(res, t('failed')));
                return;
            }
            onChanged((await res.json()) as EvidenceRequestRow);
            setOpen(false);
            toast.success(t('saved'));
        } catch {
            setError(t('failed'));
        } finally {
            setSaving(false);
        }
    }

    return (
        <div className="space-y-tight" id="evidence-request-restrictions">
            {inForce.length === 0 ? (
                <p className="text-sm text-content-muted" id="evidence-request-restrictions-none">
                    {t('none')}
                </p>
            ) : (
                <ul className="space-y-tight text-sm text-content-default" id="evidence-request-restrictions-list">
                    {inForce.map((k) => (
                        <li key={k} id={`evidence-request-restriction-${k}`}>
                            {t(`option.${k}`)}
                        </li>
                    ))}
                </ul>
            )}
            {current.editable && (
                <Button
                    variant="ghost"
                    size="sm"
                    id="evidence-request-restrictions-change"
                    onClick={() => {
                        setDraft(current.set);
                        setError(null);
                        setOpen(true);
                    }}
                >
                    {t('change')}
                </Button>
            )}
            <Modal
                showModal={open}
                setShowModal={(next) => {
                    if (!next && !saving) setOpen(false);
                }}
                title={t('dialogTitle')}
                description={t('dialogDescription')}
            >
                <Modal.Header title={t('dialogTitle')} description={t('dialogDescription')} />
                <Modal.Body>
                    <div className="space-y-default">
                        <RestrictionChoices
                            idPrefix="evidence-request-restrictions-dialog"
                            value={draft}
                            onChange={setDraft}
                            disabled={saving}
                        />
                        {error && (
                            <p className="text-sm text-content-error" role="alert" id="evidence-request-restrictions-error">
                                {error}
                            </p>
                        )}
                    </div>
                </Modal.Body>
                <Modal.Footer>
                    <Modal.Actions>
                        <Button variant="ghost" onClick={() => setOpen(false)} disabled={saving}>
                            {t('cancel')}
                        </Button>
                        <Button
                            variant="primary"
                            onClick={() => void save()}
                            disabled={saving}
                            loading={saving}
                            id="evidence-request-restrictions-save"
                        >
                            {t('save')}
                        </Button>
                    </Modal.Actions>
                </Modal.Footer>
            </Modal>
        </div>
    );
}
