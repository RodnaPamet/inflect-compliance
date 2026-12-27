'use client';

/**
 * The palette's last row: what was typed, as a question to the assistant
 * (Islestone module 6.4a). It opens the assistant with the words in its box and
 * sends nothing.
 *
 * Drawn only once every search has answered for the words that stand there. The
 * list selects its first row when nothing is selected, so a row drawn while the
 * searches run would take the Enter meant for the record they are about to find.
 *
 * It counts as a row, which hides the list's own "no results" line; that line
 * is said here instead when this is the only one.
 */
import { Command, useCommandState } from 'cmdk';
import { Sparkles } from 'lucide-react';
import { useTranslations } from 'next-intl';

export function AskAssistantRow({ question, nothingElse, onAsk }: { question: string; nothingElse: string; onAsk: () => void }) {
    const t = useTranslations('commandPalette');
    const alone = useCommandState((s) => s.filtered.count) <= 1;
    return (
        <>
            {alone && <p className="py-6 text-center text-sm text-content-muted">{nothingElse}</p>}
            <Command.Item
                value="assistant:ask"
                onSelect={onAsk}
                className="flex cursor-pointer items-center gap-compact rounded-md px-2 py-2 text-sm text-content-default data-[selected=true]:bg-bg-muted data-[selected=true]:text-content-emphasis"
                data-testid="command-palette-ask-assistant"
            >
                <Sparkles className="size-4 shrink-0 text-content-muted" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{t('askAssistantAbout', { question })}</span>
            </Command.Item>
        </>
    );
}
