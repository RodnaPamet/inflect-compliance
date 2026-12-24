'use client';

/**
 * A public intake form's page body (Islestone module A9b2; Islestone's
 * `PublicIntakeForm.tsx`, sub-phase 2.6b, same licensor; its owner decisions
 * 88 and 89): the form's own published text and fields, rendered by the same
 * component as the members' form and the builder's preview, then the success
 * screen with the short reference and the form's confirmation text.
 *
 * While the person types, the page solves the proof-of-work bound to its
 * signed form token (`solveProofOfWork`, WebCrypto's SHA-256, in batches that
 * yield to the page; no script from another host, so the Content-Security-
 * Policy is unchanged). Sending waits for it if it is not done yet. Nothing
 * here reads a session or names the workspace.
 *
 * The server's sentences are not shown: the request carries no cookie, so
 * they come in English, and this page is read in its workspace's language.
 * Each kind of refusal has the page's own sentence instead.
 */
import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';

import { Heading } from '@/components/ui/typography';
import { IntakeFormRenderer } from '@/components/pm/intake/IntakeFormRenderer';
import type { IntakeFormDefinition, PublicIntakeRequestInput } from '@/lib/pm/intake/form-definition';
import { solveProofOfWork } from '@/lib/pm/intake/pow';

type Updates = 'NONE' | 'CONFIRM_PENDING' | 'CONFIRMED';

interface Receipt {
    reference: string;
    confirmation: string;
    updates: Updates;
}

async function sha256(input: string): Promise<Uint8Array> {
    return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input)));
}

/** Which of the page's sentences a refused send reads as. */
function refusalKeyOf(status: number, code: string | undefined): 'resting' | 'reload' | 'refused' | 'failed' {
    if (status === 429) return 'resting';
    // The form changed, was already sent from this page, or its token lapsed: a fresh page answers all three.
    if (status === 409 || code === 'FORM_TOKEN_REFUSED') return 'reload';
    if (status === 400) return 'refused';
    return 'failed';
}

export function PublicIntakeForm({ publicId, name, definition, token }: { publicId: string; name: string; definition: IntakeFormDefinition; token: string }) {
    const t = useTranslations('modules.pm.intake.publicForm');
    const [receipt, setReceipt] = useState<Receipt | null>(null);
    const proof = useRef<Promise<number | null> | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        proof.current = solveProofOfWork(token, sha256, { signal: controller.signal });
        return () => controller.abort();
    }, [token]);

    const send = async (input: PublicIntakeRequestInput, extra: { website: string }): Promise<string | null> => {
        const solved = await (proof.current ?? solveProofOfWork(token, sha256));
        if (solved === null) return t('failed');
        let res: Response;
        try {
            res = await fetch(`/api/pm-intake/forms/${encodeURIComponent(publicId)}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: 'omit',
                body: JSON.stringify({ token, proof: solved, website: extra.website, request: input }),
            });
        } catch {
            return t('failed');
        }
        if (res.ok) {
            setReceipt((await res.json()) as Receipt);
            return null;
        }
        const body = (await res.json().catch(() => null)) as { error?: { code?: string } } | null;
        return t(refusalKeyOf(res.status, body?.error?.code));
    };

    return (
        <section aria-labelledby="pm-public-intake-name" className="space-y-default">
            <Heading level={1} id="pm-public-intake-name">
                {name}
            </Heading>
            {receipt ? (
                <div role="status" className="space-y-default" data-testid="pm-public-intake-sent">
                    <Heading level={2}>{t('sent')}</Heading>
                    {receipt.confirmation && <p className="whitespace-pre-wrap text-sm text-content-default">{receipt.confirmation}</p>}
                    <p className="text-sm text-content-muted">{t('reference', { reference: receipt.reference })}</p>
                    {receipt.updates === 'CONFIRM_PENDING' && <p className="text-sm text-content-default">{t('confirmPending')}</p>}
                    {receipt.updates === 'CONFIRMED' && <p className="text-sm text-content-default">{t('confirmed')}</p>}
                </div>
            ) : (
                <IntakeFormRenderer definition={definition} formKey={publicId} requester={definition.requester} onSubmit={send} />
            )}
        </section>
    );
}
