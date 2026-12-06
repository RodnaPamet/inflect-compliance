/**
 * A shared audit pack link is shown in its workspace's default language
 * (#5996, owner decision 2026-11-28). Its reader is outside the workspace, so
 * the product knows no language of theirs.
 *
 * Two things must hold:
 *   - the page gets its own catalogue, and that catalogue carries every
 *     namespace anything on the page reads (otherwise a nested provider shows
 *     message keys where the text should be);
 *   - the pack's catalogue text arrives translated beside the frozen
 *     snapshots, which are served as frozen.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { reachFrom } from './../helpers/client-import-graph';
import { REPO_ROOT } from './../helpers/repo-files';
import { workspaceMessages } from '@/lib/i18n/workspace-text';
import { SHARED_PACK_MESSAGE_PATHS } from '@/app/audit/shared/[token]/shared-pack-messages';

const CLIENT = path.join(REPO_ROOT, 'src/app/audit/shared/[token]/SharedPackClient.tsx');

function namespacesReadFrom(file: string): string[] {
    const source = fs.readFileSync(file, 'utf8');
    const found: string[] = [];
    for (const m of source.matchAll(/useTranslations\(\s*(?:(['"])([^'"]*)\1)?\s*\)/g)) {
        found.push(m[2] ?? '');
    }
    return found;
}

function at(messages: Record<string, unknown>, dotted: string): unknown {
    return dotted.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), messages);
}

describe("the shared pack page's own catalogue", () => {
    it('carries every namespace the page, and everything it renders, reads', () => {
        const reach = reachFrom([CLIENT]);
        const uncovered: string[] = [];
        let read = 0;
        for (const file of reach.reached.keys()) {
            for (const ns of namespacesReadFrom(file)) {
                read++;
                const covered = ns !== '' && SHARED_PACK_MESSAGE_PATHS.some((p) => ns === p || ns.startsWith(`${p}.`));
                if (!covered) uncovered.push(`${ns || '(whole catalogue)'} — ${reach.via(file)}`);
            }
        }
        // The page reads its own namespace at least: a walk that found nothing
        // would pass this test while checking nothing.
        expect(read).toBeGreaterThan(3);
        expect(uncovered).toEqual([]);
    });

    it.each(['en', 'bg'])('finds every path in the %s catalogue, nested as the catalogue nests it', async (locale) => {
        const messages = await workspaceMessages(locale, SHARED_PACK_MESSAGE_PATHS);
        const full = (await import(`../../messages/${locale}.json`)).default as Record<string, unknown>;
        for (const p of SHARED_PACK_MESSAGE_PATHS) {
            expect(at(messages, p)).toEqual(at(full, p));
        }
        // Only what was asked for: not the whole catalogue a second time.
        expect(Object.keys(messages).sort()).toEqual(['agentChecks', 'audits', 'common', 'external', 'tasks', 'ui']);
        expect(Object.keys(messages.audits as object).sort()).toEqual(['packs', 'workpaperReviews']);
    });

    it('leaves out a path the catalogue lacks rather than failing', async () => {
        const messages = await workspaceMessages('bg', ['ui.combobox', 'no.such.path']);
        expect(Object.keys(messages)).toEqual(['ui']);
        expect(Object.keys(messages.ui as object)).toEqual(['combobox']);
    });
});
