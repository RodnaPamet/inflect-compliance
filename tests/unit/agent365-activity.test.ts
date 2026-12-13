/**
 * Reading the activity Microsoft delivers for a message to an agent (Agent 365
 * Step 6b).
 *
 * Held here: a Teams message and an Outlook email notification are both a
 * MESSAGE (one trigger, owner decision 2026-12-13), told apart by channel; the
 * addressed agent is `recipient.agenticAppId` and nothing else; the sender is
 * `from.aadObjectId` or none; an activity naming two tenants names none; HTML
 * reaches the run as plain text; and anything but a message is ignored.
 */
import { readAgentActivity } from '@/app-layer/integrations/providers/microsoft-agent-365/activity';

const AGENT = '22222222-2222-4333-8444-555555555555';
const TENANT = '11111111-2222-4333-8444-555555555555';
const SENDER = '44444444-2222-4333-8444-555555555555';

const teams = (over: Record<string, unknown> = {}) => ({
    type: 'message',
    id: 'act-1',
    channelId: 'agents',
    serviceUrl: 'https://smba.trafficmanager.net/amer/',
    text: 'What are our open risks?',
    conversation: { id: 'conv-1', conversationType: 'personal', tenantId: TENANT },
    from: { id: 'sender@contoso.com', aadObjectId: SENDER.toUpperCase(), role: 'user' },
    recipient: { id: 'agent@contoso.com', agenticAppId: AGENT, agenticUserId: 'au-1', tenantId: TENANT, role: 'agenticUser' },
    channelData: { tenant: { id: TENANT } },
    ...over,
});

const read = (o: unknown) => readAgentActivity(JSON.stringify(o));

describe('readAgentActivity', () => {
    it('reads a Teams message', () => {
        expect(read(teams())).toEqual({
            ok: true,
            activity: {
                kind: 'MESSAGE',
                activityId: 'act-1',
                channelId: 'agents',
                channel: 'TEAMS',
                serviceUrl: 'https://smba.trafficmanager.net/amer/',
                conversationId: 'conv-1',
                recipientAppId: AGENT,
                entraTenantId: TENANT,
                senderObjectId: SENDER,
                text: 'What are our open risks?',
            },
        });
    });

    it('reads an Outlook email notification as a message, its HTML as plain text', () => {
        const r = read(
            teams({
                name: 'emailNotification',
                text: undefined,
                entities: [{ type: 'emailNotification', id: 'm-1', htmlBody: '<p>Please <b>review</b> the vendor</p>' }],
            }),
        );
        expect(r).toMatchObject({ ok: true, activity: { kind: 'MESSAGE', channel: 'OUTLOOK', text: 'Please review the vendor' } });
    });

    it('strips markup from a Teams message too', () => {
        expect(read(teams({ text: '<at>Agent</at> hello' }))).toMatchObject({ activity: { text: 'Agent hello' } });
    });

    it('ignores what is not a message', () => {
        expect(read(teams({ type: 'conversationUpdate' }))).toEqual({ ok: true, activity: { kind: 'IGNORED', type: 'conversationUpdate' } });
        expect(read(teams({ type: 'typing' }))).toEqual({ ok: true, activity: { kind: 'IGNORED', type: 'typing' } });
    });

    it('refuses a message addressed to no agent identity', () => {
        expect(read(teams({ recipient: { id: 'x', role: 'agenticUser' } }))).toEqual({ ok: false, reason: 'NO_RECIPIENT_AGENT' });
        expect(read(teams({ recipient: { agenticAppId: 'not-a-guid' } }))).toEqual({ ok: false, reason: 'NO_RECIPIENT_AGENT' });
    });

    it('refuses a message with no activity id, or a service URL that is not https', () => {
        expect(read(teams({ id: undefined }))).toEqual({ ok: false, reason: 'NO_ACTIVITY_ID' });
        expect(read(teams({ serviceUrl: 'http://smba.trafficmanager.net/amer/' }))).toEqual({ ok: false, reason: 'SERVICE_URL_NOT_HTTPS' });
    });

    it('gives no sender when the activity names no object id', () => {
        expect(read(teams({ from: { id: 'x' } }))).toMatchObject({ activity: { senderObjectId: null } });
    });

    it('names no tenant when the activity names two that disagree', () => {
        const r = read(teams({ conversation: { id: 'conv-1', tenantId: '77777777-2222-4333-8444-555555555555' } }));
        expect(r).toMatchObject({ activity: { entraTenantId: null } });
    });

    it('refuses what is not JSON or not an activity', () => {
        expect(readAgentActivity('{')).toEqual({ ok: false, reason: 'NOT_JSON' });
        expect(read({ hello: 'world' })).toEqual({ ok: false, reason: 'NOT_AN_ACTIVITY' });
    });
});
