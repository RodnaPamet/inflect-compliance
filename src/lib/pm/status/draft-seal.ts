/**
 * What the server says of a drafted text of a status report, carried by the browser
 * and believed only from here (Islestone module 7.4d).
 *
 * A model's draft is stored nowhere until a person saves some of it, so what the
 * report then says of a text ("an AI model drafted this", "and a person changed it")
 * has to come back with the text. It comes back as the server wrote it: which answer,
 * for which report, over the figures of when, and a digest of each section's text, under
 * an HMAC of the workspace and the person. So a text of one report cannot be marked with
 * the answer drafted for another, and whether it was changed is compared here.
 *
 *   seal = base64url(JSON) "." base64url(HMAC-SHA256(
 *          deriveSubkey('inflect-pm-report-draft-v1'), tenantId | userId | JSON))
 *
 * It grants nothing: who may write the report is asked as for every save, and the
 * model's name is read from the decision log. A seal from before the deployment's key
 * was changed is not known any more, and the text is saved as the person's own or
 * drafted again.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import { deriveSubkey } from '@/lib/security/encryption';
import { sanitizePlainText } from '@/lib/security/sanitize';

import type { StatusReportDraftedText, StatusReportSectionKey } from './report-types';

const PURPOSE = 'inflect-pm-report-draft-v1';

const SealedSchema = z.object({ answer: z.string(), report: z.string(), figures: z.string(), texts: z.record(z.string(), z.string()) });

type Holder = { readonly tenantId: string; readonly userId: string };

const mac = (of: Holder, said: string): Buffer => createHmac('sha256', deriveSubkey(PURPOSE)).update(`${of.tenantId}|${of.userId}|${said}`, 'utf8').digest();

/** A text as a save stores it, so that one that nobody touched is the same. */
const digest = (text: string): string => createHash('sha256').update(sanitizePlainText(text).replaceAll(/\r\n?/g, '\n').trim(), 'utf8').digest('base64url');

/** The seal of a draft that is about to be shown to the person who asked for it. */
export function sealDraft(of: Holder, draft: { answerId: string; reportId: string; figuresReadAt: string; texts: readonly StatusReportDraftedText[] }): string {
    const said = JSON.stringify({ answer: draft.answerId, report: draft.reportId, figures: draft.figuresReadAt, texts: Object.fromEntries(draft.texts.map(({ key, text }) => [key, digest(text)])) } satisfies z.infer<typeof SealedSchema>);
    return `${Buffer.from(said, 'utf8').toString('base64url')}.${mac(of, said).toString('base64url')}`;
}

export interface OpenedSeal {
    answerId: string;
    figuresReadAt: string;
    /** How many sections that answer drafted. */
    of: number;
    /** Whether `text` is not what it wrote for this section; null when it wrote none for it. */
    changed(key: StatusReportSectionKey, text: string): boolean | null;
}

/** What a seal says, when this server gave it to this person for this report; null for anything else. */
export function openSeal(of: Holder, reportId: string, seal: string): OpenedSeal | null {
    const [body, given, ...more] = seal.split('.');
    if (!body || !given || more.length > 0) return null;
    const said = Buffer.from(body, 'base64url').toString('utf8');
    const [theirs, ours] = [Buffer.from(given, 'base64url'), mac(of, said)];
    if (theirs.length !== ours.length || !timingSafeEqual(theirs, ours)) return null;
    const { answer, report, figures, texts } = SealedSchema.parse(JSON.parse(said));
    if (report !== reportId) return null;
    const wrote = new Map(Object.entries(texts));
    return { answerId: answer, figuresReadAt: figures, of: wrote.size, changed: (key, text) => (wrote.has(key) ? wrote.get(key) !== digest(text) : null) };
}
