'use client';

/** Keep the paper the agency gave, as it is, beside the filing it is about (Inflect Business P24). */
import { useState } from 'react';
import { FilePicker } from '@/components/ui/file-picker';
import { InlineNotice } from '@/components/ui/inline-notice';
import { attemptProtocolsPath, PROTOCOL_MAX_BYTES, protocolTypeOf, type ProtocolType } from '@/lib/erp/declarations/declarations-ui';
import { HrDialog } from '../../HrDialog';
import { useDeclarationSend, useDeclarationWords } from '../use-declarations';
import type { AttemptDialogProps } from './AttemptCard';

async function base64Of(file: File): Promise<string> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text = '';
    // In parts: one call with two million arguments is refused by the browser.
    for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
    return btoa(text);
}

export function ProtocolModal({ attempt, ...dialog }: AttemptDialogProps) {
    const { t } = useDeclarationWords();
    const send = useDeclarationSend();
    const [file, setFile] = useState<{ mediaType: ProtocolType; contentBase64: string } | null>(null);
    const [problem, setProblem] = useState<'type' | 'size' | 'empty' | 'unread' | null>(null);

    const choose = (chosen: File | null) => {
        setFile(null);
        setProblem(null);
        if (!chosen) return;
        const mediaType = protocolTypeOf(chosen.name);
        if (!mediaType) return setProblem('type');
        if (chosen.size > PROTOCOL_MAX_BYTES) return setProblem('size');
        if (chosen.size === 0) return setProblem('empty');
        base64Of(chosen).then((contentBase64) => setFile({ mediaType, contentBase64 }), () => setProblem('unread'));
    };

    return (
        <HrDialog
            {...dialog}
            id="erp-filing-protocol"
            title={t('erp.declarations.filing.protocol.title')}
            description={t('erp.declarations.filing.protocol.desc')}
            submitLabel={t('erp.declarations.filing.protocol.submit')}
            version={null}
            send={() => (file ? send(attemptProtocolsPath(attempt.id), file) : t(problem ? `erp.declarations.filing.protocol.wrong.${problem}` : 'erp.declarations.filing.protocol.missing'))}
        >
            <FilePicker inputId="erp-filing-protocol-file" accept=".pdf,.xml,.txt,.html,.htm" chooseLabel={t('erp.declarations.filing.protocol.choose')} onFileChange={choose} />
            {problem && (
                <InlineNotice variant="error" id="erp-filing-protocol-problem">
                    {t(`erp.declarations.filing.protocol.wrong.${problem}`)}
                </InlineNotice>
            )}
        </HrDialog>
    );
}
