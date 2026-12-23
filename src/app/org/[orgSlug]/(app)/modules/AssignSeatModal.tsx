'use client';

/**
 * Give one person a seat of one module (Inflect Business P12.3a2, over the
 * P12.1c route).
 *
 * The people offered are the server's own list
 * (`GET /module-seats/candidates`): each active member of a workspace of the
 * organization, in a role that reaches modules, without a seat of the module
 * yet, which is exactly whom `POST /module-seats` accepts. Assigning is
 * idempotent on the server (a person already seated keeps the seat), so a
 * retry needs no command id. A refusal, every seat taken included, is the
 * server's sentence.
 */
import { useEffect, useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { apiErrorMessage } from '@/lib/api-error';
import { useOrgApiUrl } from '@/lib/org-context-provider';
import type { ModuleSeatCandidates } from '@/app-layer/usecases/module-seats';
import type { GrantedModuleId } from '@/lib/modules/gate';

/** What the candidates read answered for one module. */
type Loaded =
    | { url: string; ok: true; data: ModuleSeatCandidates }
    | { url: string; ok: false; body: unknown };

export function AssignSeatModal({
    seatModule,
    moduleName,
    onClose,
    onAssigned,
}: {
    seatModule: GrantedModuleId;
    moduleName: string;
    onClose: () => void;
    onAssigned: () => void;
}) {
    const t = useTranslations('org.modules.seats');
    const apiUrl = useOrgApiUrl();
    const [loaded, setLoaded] = useState<Loaded | null>(null);
    const [userId, setUserId] = useState<string | null>(null);
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const candidatesUrl = apiUrl(`/module-seats/candidates?module=${seatModule}`);
    useEffect(() => {
        let live = true;
        fetch(candidatesUrl)
            .then(async (res) => {
                const body: unknown = await res.json().catch(() => ({}));
                if (!live) return;
                setLoaded(
                    res.ok
                        ? { url: candidatesUrl, ok: true, data: body as ModuleSeatCandidates }
                        : { url: candidatesUrl, ok: false, body },
                );
            })
            .catch(() => {
                if (live) setLoaded({ url: candidatesUrl, ok: false, body: {} });
            });
        return () => {
            live = false;
        };
    }, [candidatesUrl]);

    // Keyed by the URL the answer is for, so a stale answer never shows.
    const answer = loaded?.url === candidatesUrl ? loaded : null;
    const options: ComboboxOption[] | undefined =
        answer?.ok === true
            ? answer.data.candidates.map((c) => ({
                  value: c.userId,
                  label: c.name ?? c.email ?? c.userId,
                  keywords: c.email ? [c.email] : undefined,
              }))
            : undefined;

    async function assign() {
        if (!userId) return;
        setSending(true);
        setError(null);
        try {
            const res = await fetch(apiUrl('/module-seats'), {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ module: seatModule, userId }),
            });
            const body = await res.json().catch(() => ({}));
            if (!res.ok) {
                setError(apiErrorMessage(body, t('assignFailed')));
                return;
            }
            onAssigned();
        } catch {
            setError(t('assignFailed'));
        } finally {
            setSending(false);
        }
    }

    return (
        <Modal showModal setShowModal={(open) => (open ? null : onClose())}>
            <Modal.Header title={t('assignTitle', { module: moduleName })} />
            <Modal.Body>
                <div className="space-y-default" data-testid="org-module-seat-dialog" data-module={seatModule}>
                    <p className="text-sm text-content-muted">{t('assignBody', { module: moduleName })}</p>
                    {answer?.ok === false ? (
                        <p className="text-sm text-content-error" role="alert" data-testid="org-module-seat-candidates-error">
                            {apiErrorMessage(answer.body, t('candidatesFailed'))}
                        </p>
                    ) : answer?.ok === true && answer.data.candidates.length === 0 ? (
                        <p className="text-sm text-content-muted" data-testid="org-module-seat-no-candidates">
                            {t('candidatesEmpty')}
                        </p>
                    ) : (
                        <FormField label={t('person')} required>
                            <Combobox
                                id="org-module-seat-person"
                                options={options}
                                selected={options?.find((o) => o.value === userId) ?? null}
                                setSelected={(o) => setUserId(o?.value ?? null)}
                                placeholder={t('personPlaceholder')}
                                searchPlaceholder={t('personSearch')}
                                matchTriggerWidth
                                forceDropdown
                                buttonProps={{ className: 'w-full' }}
                                caret
                            />
                        </FormField>
                    )}
                    {answer?.ok === true && answer.data.truncated && (
                        <p className="text-sm text-content-muted" data-testid="org-module-seat-candidates-truncated">
                            {t('candidatesTruncated')}
                        </p>
                    )}
                    {error && (
                        <p className="text-sm text-content-error" role="alert" data-testid="org-module-seat-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={sending}>
                        {t('cancel')}
                    </Button>
                    <Button
                        variant="primary"
                        onClick={assign}
                        disabled={sending || !userId}
                        loading={sending}
                        id="org-module-seat-submit"
                    >
                        {t('assignConfirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
