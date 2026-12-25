/**
 * The one place a module's bell becomes a sentence (Islestone module A12b;
 * the bell's twin of the email seam, `./email-templates.ts`). A notification
 * row stores English, because the server does not know its reader's language,
 * and the reader's side words it back (`src/lib/notifications/stock-notifications.ts`).
 * For a type that is a module's, that reader asks this registry, which imports
 * the module's declared sentences (`src/lib/modules/<m>/notification-sentences`,
 * the SEAM in `eslint-rules/module-boundaries.js`), so no Platform or GRC file
 * names a module's type. The dependency points from the platform to the
 * module, never back.
 *
 * It also answers which of a held module's bells a workspace may switch off
 * (Admin, Notifications): the types its sentences name, each under its own
 * title, or under the type's (`typeTitles`) when several sentences share it. A
 * type no code writes yet has no sentence, so it is not offered.
 *
 * Client-safe: the bell and the notifications page read it, with the stock
 * sentences, on demand.
 */
import type { NotificationType } from '@prisma/client';

import type { GrantedModuleId } from '@/lib/modules/gate';
import type { ModuleDeploymentSwitch } from '@/lib/modules/manifest-types';
import type { StockTranslator } from '@/lib/notifications/sentence-template';

import { PM_NOTIFICATION_SENTENCES } from './pm/notification-sentences';

/** One sentence: what the row stores, and the type it stores it under. */
export interface ModuleNotificationSentence {
    readonly type: NotificationType;
    readonly title: string;
    readonly body: string;
}

/** A stored day (`YYYY-MM-DD`) as a person writes it. */
export type DayText = (ymd: string) => string;

export interface ModuleNotificationSentences {
    /**
     * By kind. The kind is the key of its two messages,
     * `notificationTitles.stock.<kind>` and `notificationBodies.stock.<kind>`.
     */
    readonly sentences: Readonly<Record<string, ModuleNotificationSentence>>;
    /**
     * What to call a type that several sentences share, where a workspace
     * switches it off: `notificationTitles.stock.<key>`, no sentence's kind.
     */
    readonly typeTitles?: Readonly<Partial<Record<NotificationType, { readonly key: string; readonly title: string }>>>;
    /**
     * The deployment's switch a type's writer waits on (Islestone module 7.4c). While it is closed
     * the type is offered to no workspace, so no mute list holds a value an older release cannot read.
     */
    readonly typeSwitches?: Readonly<Partial<Record<NotificationType, ModuleDeploymentSwitch>>>;
    /**
     * A stored row in the reader's language, or undefined when no sentence reads
     * it back (it is then shown as stored). Its days are written by `day`: left
     * out, as the page's own dates; an email passes its workspace's.
     */
    localize(
        row: { readonly type: string; readonly title: string; readonly message: string },
        tTitles: StockTranslator,
        tBodies: StockTranslator,
        day?: DayText,
    ): { title: string; message: string } | undefined;
}

const SENTENCES: Partial<Record<GrantedModuleId, ModuleNotificationSentences>> = { PM: PM_NOTIFICATION_SENTENCES };

/** The module a notification type belongs to, by its prefix; `null` for Platform's and GRC's own. */
function moduleOfNotificationType(type: string): GrantedModuleId | null {
    if (type.startsWith('PM_')) return 'PM';
    return null;
}

/** The sentences of the module `type` belongs to, or null when it is no module's. */
export function moduleNotificationSentences(type: string): ModuleNotificationSentences | null {
    const owner = moduleOfNotificationType(type);
    return owner ? (SENTENCES[owner] ?? null) : null;
}

/** The bells of the held modules a workspace may switch off, each type once, under its own title or its one sentence's; none whose deployment switch `isOpen` says is closed. */
export function moduleInAppNotificationTypes(held: readonly GrantedModuleId[], isOpen: (name: ModuleDeploymentSwitch) => boolean): { type: NotificationType; title: string }[] {
    const out = new Map<NotificationType, string>();
    for (const id of held) {
        const { sentences = {}, typeTitles = {}, typeSwitches = {} } = SENTENCES[id] ?? {};
        for (const s of Object.values(sentences)) {
            const waitsOn = typeSwitches[s.type];
            if (!out.has(s.type) && (waitsOn === undefined || isOpen(waitsOn))) out.set(s.type, typeTitles[s.type]?.title ?? s.title);
        }
    }
    return [...out].map(([type, title]) => ({ type, title }));
}

/** The message key under `notificationTitles` of a module type's title, or null when it is no module's. */
export function moduleNotificationTitleKey(type: string, title: string): string | null {
    const { sentences = {}, typeTitles = {} } = moduleNotificationSentences(type) ?? {};
    const named = typeTitles[type as NotificationType];
    if (named?.title === title) return `stock.${named.key}`;
    const kind = Object.keys(sentences).find((k) => sentences[k]!.type === type && sentences[k]!.title === title);
    return kind ? `stock.${kind}` : null;
}
