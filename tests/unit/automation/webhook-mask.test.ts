/**
 * The masked form of a webhook rule's configuration, and what a write stores
 * when that form is sent back. The round trip against a real database is in
 * `tests/integration/automation-webhook-destination-never-leaves.test.ts`.
 */
import { WEBHOOK_MASK, maskActionConfig, maskWebhookUrl } from '@/lib/automation/webhook-mask';
import {
    isUnsealedWebhook,
    openWebhookConfig,
    resolveWebhookDestinationWrite,
} from '@/app-layer/automation/webhook-destination';

describe('maskWebhookUrl', () => {
    test.each([
        ['https://hooks.example.com/a/b?c=d', `https://hooks.example.com/${WEBHOOK_MASK}`],
        ['https://user:word@hooks.example.com/', `https://hooks.example.com/${WEBHOOK_MASK}`],
        ['https://hooks.example.com:8443/#frag', `https://hooks.example.com:8443/${WEBHOOK_MASK}`],
        ['https://hooks.example.com', 'https://hooks.example.com'],
        ['not an address', WEBHOOK_MASK],
        ['ftp://hooks.example.com/a', WEBHOOK_MASK],
    ])('%s', (raw, expected) => {
        expect(maskWebhookUrl(raw)).toBe(expected);
        expect(maskWebhookUrl(expected)).toBe(expected);
    });
});

describe('maskActionConfig', () => {
    it('keeps the members a webhook has, and drops any other', () => {
        const config = { url: 'https://a.example/x', method: 'PUT', headers: { A: 'v' }, secretRef: 'k', other: 'o' };
        expect(maskActionConfig('WEBHOOK', config)).toEqual({
            url: `https://a.example/${WEBHOOK_MASK}`,
            method: 'PUT',
            headers: { A: WEBHOOK_MASK },
        });
    });

    it('leaves another action alone, and masks a webhook-shaped config of an unknown type', () => {
        const task = { title: 'Look' };
        expect(maskActionConfig('CREATE_TASK', task)).toBe(task);
        expect(maskActionConfig(undefined, task)).toBe(task);
        expect(maskActionConfig(undefined, { headers: { A: 'v' } })).toEqual({ headers: { A: WEBHOOK_MASK } });
    });
});

describe('resolveWebhookDestinationWrite', () => {
    const REAL = { url: 'https://a.example/x', headers: { 'X-Key': 'v' } };
    const existing = {
        actionType: 'WEBHOOK',
        actionConfigJson: maskActionConfig('WEBHOOK', REAL),
        webhookDestinationEncrypted: JSON.stringify(REAL),
    };
    const write = (incomingConfig: unknown, row: typeof existing | null = existing) =>
        resolveWebhookDestinationWrite({ effectiveActionType: 'WEBHOOK', incomingConfig, existing: row });

    it('keeps a stored header value for the same host, whatever the case of its name', () => {
        const { destination } = write({ url: 'https://a.example/y', headers: { 'x-key': WEBHOOK_MASK } });
        expect(JSON.parse(destination!)).toEqual({ url: 'https://a.example/y', headers: { 'x-key': 'v' } });
    });

    test.each([
        ['another host', { url: 'https://b.example/x', headers: { 'X-Key': WEBHOOK_MASK } }],
        ['another port', { url: 'https://a.example:8443/x', headers: { 'X-Key': WEBHOOK_MASK } }],
        ['another header', { url: 'https://a.example/x', headers: { 'X-Other': WEBHOOK_MASK } }],
        ['a masked address of another host', { url: `https://b.example/${WEBHOOK_MASK}` }],
        ['a masked address with something added', { url: `https://a.example/${WEBHOOK_MASK}/more` }],
        ['a header value partly masked', { url: 'https://a.example/x', headers: { 'X-Key': `Bearer ${WEBHOOK_MASK}` } }],
    ])('refuses %s', (_label, incoming) => {
        expect(() => write(incoming)).toThrow(expect.objectContaining({ status: 400 }));
    });

    it('refuses a masked value where nothing is stored', () => {
        expect(() => write({ url: `https://a.example/${WEBHOOK_MASK}` }, null)).toThrow(
            expect.objectContaining({ status: 400 }),
        );
    });

    it('writes nothing for an edit that states no config', () => {
        expect(write(undefined)).toEqual({ config: undefined, destination: undefined });
    });
});

describe('reading a stored rule', () => {
    it('an unreadable or missing sealed value opens to nothing, never to the mask', () => {
        const masked = { url: `https://a.example/${WEBHOOK_MASK}` };
        expect(openWebhookConfig({ actionConfigJson: masked, webhookDestinationEncrypted: null })).toBeNull();
        expect(openWebhookConfig({ actionConfigJson: masked, webhookDestinationEncrypted: 'v2:x' })).toBeNull();
    });

    describe('a value written in clear beside a sealed one is the newer one', () => {
        const webhookDestinationEncrypted = JSON.stringify({ url: 'https://a.example/old', headers: { 'X-Key': 'v', 'X-Gone': 'g' } });
        const open = (actionConfigJson: unknown) => openWebhookConfig({ actionConfigJson, webhookDestinationEncrypted });
        const maskedUrl = `https://a.example/${WEBHOOK_MASK}`;

        it('takes the clear address, and the sealed header value on the same host only', () => {
            expect(open({ url: 'https://a.example/new', headers: { 'X-Key': WEBHOOK_MASK } })).toEqual({
                url: 'https://a.example/new',
                headers: { 'X-Key': 'v' },
            });
            expect(open({ url: 'https://b.example/new' })).toEqual({ url: 'https://b.example/new' });
            expect(open({ url: 'https://b.example/new', headers: { 'X-Key': WEBHOOK_MASK } })).toBeNull();
        });

        it('takes the clear header value beside the sealed address', () => {
            expect(open({ url: maskedUrl, headers: { 'X-Key': 'w' } })).toEqual({
                url: 'https://a.example/old',
                headers: { 'X-Key': 'w' },
            });
        });

        it('opens to nothing when the masked address is of another host', () => {
            expect(open({ url: `https://b.example/${WEBHOOK_MASK}` })).toBeNull();
        });
    });

    it('only a rule whose values are still in the JSON column is unsealed', () => {
        const clear = { url: 'https://a.example/x' };
        expect(isUnsealedWebhook({ actionConfigJson: clear })).toBe(true);
        // Written in clear beside a sealed value, by a build that does not know the column.
        expect(isUnsealedWebhook({ actionConfigJson: clear, webhookDestinationEncrypted: '{}' })).toBe(true);
        const sealed = JSON.stringify({ url: 'https://a.example' });
        expect(isUnsealedWebhook({ actionConfigJson: { url: 'https://a.example' }, webhookDestinationEncrypted: sealed })).toBe(false);
        expect(isUnsealedWebhook({ actionConfigJson: {} })).toBe(false);
    });
});
