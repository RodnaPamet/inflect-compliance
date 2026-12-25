'use client';

/**
 * A file's preview (Islestone module A31c; Islestone's `AttachmentPreview.tsx`,
 * sub-phase 4.4b, same licensor; its owner decisions 459 and 461), loaded when
 * a person opens one. An image is the stripped copy the thumbnail job made,
 * never the original; a PDF is drawn by pdf.js (`PdfPages`, its own chunk),
 * never in a frame. Whatever fails, the library, the copy or the file, the
 * preview says so and offers the download.
 */
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { Component, useState, type ReactNode } from 'react';

import { Modal } from '@/components/ui/modal';
import { TextLink } from '@/components/ui/text-link';
import type { AttachmentData } from '@/lib/pm/files/attachments';

import { useFileUrls } from '../data/file-paths';

const PdfPages = dynamic(() => import('./PdfPages').then((m) => m.PdfPages), { ssr: false });

/** A chunk that does not load is a preview that failed, not a broken page. */
class PreviewBoundary extends Component<{ onFail: () => void; children: ReactNode }, { failed: boolean }> {
    override state = { failed: false };

    static getDerivedStateFromError() {
        return { failed: true };
    }

    override componentDidCatch() {
        this.props.onFail();
    }

    override render() {
        return this.state.failed ? null : this.props.children;
    }
}

export function AttachmentPreview({ attachment, onClose }: { attachment: AttachmentData; onClose: () => void }) {
    const tPreview = useTranslations('modules.pm.workItems.attachments');
    const urls = useFileUrls();
    const [failed, setFailed] = useState(false);
    const fail = () => setFailed(true);
    const url = urls.read(attachment.id, 'preview');
    return (
        <Modal showModal setShowModal={(v) => !(typeof v === 'function' ? v(true) : v) && onClose()} title={attachment.fileName} size="xl">
            <Modal.Header title={attachment.fileName} />
            <Modal.Body>
                {failed ? (
                    <p role="alert" className="text-sm text-content-muted">
                        {tPreview('previewFailed')}
                    </p>
                ) : (
                    <PreviewBoundary onFail={fail}>
                        {attachment.preview === 'pdf' ? (
                            <PdfPages url={url} name={attachment.fileName} onFail={fail} />
                        ) : (
                            // eslint-disable-next-line @next/next/no-img-element -- a same-origin stream behind the session: next/image's optimiser would fetch it without one
                            <img src={url} alt={attachment.fileName} className="mx-auto max-h-[70vh] max-w-full object-contain" onError={fail} />
                        )}
                    </PreviewBoundary>
                )}
                <p className="mt-2 text-right">
                    <TextLink external href={urls.read(attachment.id, 'download')} tone="underline" className="text-sm text-content-emphasis">
                        {tPreview('download')}
                    </TextLink>
                </p>
            </Modal.Body>
        </Modal>
    );
}
