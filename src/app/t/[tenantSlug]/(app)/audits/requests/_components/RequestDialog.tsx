'use client';

/**
 * The one dialog behind every short question on an evidence request (#6039):
 * "Email the people asked?" and the reason or note a step takes.
 *
 * Its last action is the primary one (`modal-action-order`); the others are
 * secondary or ghost, before it. Sharing one dialog keeps every such question
 * on one primary button (`primary-secondary-ratio`).
 */
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';

export interface DialogText {
    label: string;
    hint?: string;
    required?: boolean;
    value: string;
    onChange: (value: string) => void;
}

export function RequestDialog({
    open,
    title,
    body,
    error,
    text,
    fields,
    secondary,
    primary,
    busy,
    onClose,
    idPrefix,
}: {
    open: boolean;
    title: string;
    body?: string;
    error?: string;
    /** A reason or note to write before the primary action. */
    text?: DialogText;
    /** Other fields the question asks (a release date, 4Uj). */
    fields?: ReactNode;
    /** Shown before the primary action, after Back. */
    secondary?: { label: string; onClick: () => void; id: string };
    primary: { label: string; onClick: () => void; disabled?: boolean; id: string };
    busy?: boolean;
    /** Back, Escape or the backdrop: nothing happens. */
    onClose: () => void;
    idPrefix: string;
}) {
    const t = useTranslations('audits');
    return (
        <Modal
            showModal={open}
            setShowModal={(v) => {
                if (!v && !busy) onClose();
            }}
            size="sm"
            title={title}
            preventDefaultClose={busy}
        >
            <Modal.Header title={title} />
            <Modal.Body>
                {error && (
                    <p className="mb-3 text-sm text-content-error" role="alert" id={`${idPrefix}-error`}>
                        {error}
                    </p>
                )}
                {body && (
                    <p className="text-sm text-content-muted" id={`${idPrefix}-body`}>
                        {body}
                    </p>
                )}
                {text && (
                    <FormField label={text.label} hint={text.hint} required={text.required}>
                        <Textarea
                            id={`${idPrefix}-text`}
                            rows={3}
                            maxLength={5000}
                            value={text.value}
                            onChange={(e) => text.onChange(e.target.value)}
                        />
                    </FormField>
                )}
                {fields && <div className={body ? 'mt-default' : undefined}>{fields}</div>}
            </Modal.Body>
            <Modal.Actions>
                <Button variant="ghost" size="sm" onClick={onClose} disabled={busy} id={`${idPrefix}-back`}>
                    {t('evidenceRequests.act.back')}
                </Button>
                {secondary && (
                    <Button variant="secondary" size="sm" onClick={secondary.onClick} disabled={busy} id={secondary.id}>
                        {secondary.label}
                    </Button>
                )}
                <Button
                    variant="primary"
                    size="sm"
                    onClick={primary.onClick}
                    disabled={busy || primary.disabled}
                    id={primary.id}
                >
                    {primary.label}
                </Button>
            </Modal.Actions>
        </Modal>
    );
}
