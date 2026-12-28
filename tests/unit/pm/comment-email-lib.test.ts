/**
 * Comment by email's own modules in PM (Islestone module A38a; Islestone's
 * `tests/unit/comment-email/comment-email-lib.test.ts`, sub-phase 5.4d, same
 * licensor): the comment address and its token, the switch and its production
 * check, the comment's text as an email carries it, the two emails about a
 * comment, and the audit entry's mark.
 */
import { withAutomationStamp } from '@/app-layer/events/audit';
import { clearsBodyOnceSent } from '@/lib/modules/email-templates';
import { buildPmEmail } from '@/lib/modules/pm/emails';
import { COMMENT_EMAIL_TEXT_MAX, commentAsRead, commentEmailText } from '@/lib/pm/comment-email/comment-text';
import { isPmEmailCommentsOpen } from '@/lib/pm/comment-email/switch';
import { commentTokenFor, commentTokenHash, mintCommentAddressId } from '@/lib/pm/comment-email/token';
import { COMMENT_TOKEN_LENGTH, commentAddress, parseCommentAddress, parseIntakeAddress, TOKEN_ALPHABET } from '@/lib/pm/intake/email/address';
import type { ItemTextDocument } from '@/lib/pm/item-text';
import { sanitizeRichTextHtml } from '@/lib/security/sanitize';
import { checkProductionPmIntakeEmail } from '@/lib/security/startup-pm-intake-email-check';

import { makeRequestContext } from '../../helpers/make-context';

const DOMAIN = 'in.islestone.cloud';

describe('the comment address', () => {
    it('is derived from its row, stable, and stored only as a hash', () => {
        const id = mintCommentAddressId();
        const token = commentTokenFor(id);
        expect(commentTokenFor(id)).toBe(token);
        expect(commentTokenFor(mintCommentAddressId())).not.toBe(token);
        expect([token.length, [...token].filter((c) => !TOKEN_ALPHABET.includes(c))]).toEqual([COMMENT_TOKEN_LENGTH, []]);
        expect(commentTokenHash(token)).toMatch(/^[0-9a-f]{64}$/);
    });

    it('is read by its own form alone, whatever its case, and never as an intake address', () => {
        const token = commentTokenFor('row-1');
        const address = commentAddress(token, DOMAIN);
        expect(address).toBe(`c.${token}@${DOMAIN}`);
        expect([parseCommentAddress(address, DOMAIN), parseCommentAddress(` ${address.toUpperCase()} `, DOMAIN)]).toEqual([token, token]);
        const none = [`c.${token}@other.example`, `c.${token.slice(1)}@${DOMAIN}`, `c.${token}+r@${DOMAIN}`, `${token}@${DOMAIN}`, `c.${token.slice(1)}\u212a@${DOMAIN}`, `abcdefghjkmn@${DOMAIN}`, `abcdefghjkmn+rabcdefghjkmnpqrs@${DOMAIN}`];
        expect(none.filter((a) => parseCommentAddress(a, DOMAIN) !== null)).toEqual([]);
        expect(parseIntakeAddress(address, DOMAIN)).toBeNull();
        expect(parseIntakeAddress(`abcdefghjkmn@${DOMAIN}`, DOMAIN)).toEqual({ token: 'abcdefghjkmn', replyToken: null });
    });
});

const doc = (content: ItemTextDocument['content']): ItemTextDocument => ({ type: 'doc', content });
const words = (text: string, ...marks: Array<{ type: string; attrs?: Record<string, string> }>) => ({ type: 'text', text, ...(marks.length ? { marks } : {}) });
const para = (...content: unknown[]) => ({ type: 'paragraph', content }) as ItemTextDocument['content'][number];
const names = { person: (id: string) => (id === 'u-ada' ? 'Ada <Lovelace>' : 'someone'), agent: (id: string) => (id === 'a-helper' ? 'Helper <b>' : 'an agent') };
const person = (id: string) => ({ type: 'personMention', attrs: { id } });
const agent = (id: string) => ({ type: 'agentMention', attrs: { id } });

