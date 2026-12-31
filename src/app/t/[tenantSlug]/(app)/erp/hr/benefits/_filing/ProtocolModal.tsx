'use client';

/** Keeps the protocol or notice НОИ gave, with the filing it is about. */
import { useState } from 'react';
import type { AttemptView } from '@/app-layer/usecases/erp/hr/declarations/attempt-support';
import { FilePicker } from '@/components/ui/file-picker';
import { FormField } from '@/components/ui/form-field';
import { benefitPath, PROTOCOL_MAX_BYTES, protocolTypeOf } from '@/lib/erp/benefits/benefits-ui';
import { HrDialog } from '../../HrDialog';
import { useHrSend, useHrT } from '../../use-hr-ui';
import type { FilingDialogProps } from './AttemptOpenModals';

type Picked = { readonly mediaType: string; readonly contentBase64: string } | { readonly problem: 'protocolSize' | 'protocolType' | 'protocolUnreadable' } | null;

async function read(file: File): Promise<Picked> {
    if (file.size > PROTOCOL_MAX_BYTES || file.size === 0) return { problem: 'protocolSize' };
    const mediaType = protocolTypeOf(file);
    if (!mediaType) return { problem: 'protocolType' };
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let at = 0; at < bytes.length; at += 8192) binary += String.fromCharCode(...bytes.subarray(at, at + 8192));
    return { mediaType, contentBase64: btoa(binary) };
}

export function ProtocolModal({ attempt: a, ...dialog }: FilingDialogProps & { attempt: AttemptView }) {
    const t = useHrT();
    const send = useHrSend();
    const [picked, setPicked] = useState<Picked>(null);
    return (
        <HrDialog
            {...dialog}
            id="benefit-filing-keep"
            title={t('erp.benefits.filing.protocol.title')}
            description={t('erp.benefits.filing.protocol.description')}
            submitLabel={t('erp.benefits.filing.protocol.submit')}
            version={a.version}
            send={() => {
                if (!picked) return t('erp.benefits.need.protocol');
                if ('problem' in picked) return t(`erp.benefits.need.${picked.problem}`);
                return send(benefitPath.protocols(a.id), picked);
            }}
        >
            <FormField label={t('erp.benefits.filing.protocol.file')} description={t('erp.benefits.filing.protocol.fileHint')} required>
                <FilePicker
                    inputId="benefit-filing-protocol-file"
                    onFileChange={(file) => {
                        if (!file) return setPicked(null);
                        read(file).then(setPicked).catch(() => setPicked({ problem: 'protocolUnreadable' }));
                    }}
                />
            </FormField>
        </HrDialog>
    );
}
