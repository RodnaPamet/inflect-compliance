'use client';

/**
 * The ML-DSA-65 half of a scanner or prober key (post-quantum step 4, #6089),
 * shared by both key cards.
 *
 *   - `SigningKeySuiteBadge` — which signatures the key verifies: Ed25519 alone,
 *     or both halves.
 *   - `AddMlDsaHalfModal` — `PATCH …/:keyId` `{ publicKeyMlDsa }`, once. The
 *     dialog says, before the click, that the key will then accept only
 *     reports signed with both halves and that the half cannot be taken back:
 *     the server refuses a second half or a removal, and a database trigger
 *     refuses them for every writer.
 *
 * The server parses the key (1,952 raw bytes as hex); every refusal is shown as
 * the server worded it, and the dialog stays open.
 */
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Modal } from '@/components/ui/modal';
import { StatusBadge } from '@/components/ui/status-badge';
import { Textarea } from '@/components/ui/textarea';
import { apiErrorMessage } from '@/lib/api-error';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

/** The registers' own bound (`ML_DSA_65_PUBLIC_KEY_INPUT_MAX_CHARS`): 3,904 hex characters, and room for line breaks. */
export const ML_DSA_PUBLIC_KEY_INPUT_MAX_CHARS = 4200;

export function SigningKeySuiteBadge({ mlDsa, testId }: { mlDsa: boolean; testId?: string }) {
    const tSuite = useTranslations('agents.signingKeys');
    return (
        <StatusBadge variant={mlDsa ? 'info' : 'neutral'} size="sm" data-testid={testId}>
            {mlDsa ? tSuite('suiteHybrid') : tSuite('suiteEd25519')}
        </StatusBadge>
    );
}

/** The optional field the register dialog adds for a scanner or prober key. */
export function MlDsaPublicKeyField({
    id,
    value,
    onChange,
    disabled,
}: {
    id: string;
    value: string;
    onChange: (v: string) => void;
    disabled: boolean;
}) {
    const tField = useTranslations('agents.signingKeys');
    return (
        <FormField label={tField('registerFieldLabel')} description={tField('registerFieldHint')}>
            <Textarea
                id={id}
                className="font-mono text-xs"
                autoComplete="off"
                spellCheck={false}
                rows={4}
                maxLength={ML_DSA_PUBLIC_KEY_INPUT_MAX_CHARS}
                value={value}
                onChange={(e) => onChange(e.target.value)}
                disabled={disabled}
            />
        </FormField>
    );
}

export function AddMlDsaHalfModal({
    endpoint,
    keyId,
    owner,
    prefix,
    onClose,
}: {
    /** The register's collection endpoint, e.g. `/admin/agents/prober-keys`. */
    endpoint: string;
    keyId: string;
    /** The agent the key belongs to, as the card names it. */
    owner: string;
    /** Prefix of every element id and test id, the card's own. */
    prefix: string;
    onClose: () => void;
}) {
    const t = useTranslations('agents.signingKeys');
    const tCommon = useTranslations('common');
    const apiUrl = useTenantApiUrl();
    const router = useRouter();
    const toast = useToast();

    const [value, setValue] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const trimmed = value.trim();
    const canSubmit = trimmed.length > 0 && trimmed.length <= ML_DSA_PUBLIC_KEY_INPUT_MAX_CHARS && !busy;

    const submit = async () => {
        if (!canSubmit) return;
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(apiUrl(`${endpoint}/${keyId}`), {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ publicKeyMlDsa: trimmed }),
            });
            if (!res.ok) {
                const body = await res.json().catch(() => null);
                const message = apiErrorMessage(body, t('addFailed'));
                setError(message);
                toast.error(message);
                return;
            }
            toast.success(t('added'));
            onClose();
            router.refresh();
        } catch {
            const message = t('addFailed');
            setError(message);
            toast.error(message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <Modal
            showModal
            setShowModal={(v) => {
                if (!v && !busy) onClose();
            }}
            size="md"
            title={t('addTitle')}
            preventDefaultClose={busy}
        >
            <Modal.Header title={t('addTitle')} description={t('addDescription', { owner })} />
            <Modal.Form
                onSubmit={(e) => {
                    e.preventDefault();
                    void submit();
                }}
            >
                <Modal.Body>
                    <div className="space-y-default" data-testid={`${prefix}-ml-dsa-modal`}>
                        {error && (
                            <InlineNotice variant="error" data-testid={`${prefix}-ml-dsa-error`}>
                                {error}
                            </InlineNotice>
                        )}
                        <InlineNotice variant="warning" title={t('addWarningTitle')}>
                            {t('addWarning')}
                        </InlineNotice>
                        <FormField label={t('addFieldLabel')} description={t('addFieldHint')} required>
                            <Textarea
                                id={`${prefix}-ml-dsa-public-key`}
                                className="font-mono text-xs"
                                autoComplete="off"
                                spellCheck={false}
                                rows={6}
                                maxLength={ML_DSA_PUBLIC_KEY_INPUT_MAX_CHARS}
                                value={value}
                                onChange={(e) => setValue(e.target.value)}
                                disabled={busy}
                            />
                        </FormField>
                    </div>
                </Modal.Body>
                <Modal.Footer>
                    <Button type="button" variant="secondary" onClick={onClose} disabled={busy}>
                        {tCommon('cancel')}
                    </Button>
                    <Button type="submit" variant="primary" disabled={!canSubmit} data-testid={`${prefix}-ml-dsa-submit`}>
                        {busy ? t('adding') : t('addSubmit')}
                    </Button>
                </Modal.Footer>
            </Modal.Form>
        </Modal>
    );
}