describe('the comment as an email carries it', () => {
    it('as text: the blocks a blank line apart, lists and quotes marked, mentions as names', () => {
        const d = doc([
            para(words('Can you look, '), person('u-ada'), words('?')),
            { type: 'bulletList', content: [{ type: 'listItem', content: [para(words('one')), para(words('more'))] }] },
            { type: 'blockquote', content: [para(words('quoted'))] },
            para(person('u-gone')),
        ] as ItemTextDocument['content']);
        expect(commentEmailText(d, names).text).toBe('Can you look, @Ada <Lovelace>?\n\n- one\n\n  more\n\n> quoted\n\n@someone');
    });

    it('names the agent it asked, and is told to that agent whole, in the same words', () => {
        const d = doc([para(agent('a-helper'), words(' ask '), person('u-ada'), words(' about '), agent('a-gone')), para(words('x'.repeat(COMMENT_EMAIL_TEXT_MAX)))]);
        const { text, html } = commentEmailText(d, names);
        expect(text).toContain('@Helper <b> ask @Ada <Lovelace> about @an agent');
        expect(html).toContain('<p>@Helper &lt;b&gt; ask @Ada &lt;Lovelace&gt; about @an agent</p>');
        expect(text.endsWith('…')).toBe(true);
        expect(commentAsRead(d, names)).toHaveLength(COMMENT_EMAIL_TEXT_MAX + '@Helper <b> ask @Ada <Lovelace> about @an agent\n\n'.length);
    });

    it('cuts a long text at the bound', () => {
        expect(commentEmailText(doc([para(words('x'.repeat(COMMENT_EMAIL_TEXT_MAX + 50)))]), names).text).toHaveLength(COMMENT_EMAIL_TEXT_MAX + 1);
    });

    it('as HTML: every text escaped, an unsafe or in-app link its words alone, and the sanitiser changes no tag', () => {
        const link = (href: string) => ({ type: 'link', attrs: { href } });
        const d = doc([
            para(words('<script>alert(1)</script> and '), words('js', link('javascript:alert(1)')), words(' in ', { type: 'bold' }), words('app', link('/t/acme')), words('out', link('https://example.com/?a="b"')), person('u-ada')),
            { type: 'heading', attrs: { level: 1 }, content: [words('Head')] },
            { type: 'orderedList', content: [{ type: 'listItem', content: [para(words('one'))] }] },
            { type: 'codeBlock', content: [words('a < b')] },
            { type: 'horizontalRule' },
            { type: 'iframe', content: [words('dropped')] },
        ] as unknown as ItemTextDocument['content']);
        const { html } = commentEmailText(d, names);
        expect(html).toBe(
            '<p>&lt;script&gt;alert(1)&lt;/script&gt; and js<strong> in </strong>app<a href="https://example.com/?a=&quot;b&quot;">out</a>@Ada &lt;Lovelace&gt;</p>' +
                '<h3>Head</h3><ol><li><p>one</p></li></ol><pre><code>a &lt; b</code></pre><hr>',
        );
        const tags = (s: string) => s.match(/<\/?[a-z0-9]+/g);
        expect(tags(sanitizeRichTextHtml(html))).toEqual(tags(html));
    });
});

