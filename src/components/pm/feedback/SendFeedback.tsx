'use client';

/**
 * "Send feedback" (Islestone module 9.1): says what is sent, then opens the form the
 * deployment names (`PM_FEEDBACK_FORM_URL`) in a new tab.
 *
 * A link, never a request of the app's own. A public form of the module takes a post only
 * from its own page, after a few seconds and a small proof of work; and the person sees on
 * that page everything that goes out. `href` is used as the deployment wrote it: nothing of
 * the workspace, the person or this page is added, and the browser is told not to say which
 * page it came from. The server page passes no `href` to a deployment without one, and does
 * not draw this then.
 */
import { MessageSquare } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { Modal } from '@/components/ui/modal';

export function SendFeedback({ href }: { href: string }) {
    const t = useTranslations('modules.pm.feedback');
    const [open, setOpen] = useState(false);
    const close = () => setOpen(false);
    return (
        <>
            <Button id="pm-send-feedback-btn" variant="secondary" icon={<MessageSquare className="size-4" aria-hidden />} text={t('open')} onClick={() => setOpen(true)} />
            <Modal showModal={open} setShowModal={setOpen} title={t('title')} onClose={close}>
                <Modal.Header title={t('title')} description={t('description')} />
                <Modal.Body>
                    <ul className="list-disc space-y-tight ps-5 text-sm text-content-default" id="pm-send-feedback-rules">
                        <li>{t('onlyYourWords')}</li>
                        <li>{t('answer')}</li>
                        <li>{t('confidential')}</li>
                    </ul>
                </Modal.Body>
                <Modal.Footer>
                    <Modal.Actions>
                        <Button type="button" variant="secondary" text={t('cancel')} onClick={close} />
                        <a id="pm-send-feedback-link" href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" onClick={close} className={buttonVariants({ variant: 'primary' })}>
                            {t('openForm')}
                            <span className="sr-only"> {t('opensInNewTab')}</span>
                        </a>
                    </Modal.Actions>
                </Modal.Footer>
            </Modal>
        </>
    );
}
