/**
 * CRM's mailbox and calendar connections page (Inflect Business P08.1b): the
 * pure helpers the page and its sheet decide with. The closed lists and
 * limits are held to the server's, so the page never offers a kind, a
 * provider or a length the routes refuse.
 */
import {
    CRM_CHANNEL_ADDRESS_MAX,
    CRM_CHANNEL_ASSIGNEES_MAX,
    CRM_CHANNEL_LABEL_MAX,
} from '@/app-layer/usecases/crm/channel-connections';
import { CRM_CHANNEL_KIND_VALUES, CRM_CHANNEL_PROVIDER_VALUES } from '@/app-layer/schemas/crm/channel.schemas';
import { CRM_CHANNEL_SCOPES } from '@/lib/crm/channels/contract';
import {
    CHANNEL_ADDRESS_MAX,
    CHANNEL_ASSIGNEES_MAX,
    CHANNEL_KIND_VALUES,
    CHANNEL_LABEL_MAX,
    CHANNEL_PROVIDER_VALUES,
    CHANNEL_SCOPE_ORDER,
    CHANNELS_LIST_PATH,
    assigneesChanged,
    channelChangeBody,
    channelPath,
    channelState,
    createChannelBody,
    optInChangeable,
    scopesInOrder,
} from '@/app/t/[tenantSlug]/(app)/admin/crm/channels/channel-settings-ui';

const stamp = { at: '2026-12-17T10:00:00.000Z', byUserId: 'u1' };

function detail(over: Record<string, unknown> = {}) {
    return {
        revoked: null,
        syncPaused: null,
        can: { edit: true, check: true, revoke: true },
        optIns: { content: true, reply: true, write: false },
        content: null,
        reply: null,
        write: null,
        ...over,
    } as Parameters<typeof optInChangeable>[0];
}

describe('the lists and limits are the server’s', () => {
    it('holds the limits equal', () => {
        expect(CHANNEL_LABEL_MAX).toBe(CRM_CHANNEL_LABEL_MAX);
        expect(CHANNEL_ADDRESS_MAX).toBe(CRM_CHANNEL_ADDRESS_MAX);
        expect(CHANNEL_ASSIGNEES_MAX).toBe(CRM_CHANNEL_ASSIGNEES_MAX);
    });

    it('holds the kinds, providers and scopes equal', () => {
        expect([...CHANNEL_KIND_VALUES]).toEqual([...CRM_CHANNEL_KIND_VALUES]);
        expect([...CHANNEL_PROVIDER_VALUES]).toEqual([...CRM_CHANNEL_PROVIDER_VALUES]);
        expect([...CHANNEL_SCOPE_ORDER].sort()).toEqual([...CRM_CHANNEL_SCOPES].sort());
    });
});

describe('paths', () => {
    it('reads revoked connections too and names one connection by its id', () => {
        expect(CHANNELS_LIST_PATH).toBe('/admin/crm/channels?includeRevoked=true');
        expect(channelPath('c 1')).toBe('/admin/crm/channels/c%201');
        expect(channelPath('c1', 'check')).toBe('/admin/crm/channels/c1/check');
        expect(channelPath('c1', 'revoke')).toBe('/admin/crm/channels/c1/revoke');
    });
});

describe('channelState', () => {
    it('reads revoked over paused, paused over live', () => {
        expect(channelState({ revoked: null, syncPaused: null })).toBe('LIVE');
        expect(channelState({ revoked: null, syncPaused: stamp })).toBe('PAUSED');
        expect(channelState({ revoked: stamp, syncPaused: stamp })).toBe('REVOKED');
    });
});

describe('scopesInOrder', () => {
    it('lists the base scope first and leaves out a scope it does not know', () => {
        expect(scopesInOrder(['MAIL_SEND', 'MAIL_METADATA', 'MAIL_CONTENT'])).toEqual(['MAIL_METADATA', 'MAIL_CONTENT', 'MAIL_SEND']);
        expect(scopesInOrder(['CALENDAR_EVENTS_WRITE', 'SOMETHING_ELSE', 'CALENDAR_FREEBUSY'])).toEqual([
            'CALENDAR_FREEBUSY',
            'CALENDAR_EVENTS_WRITE',
        ]);
        expect(scopesInOrder([])).toEqual([]);
    });
});

describe('optInChangeable', () => {
    it('offers only what the kind offers, to an editor, on a connection not revoked', () => {
        expect(optInChangeable(detail(), 'content')).toBe(true);
        expect(optInChangeable(detail(), 'write')).toBe(false);
        expect(optInChangeable(detail({ can: { edit: false, check: true, revoke: false } }), 'content')).toBe(false);
        expect(optInChangeable(detail({ revoked: stamp }), 'content')).toBe(false);
    });

    it('turns replying on only once bodies are on, and always lets it be turned off', () => {
        expect(optInChangeable(detail(), 'reply')).toBe(false);
        expect(optInChangeable(detail({ content: stamp }), 'reply')).toBe(true);
        expect(optInChangeable(detail({ content: null, reply: stamp }), 'reply')).toBe(true);
    });
});

describe('createChannelBody', () => {
    it('names what is missing, in order', () => {
        expect(createChannelBody({ kind: null, connectionLabel: 'x', channelAddress: 'a@b.c' })).toEqual({ ok: false, missing: 'kind' });
        expect(createChannelBody({ kind: 'MAILBOX', connectionLabel: '  ', channelAddress: 'a@b.c' })).toEqual({ ok: false, missing: 'label' });
        expect(createChannelBody({ kind: 'MAILBOX', connectionLabel: 'Sales', channelAddress: ' ' })).toEqual({ ok: false, missing: 'address' });
    });

    it('sends the synthetic provider, trimmed and within the limits', () => {
        const built = createChannelBody({ kind: 'CALENDAR', connectionLabel: ` ${'n'.repeat(100)} `, channelAddress: ' cal@example.test ' });
        expect(built).toEqual({
            ok: true,
            body: { kind: 'CALENDAR', provider: 'SYNTHETIC', connectionLabel: 'n'.repeat(CHANNEL_LABEL_MAX), channelAddress: 'cal@example.test' },
        });
    });
});

describe('channelChangeBody and assigneesChanged', () => {
    it('names the version on screen', () => {
        expect(channelChangeBody({ version: 4 }, { content: true })).toEqual({ expectedVersion: 4, content: true });
        expect(channelChangeBody({ version: 2 }, { assigneeUserIds: ['a'] })).toEqual({ expectedVersion: 2, assigneeUserIds: ['a'] });
    });

    it('compares the people as a set', () => {
        expect(assigneesChanged(['a', 'b'], ['b', 'a'])).toBe(false);
        expect(assigneesChanged(['a'], ['a', 'b'])).toBe(true);
        expect(assigneesChanged(['a', 'b'], ['a', 'c'])).toBe(true);
        expect(assigneesChanged([], [])).toBe(false);
    });
});
