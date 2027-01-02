'use client';

/**
 * Setting up the company papers, or opening those that have no task: one act,
 * with who looks after them and how many people work in the company. The number
 * is asked and never guessed, because it decides which papers are marked as not
 * applying.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { UserCombobox } from '@/components/ui/user-combobox';
import type { CompanyPaperKey } from '@/lib/company-papers/catalogue';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';
import { sendPapers } from './company-papers-ui';

export function StartPapersModal({
    papers,
    count,
    currentUserId,
    onClose,
    onStarted,
}: {
    /** Only these; absent, the whole list. */
    papers?: CompanyPaperKey[];
    count: number;
    currentUserId: string;
    onClose: () => void;
    onStarted: (opened: number) => void | Promise<void>;
}) {
    const t = useTranslations('companyPapers');
    const apiUrl = useTenantApiUrl();
    const { tenantSlug } = useTenantContext();
    const [ownerUserId, setOwnerUserId] = useState<string | null>(currentUserId);
    const [people, setPeople] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const title = papers ? t('start.missingTitle') : t('start.title');
    const description = t('start.description', { count });

    async function start() {
        const number = Number(people.trim());
        if (!ownerUserId) return setError(t('start.ownerRequired'));
        if (!/^\d{1,6}$/.test(people.trim()) || number < 1 || number > 100_000) return setError(t('start.peopleInvalid'));
        setSaving(true);
        setError(null);
        const result = await sendPapers<{ opened: string[] }>(apiUrl('/company-papers'), 'POST', { ownerUserId, people: number, ...(papers ? { papers } : {}) }, t('saveFailed'));
        setSaving(false);
        if (result.ok) await onStarted(result.body.opened.length);
        else setError(result.message);
    }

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
                        void start();
                    }}
                >
                    <FormField label={t('start.owner')} description={t('start.ownerHint')} required>
                        <UserCombobox
                            id="company-papers-owner"
                            tenantSlug={tenantSlug}
                            audience="task-reviewer"
                            selectedId={ownerUserId}
                            onChange={(userId) => setOwnerUserId(userId)}
                            placeholder={t('start.ownerPlaceholder')}
                            forceDropdown={false}
                        />
                    </FormField>
                    <FormField label={t('start.people')} description={t('start.peopleHint')} required>
                        <Input
                            id="company-papers-people"
                            value={people}
                            inputMode="numeric"
                            maxLength={6}
                            autoComplete="off"
                            onChange={(e) => setPeople(e.target.value)}
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="company-papers-start-error">
                            {error}
                        </p>
                    )}
                </form>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('start.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void start()} disabled={saving} loading={saving} id="company-papers-start-confirm">
                        {papers ? t('openMissing') : t('start.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