describe('the two emails about a comment', () => {
    const fields = { name: 'Ana', who: 'Boris', label: '[WEB-1] Export', link: 'https://app.example/t/a/pm/work-items/WEB-1' };
    const carried = { commentText: 'Please <check> this', commentHtml: '<p>Please &lt;check&gt; this<script>x()</script></p>', replyable: 'yes' };

    it('carry the comment and how to answer it, in both languages', async () => {
        const en = await buildPmEmail('PM_WORK_ITEM_COMMENTED', { ...fields, ...carried }, 'en');
        expect(en.subject).toBe('New comment on [WEB-1] Export');
        expect(en.bodyText).toBe(
            ['Hi Ana,', '', 'Boris commented on a work item you watch:', '', '  [WEB-1] Export', '', 'Please <check> this', '', `Open the work item: ${fields.link}`, '', 'Reply to this email to comment. Write your reply above the quoted email.'].join('\n'),
        );
        expect(en.bodyHtml).toContain('<p>Please &lt;check&gt; this</p>');
        expect(en.bodyHtml).not.toContain('x()');
        const bg = await buildPmEmail('PM_WORK_ITEM_COMMENTED', { ...fields, ...carried, who: null }, 'bg');
        expect(bg.bodyText).toContain('Някой добави коментар към работен елемент, който наблюдавате:');
        expect(bg.bodyText).toContain('Напишете отговора си над цитирания имейл.');
        const mention = await buildPmEmail('PM_WORK_ITEM_MENTIONED', { ...fields, ...carried, where: 'comment' }, 'en');
        expect(mention.bodyText).toContain('Please <check> this');
        expect(mention.bodyText).toContain('Reply to this email to comment.');
    });

    it('say neither without them, and nobody who may not comment is told to reply', async () => {
        const bare = await buildPmEmail('PM_WORK_ITEM_COMMENTED', fields, 'en');
        expect(bare.bodyText).not.toContain('Reply to this email');
        const reader = await buildPmEmail('PM_WORK_ITEM_COMMENTED', { ...fields, ...carried, replyable: null }, 'en');
        expect(reader.bodyText).toContain('Please <check> this');
        expect(reader.bodyText).not.toContain('Reply to this email');
    });

    it('keep no body once sent, and no other type of email loses its own', async () => {
        const types = ['PM_WORK_ITEM_COMMENTED', 'PM_WORK_ITEM_MENTIONED', 'PM_WORK_ITEM_ASSIGNED', 'PM_INTAKE_RECEIVED_ACK', 'TASK_ASSIGNED'];
        expect(await Promise.all(types.map(clearsBodyOnceSent))).toEqual([true, true, false, false, false]);
    });
});

describe('PM_EMAIL_COMMENTS', () => {
    it('opens on 1 alone', () => {
        const before = process.env.PM_EMAIL_COMMENTS;
        const read = (v: string | undefined) => {
            if (v === undefined) delete process.env.PM_EMAIL_COMMENTS;
            else process.env.PM_EMAIL_COMMENTS = v;
            return isPmEmailCommentsOpen();
        };
        expect([read(undefined), read('0'), read('1'), read('true')]).toEqual([false, false, true, false]);
        if (before === undefined) delete process.env.PM_EMAIL_COMMENTS;
        else process.env.PM_EMAIL_COMMENTS = before;
    });

    it('is refused by production without the values that verify and fetch a reply', () => {
        const open = { NODE_ENV: 'production', PM_EMAIL_COMMENTS: '1' };
        expect(checkProductionPmIntakeEmail(open)).toMatchObject({ ok: false, reason: expect.stringMatching(/^PM_EMAIL_COMMENTS=1 but PM_RESEND_API_KEY and PM_RESEND_WEBHOOK_SECRET are not set/) });
        expect(checkProductionPmIntakeEmail({ ...open, PM_RESEND_API_KEY: 're_x', PM_RESEND_WEBHOOK_SECRET: 'plain' })).toMatchObject({ ok: false });
        expect(checkProductionPmIntakeEmail({ ...open, PM_RESEND_API_KEY: 're_x', PM_RESEND_WEBHOOK_SECRET: 'whsec_abc' })).toEqual({ ok: true });
        expect([checkProductionPmIntakeEmail({ ...open, NODE_ENV: 'development' }), checkProductionPmIntakeEmail({ ...open, PM_EMAIL_COMMENTS: '0' })]).toEqual([{ ok: true }, { ok: true }]);
    });
});

it('an audit entry of a comment from an email says so, by ids alone', () => {
    const pmVia = { via: 'email', emailCommentAddressId: 'a', inboundCommentEmailId: 'r' } as const;
    expect(withAutomationStamp(makeRequestContext('OWNER', { pmVia }), { workItemId: 'i' })).toEqual({ workItemId: 'i', ...pmVia });
});
