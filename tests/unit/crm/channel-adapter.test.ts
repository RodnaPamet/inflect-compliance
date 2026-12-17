/**
 * CRM's channel adapter contract and its synthetic provider (Inflect Business
 * P08.1): a connection asks for the least access its kind has and each
 * opt-in adds exactly one scope (replies only with content); the synthetic
 * provider grants what it is asked for, carries the scopes in its token so a
 * probe can say what a grant still allows, answers with a failure code and
 * never a throw, and is the only provider this deployment builds.
 */
import { readFileSync } from 'fs';
import path from 'path';
import { BASE_SCOPE, holdsScopes, OPT_IN_SCOPES, scopesFor } from '@/lib/crm/channels/contract';
import { readSyntheticToken, syntheticChannelAdapter, syntheticTag } from '@/lib/crm/channels/synthetic';
import { channelAdapterFor } from '@/lib/crm/channels/resolve';

describe('scopes', () => {
    it('start at each kind’s least access, and each opt-in adds its own', () => {
        expect(scopesFor('MAILBOX', { content: false, reply: false, write: false })).toEqual([BASE_SCOPE.MAILBOX]);
        expect(scopesFor('CALENDAR', { content: false, reply: false, write: false })).toEqual([BASE_SCOPE.CALENDAR]);
        expect(scopesFor('MAILBOX', { content: true, reply: false, write: false })).toEqual(['MAIL_METADATA', 'MAIL_CONTENT']);
        expect(scopesFor('MAILBOX', { content: true, reply: true, write: false })).toEqual(['MAIL_METADATA', 'MAIL_CONTENT', 'MAIL_SEND']);
        // Replies without content, or a mailbox asking to write events, add nothing.
        expect(scopesFor('MAILBOX', { content: false, reply: true, write: true })).toEqual(['MAIL_METADATA']);
        expect(scopesFor('CALENDAR', { content: true, reply: true, write: true })).toEqual(['CALENDAR_FREEBUSY', 'CALENDAR_EVENTS_WRITE']);
        for (const kind of ['MAILBOX', 'CALENDAR'] as const) {
            const all = scopesFor(kind, { content: true, reply: true, write: true });
            expect(all).toEqual([BASE_SCOPE[kind], ...OPT_IN_SCOPES[kind]]);
        }
    });

    it('are held only when every one wanted is granted', () => {
        expect(holdsScopes(['MAIL_METADATA', 'MAIL_CONTENT'], ['MAIL_METADATA'])).toBe(true);
        expect(holdsScopes(['MAIL_METADATA'], ['MAIL_METADATA', 'MAIL_CONTENT'])).toBe(false);
        expect(holdsScopes([], [])).toBe(true);
    });
});

describe('the synthetic provider', () => {
    it('grants what it is asked for, and its token says so', async () => {
        const grant = await syntheticChannelAdapter.authorize({ kind: 'MAILBOX', address: 'desk@example.test', scopes: ['MAIL_METADATA', 'MAIL_CONTENT', 'MAIL_METADATA'] });
        expect(grant.ok).toBe(true);
        if (!grant.ok) return;
        expect(grant.value.scopes).toEqual(['MAIL_METADATA', 'MAIL_CONTENT']);
        expect(readSyntheticToken(grant.value.token)).toEqual({ scopes: ['MAIL_METADATA', 'MAIL_CONTENT'], tag: null });
        expect(await syntheticChannelAdapter.probe(grant.value.token)).toEqual({ ok: true, value: { scopes: ['MAIL_METADATA', 'MAIL_CONTENT'] } });
        expect(await syntheticChannelAdapter.revoke(grant.value.token)).toEqual({ ok: true, value: null });
        const again = await syntheticChannelAdapter.authorize({ kind: 'MAILBOX', address: 'desk@example.test', scopes: ['MAIL_METADATA'] });
        expect(again.ok && again.value.token).not.toBe(grant.value.token);
    });

    it('answers its fixtures with a failure code, never a throw', async () => {
        expect(syntheticTag('desk+Refuse@example.test')).toBe('refuse');
        expect(syntheticTag('desk@example.test')).toBeNull();
        const ask = (address: string) => syntheticChannelAdapter.authorize({ kind: 'CALENDAR', address, scopes: ['CALENDAR_FREEBUSY'] });
        expect(await ask('desk+refuse@example.test')).toEqual({ ok: false, failure: 'REFUSED' });
        expect(await ask('desk+unavailable@example.test')).toEqual({ ok: false, failure: 'UNAVAILABLE' });
        expect(await ask('desk+timeout@example.test')).toEqual({ ok: false, failure: 'TIMEOUT' });
        const revoked = await ask('desk+revoked@example.test');
        expect(revoked.ok).toBe(true);
        if (!revoked.ok) return;
        expect(await syntheticChannelAdapter.probe(revoked.value.token)).toEqual({ ok: false, failure: 'GRANT_REVOKED' });
        for (const bad of ['', 'not-a-token', 'syn1.!!!.x', `syn1.${Buffer.from('{"s":["ROOT"]}').toString('base64url')}.x`]) {
            expect(readSyntheticToken(bad)).toBeNull();
            expect(await syntheticChannelAdapter.probe(bad)).toEqual({ ok: false, failure: 'UNEXPECTED_SHAPE' });
            expect(await syntheticChannelAdapter.revoke(bad)).toEqual({ ok: false, failure: 'UNEXPECTED_SHAPE' });
        }
    });

    it('is the only provider, and opens no socket', () => {
        expect(channelAdapterFor({ provider: 'SYNTHETIC' })).toBe(syntheticChannelAdapter);
        const dir = path.join(process.cwd(), 'src/lib/crm/channels');
        for (const file of ['contract.ts', 'synthetic.ts', 'resolve.ts']) {
            const source = readFileSync(path.join(dir, file), 'utf8');
            expect({ file, network: /\bfetch\(|safeFetch|https?:\/\/|from 'net'|from 'http/.test(source) }).toEqual({ file, network: false });
        }
    });
});
