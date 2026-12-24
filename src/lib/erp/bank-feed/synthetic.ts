/**
 * The SYNTHETIC bank (Inflect Business P20.1b): a provider answered in
 * process, so the feed is built and rehearsed with no network, no customer
 * data and no sub-processor. A rehearsal scripts its pages per account
 * (`scriptSyntheticBank`); an account nobody scripted answers "nothing new".
 */
import type { BankFeedAdapter, BankFeedFailure } from './contract';

export interface SyntheticBankScript {
    /** The pages in order; the cursor `syn.<n>` resumes after the first n. */
    pages: unknown[];
    /** Answer every call with this failure instead. */
    failure?: BankFeedFailure;
    /** Cursors the bank no longer resumes from. */
    expired?: readonly string[];
    /** Runs before a page is answered: a rehearsal acts in the middle of a read. */
    beforePage?: (index: number) => Promise<void> | void;
}

const scripts = new Map<string, SyntheticBankScript>();

export function scriptSyntheticBank(identifier: string, script: SyntheticBankScript): void {
    scripts.set(identifier, script);
}

export function clearSyntheticBank(): void {
    scripts.clear();
}

const TOKEN = 'synthetic-bank:';

export const syntheticBankFeed: BankFeedAdapter = {
    async authorize(input) {
        const failure = scripts.get(input.identifier)?.failure;
        if (failure) return { ok: false, failure };
        return { ok: true, value: { token: `${TOKEN}${input.identifier}`, scope: input.scope } };
    },
    async readPage(token, cursor) {
        const script = scripts.get(token.slice(TOKEN.length));
        if (!script) return { ok: true, value: { page: null, nextCursor: cursor ?? 'syn.0', more: false } };
        if (script.failure) return { ok: false, failure: script.failure };
        const at = cursor === null ? 0 : Number(cursor.slice('syn.'.length));
        if (cursor !== null && script.expired?.includes(cursor)) return { ok: false, failure: 'CURSOR_EXPIRED' };
        await script.beforePage?.(at);
        if (at >= script.pages.length) return { ok: true, value: { page: null, nextCursor: `syn.${at}`, more: false } };
        return { ok: true, value: { page: script.pages[at], nextCursor: `syn.${at + 1}`, more: at + 1 < script.pages.length } };
    },
    async revoke(token) {
        const failure = scripts.get(token.slice(TOKEN.length))?.failure;
        return failure ? { ok: false, failure } : { ok: true, value: null };
    },
};
