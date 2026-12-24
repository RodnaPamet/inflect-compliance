'use client';

/**
 * AN AUDIT FIRM'S REQUEST FIELDS (Infleqt Audit 4Ug, #6450; owner decisions
 * 124-127): three fields the firm names once, such as "Area" or "Financial
 * statement line", each filled on a request from its own list, in every client
 * workspace.
 *
 * The firm's owners and admins name a field, add values, rename them, and
 * retire or restore them; everybody else reads. A value is never deleted: a
 * retired one stays on the requests that have it and is no longer offered. A
 * field with no name is not in use and is shown nowhere. Each change sends
 * one request and the card shows the server's answer.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { useToast } from '@/components/ui/hooks';
import { apiErrorMessage } from '@/lib/api-error';
import { useOrgApiUrl } from '@/lib/org-context-provider';
import {
    FIRM_FIELD_NAME_MAX,
    FIRM_FIELD_VALUE_MAX,
    type FirmFieldDefinition,
    type FirmFieldValueDef,
} from '@/lib/audit-evidence-requests/firm-fields-shape';

export interface FirmRequestFieldsPayload {
    fields: FirmFieldDefinition[];
    canManage: boolean;
}

export function FirmRequestFieldsCard({ initial }: { initial: FirmRequestFieldsPayload }) {
    const t = useTranslations('org.settings.requestFields');
    const toast = useToast();
    const apiUrl = useOrgApiUrl();
    const [state, setState] = useState(initial);
    const [busy, setBusy] = useState(false);

    /** One change; the card takes the server's answer, or says why it was refused. */
    const send = async (path: string, init: RequestInit): Promise<boolean> => {
        setBusy(true);
        try {
            const res = await fetch(apiUrl(path), {
                ...init,
                headers: { 'Content-Type': 'application/json' },
            });
            const body: unknown = await res.json().catch(() => null);
            if (!res.ok) {
                toast.error(apiErrorMessage(body, t('failed')));
                return false;
            }
            setState(body as FirmRequestFieldsPayload);
            return true;
        } catch {
            toast.error(t('failed'));
            return false;
        } finally {
            setBusy(false);
        }
    };

    return (
        <Card data-testid="org-request-fields">
            <div className="space-y-default">
                <div className="space-y-tight">
                    <Heading level={2}>{t('heading')}</Heading>
                    <p className="text-sm text-content-muted">{t('intro')}</p>
                    {!state.canManage && <p className="text-sm text-content-muted">{t('readOnly')}</p>}
                </div>
                {state.fields.map((field) => (
                    <FieldEditor
                        key={field.slot}
                        field={field}
                        canManage={state.canManage}
                        busy={busy}
                        send={send}
                    />
                ))}
            </div>
        </Card>
    );
}

