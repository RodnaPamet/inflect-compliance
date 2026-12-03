'use client';

/**
 * Invite an External auditor (#6044, auditor step 15b).
 *
 * The invitation and its grant are written together by the server; the form
 * starts from the tenant's default. When it is sent, the modal shows the
 * acceptance link and whether it was emailed, so an administrator can pass it
 * on themselves when it was not.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { CopyText } from '@/components/ui/copy-text';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';

import { GrantFields, type LiveCycle } from './GrantFields';
import { formFromTemplate, grantBody, grantFormProblem, type ScopeMode } from './grant-form';
import { refusalOf } from './refusal';
import type { GrantTemplateArea } from '@/lib/external-audit/grant-template';

export interface InviteSent {
    url: string;
    emailSent: boolean;
}

export function InviteModal({
    tenantSlug,
    template,
    cycles,
    now,
    onClose,
    onInvited,
}: {
    tenantSlug: string;
    template: { scopeMode: ScopeMode; expiryDays: number; areas: GrantTemplateArea[] };
    cycles: LiveCycle[];
    /** The client's clock, read after hydration (`useHydratedNow`). */
    now: Date;
    onClose: () => void;
    /** The grant was written; the list should be read again. */
    onInvited: () => void;
}) {
    const t = useTranslations('admin');
    const [email, setEmail] = useState('');
    const [grant, setGrant] = useState(() => formFromTemplate(template, now));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [sent, setSent] = useState<InviteSent | null>(null);

    const problem = grantFormProblem(grant, now);
    const canSend = email.trim().length > 0 && problem === null;

    async function submit() {
        if (!canSend) return;
        setSaving(true);
        setError(null);
        try {
            const res = await fetch(`/api/t/${tenantSlug}/admin/external-auditors`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: email.trim(), grant: grantBody(grant) }),
            });
            if (!res.ok) {
                setError(await refusalOf(res, t('externalAuditors.invite.failed')));
                return;
            }
            const body = (await res.json()) as { url: string; emailSent: boolean };
            setSent({ url: body.url, emailSent: body.emailSent });
            onInvited();
        } catch {
            setError(t('externalAuditors.invite.failed'));
        } finally {
            setSaving(false);
        }
    }

    const absoluteUrl = sent ? new URL(sent.url, window.location.origin).toString() : '';

    return (
        <Modal showModal setShowModal={(v) => { if (!v && !saving) onClose(); }} size="md" preventDefaultClose={saving}>
            <Modal.Header title={t('externalAuditors.invite.title')} description={t('externalAuditors.invite.description')} />
            <Modal.Body>
                {sent ? (
                    <div className="space-y-default" data-testid="external-auditor-invite-sent">
                        <InlineNotice variant={sent.emailSent ? 'success' : 'warning'}>
                            {sent.emailSent ? t('externalAuditors.invite.emailed') : t('externalAuditors.invite.notEmailed')}
                        </InlineNotice>
                        <FormField label={t('externalAuditors.invite.link')} description={t('externalAuditors.invite.linkHint')}>
                            <CopyText value={absoluteUrl} truncate label={t('externalAuditors.invite.copyLink')}>
                                <span id="external-auditor-invite-link">{absoluteUrl}</span>
                            </CopyText>
                        </FormField>
                    </div>
                ) : (
                    <div className="space-y-default">
                        {error && (
                            <InlineNotice variant="error" icon={null}>
                                <span data-testid="external-auditor-invite-error">{error}</span>
                            </InlineNotice>
                        )}
                        <FormField label={t('externalAuditors.invite.email')} required>
                            <Input
                                id="external-auditor-invite-email"
                                type="email"
                                autoComplete="off"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                className="w-full"
                            />
                        </FormField>
                        <GrantFields idPrefix="external-auditor-invite" value={grant} onChange={setGrant} cycles={cycles} now={now} />
                        {problem && problem !== 'NO_EXPIRY' && (
                            <p className="text-sm text-content-muted" data-testid="external-auditor-invite-problem">
                                {t(`externalAuditors.problem.${problem}`)}
                            </p>
                        )}
                    </div>
                )}
            </Modal.Body>
            <Modal.Footer>
                {sent ? (
                    <Button type="button" variant="secondary" onClick={onClose} id="external-auditor-invite-done">
                        {t('externalAuditors.invite.done')}
                    </Button>
                ) : (
                    <>
                        <Button type="button" variant="secondary" onClick={onClose} disabled={saving}>
                            {t('externalAuditors.cancel')}
                        </Button>
                        <Button
                            type="button"
                            variant="primary"
                            onClick={() => void submit()}
                            disabled={saving || !canSend}
                            loading={saving}
                            id="external-auditor-invite-submit"
                        >
                            {t('externalAuditors.invite.submit')}
                        </Button>
                    </>
                )}
            </Modal.Footer>
        </Modal>
    );
}