function FieldEditor({
    field,
    canManage,
    busy,
    send,
}: {
    field: FirmFieldDefinition;
    canManage: boolean;
    busy: boolean;
    send: (path: string, init: RequestInit) => Promise<boolean>;
}) {
    const t = useTranslations('org.settings.requestFields');
    const [name, setName] = useState(field.name ?? '');
    const [newValue, setNewValue] = useState('');
    const id = `org-request-field-${field.slot}`;
    const live = field.values.filter((v) => !v.retired);
    const retired = field.values.filter((v) => v.retired);
    const nameChanged = (name.trim() || null) !== (field.name ?? null);

    return (
        <section className="space-y-default border-t border-border-subtle pt-default" aria-labelledby={`${id}-heading`} id={id}>
            <Heading level={3} as="h3" id={`${id}-heading`} className="wrap-anywhere">
                {field.name ?? t('unnamed', { slot: field.slot })}
            </Heading>
            {canManage ? (
                <form
                    className="flex flex-wrap items-end gap-tight"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void send(`/request-fields/${field.slot}`, {
                            method: 'PUT',
                            body: JSON.stringify({ name: name.trim() || null }),
                        });
                    }}
                >
                    <div className="min-w-0 flex-1 basis-48">
                        <FormField label={t('nameLabel')} hint={t('nameHint')}>
                            <Input
                                id={`${id}-name`}
                                value={name}
                                maxLength={FIRM_FIELD_NAME_MAX}
                                onChange={(e) => setName(e.target.value)}
                            />
                        </FormField>
                    </div>
                    <Button type="submit" variant="secondary" disabled={busy || !nameChanged} id={`${id}-save-name`}>
                        {t('saveName')}
                    </Button>
                </form>
            ) : (
                !field.name && <p className="text-sm text-content-muted">{t('notInUse')}</p>
            )}

            {(field.name || canManage) && (
                <div className="space-y-tight">
                    <p className="text-sm font-medium text-content-default">{t('valuesHeading')}</p>
                    {live.length === 0 && (
                        <p className="text-sm text-content-muted" id={`${id}-empty`}>
                            {t('noValues')}
                        </p>
                    )}
                    {(live.length > 0 || retired.length > 0) && (
                        <ul className="space-y-tight" id={`${id}-values`}>
                            {[...live, ...retired].map((v) => (
                                <ValueRow key={v.id} value={v} canManage={canManage} busy={busy} send={send} fieldId={id} />
                            ))}
                        </ul>
                    )}
                    {canManage && (
                        <form
                            className="flex flex-wrap items-end gap-tight"
                            onSubmit={async (e) => {
                                e.preventDefault();
                                const ok = await send(`/request-fields/${field.slot}`, {
                                    method: 'POST',
                                    body: JSON.stringify({ label: newValue.trim() }),
                                });
                                if (ok) setNewValue('');
                            }}
                        >
                            <div className="min-w-0 flex-1 basis-48">
                                <FormField label={t('newValueLabel')}>
                                    <Input
                                        id={`${id}-new-value`}
                                        value={newValue}
                                        maxLength={FIRM_FIELD_VALUE_MAX}
                                        onChange={(e) => setNewValue(e.target.value)}
                                    />
                                </FormField>
                            </div>
                            <Button
                                type="submit"
                                variant="secondary"
                                icon={<Plus />}
                                disabled={busy || !newValue.trim()}
                                id={`${id}-add-value`}
                            >
                                {t('addValue')}
                            </Button>
                        </form>
                    )}
                </div>
            )}
        </section>
    );
}

function ValueRow({
    value,
    canManage,
    busy,
    send,
    fieldId,
}: {
    value: FirmFieldValueDef;
    canManage: boolean;
    busy: boolean;
    send: (path: string, init: RequestInit) => Promise<boolean>;
    fieldId: string;
}) {
    const t = useTranslations('org.settings.requestFields');
    const [editing, setEditing] = useState(false);
    const [label, setLabel] = useState(value.label);
    const path = `/request-fields/values/${encodeURIComponent(value.id)}`;
    const id = `${fieldId}-value-${value.id}`;

    return (
        <ShadedRow as="li" className="flex flex-wrap items-center justify-between gap-tight px-3 py-2" id={id}>
            {editing ? (
                <form
                    className="flex min-w-0 flex-1 flex-wrap items-center gap-tight"
                    onSubmit={async (e) => {
                        e.preventDefault();
                        const ok = await send(path, { method: 'PATCH', body: JSON.stringify({ label: label.trim() }) });
                        if (ok) setEditing(false);
                    }}
                >
                    <Input
                        id={`${id}-label`}
                        aria-label={t('renameLabel', { name: value.label })}
                        value={label}
                        maxLength={FIRM_FIELD_VALUE_MAX}
                        onChange={(e) => setLabel(e.target.value)}
                        // A phone gives the value the whole line, its buttons under it.
                        className="min-w-0 flex-1 max-md:basis-full"
                    />
                    <Button type="submit" size="sm" variant="secondary" disabled={busy || !label.trim()} id={`${id}-save`}>
                        {t('save')}
                    </Button>
                    <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                            setLabel(value.label);
                            setEditing(false);
                        }}
                    >
                        {t('cancel')}
                    </Button>
                </form>
            ) : (
                <span className="flex min-w-0 flex-wrap items-center gap-tight text-sm">
                    <span className={value.retired ? 'text-content-subtle wrap-anywhere' : 'text-content-default wrap-anywhere'}>
                        {value.label}
                    </span>
                    {value.retired && (
                        <StatusBadge variant="neutral" size="sm">
                            {t('retired')}
                        </StatusBadge>
                    )}
                </span>
            )}
            {canManage && !editing && (
                <span className="flex flex-wrap gap-tight">
                    {!value.retired && (
                        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(true)} id={`${id}-rename`}>
                            {t('rename')}
                        </Button>
                    )}
                    <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        id={`${id}-${value.retired ? 'restore' : 'retire'}`}
                        onClick={() => void send(path, { method: 'PATCH', body: JSON.stringify({ retired: !value.retired }) })}
                    >
                        {value.retired ? t('restore') : t('retire')}
                    </Button>
                </span>
            )}
        </ShadedRow>
    );
}
