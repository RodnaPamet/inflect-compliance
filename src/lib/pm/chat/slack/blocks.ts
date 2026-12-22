/**
 * What the PM module draws in Slack (Islestone module A38c; Islestone's
 * `src/lib/chat/slack/blocks.ts`, sub-phase 5.4a, same licensor; its owner
 * decisions 706, 707 and 709), in Slack's Block Kit.
 *
 * Every value from a person or the workspace (a title, a project's name, a
 * member's, a state's) is a `plain_text` object, which Slack shows literally,
 * cut to Slack's limit; none reaches `mrkdwn`. The few `mrkdwn` answers escape
 * `&`, `<` and `>` and build their one link from the deployment's own address. A
 * preview carries the key, the title, the state, the assignee, the due date and
 * the project's key, never a description, a comment, a field or a label. Pure.
 */
import type { WorkspaceTranslator } from '@/lib/i18n/workspace-text';

/** The form's callback id, which its submit names back. */
export const CREATE_FORM_ID = 'islestone_create_work_item';
/** The message menu's callback id (`deploy/slack/app-manifest.yml`). */
export const CREATE_SHORTCUT_ID = 'create_work_item';
export const FORM = { project: 'project', type: 'type', title: 'title', description: 'description' } as const;
export type FormField = keyof typeof FORM;

/** A static select holds this many choices; more are answered by the options route. */
export const STATIC_CHOICES_MAX = 100;
export const FORM_TITLE_MAX = 200;
/** Slack's own limit on a text field. */
export const FORM_DESCRIPTION_MAX = 3000;

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** A value as Slack's `plain_text`: no control characters, at most `max` characters, never empty. */
export function plainText(value: string, max: number) {
    const chars = Array.from(value.replace(CONTROL, '').trim());
    const text = chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : chars.join('');
    return { type: 'plain_text' as const, text: text || '-', emoji: false };
}

export const escapeMrkdwn = (value: string): string => value.replace(CONTROL, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** An answer to the person alone. */
export const privateAnswer = (text: string) => ({ response_type: 'ephemeral' as const, text: escapeMrkdwn(text) });

/** An answer the whole channel sees (a channel added or removed, A38e). */
export const channelAnswer = (text: string) => ({ response_type: 'in_channel' as const, text: escapeMrkdwn(text) });

/** The same as a private answer, ending in one link to the product. */
export function privateAnswerWithLink(text: string, url: string, label: string) {
    const words = escapeMrkdwn(label).replace(/\|/g, '¦');
    return { response_type: 'ephemeral' as const, text: `${escapeMrkdwn(text)} ${/^https?:\/\/[^\s<>|]+$/.test(url) ? `<${url}|${words}>` : words}` };
}

export interface FormChoice {
    id: string;
    label: string;
}

const option = (choice: FormChoice) => ({ text: plainText(choice.label, 75), value: choice.id });
export const optionList = (choices: readonly FormChoice[]) => ({ options: choices.slice(0, STATIC_CHOICES_MAX).map(option) });

const cut = (value: string, max: number): string => Array.from(value.replace(CONTROL, '')).slice(0, max).join('');

export interface CreateFormInput {
    projects: readonly FormChoice[];
    types: readonly FormChoice[];
    title: string;
    description: string;
    /** Whether the item will link back to a message. */
    linksBack: boolean;
    /** Carried by Slack and returned with the submit. */
    metadata: string;
}

function field(t: WorkspaceTranslator, id: FormField, label: string, element: Record<string, unknown>, optional = false) {
    return { type: 'input', block_id: FORM[id], ...(optional ? { optional } : {}), label: plainText(t(label), 2000), element: { ...element, action_id: FORM[id] } };
}

/** "Create work item": the project, the type, the title and the description. */
export function createForm(t: WorkspaceTranslator, input: CreateFormInput) {
    const placeholder = plainText(t('form.projectPlaceholder'), 150);
    const projects =
        input.projects.length > STATIC_CHOICES_MAX
            ? { type: 'external_select', placeholder, min_query_length: 0 }
            : { type: 'static_select', placeholder, ...optionList(input.projects), ...(input.projects.length === 1 ? { initial_option: option(input.projects[0]) } : {}) };
    const title = cut(input.title, FORM_TITLE_MAX);
    const description = cut(input.description, FORM_DESCRIPTION_MAX);
    return {
        type: 'modal',
        callback_id: CREATE_FORM_ID,
        private_metadata: input.metadata,
        title: plainText(t('form.title'), 24),
        submit: plainText(t('form.submit'), 24),
        close: plainText(t('form.close'), 24),
        blocks: [
            field(t, 'project', 'form.project', projects),
            field(t, 'type', 'form.type', { type: 'static_select', placeholder: plainText(t('form.typePlaceholder'), 150), ...optionList(input.types), initial_option: option(input.types[0]) }),
            field(t, 'title', 'form.titleField', { type: 'plain_text_input', max_length: FORM_TITLE_MAX, ...(title ? { initial_value: title } : {}) }),
            field(t, 'description', 'form.description', { type: 'plain_text_input', multiline: true, max_length: FORM_DESCRIPTION_MAX, ...(description ? { initial_value: description } : {}) }, true),
            { type: 'context', elements: [plainText(t(input.linksBack ? 'form.linksBack' : 'form.asYou'), 2000)] },
        ],
    };
}

const openButton = (t: WorkspaceTranslator, url: string) => ({ type: 'button', action_id: 'open_in_islestone', text: plainText(t('preview.open'), 75), url });

/** What the form becomes once the item exists. */
export function createdView(t: WorkspaceTranslator, item: { key: string; title: string; url: string }) {
    return {
        type: 'modal',
        title: plainText(t('form.createdTitle'), 24),
        close: plainText(t('form.done'), 24),
        blocks: [{ type: 'section', text: plainText(t('answers.created', { key: item.key, title: item.title }), 3000), accessory: openButton(t, item.url) }],
    };
}

export interface PreviewFields {
    key: string;
    title: string;
    stateName: string;
    assigneeName: string | null;
    /** As words, in the workspace's language; null without one. */
    due: string | null;
    projectKey: string;
    url: string;
}

/** One item's preview, and a button to it. */
export function itemPreview(t: WorkspaceTranslator, item: PreviewFields) {
    const line = [
        t('preview.state', { state: item.stateName }),
        item.assigneeName ? t('preview.assignee', { name: item.assigneeName }) : t('preview.unassigned'),
        item.due ? t('preview.due', { date: item.due }) : t('preview.undated'),
        t('preview.project', { key: item.projectKey }),
    ];
    return {
        blocks: [
            { type: 'section', text: plainText(`${item.key} ${item.title}`, 3000), accessory: openButton(t, item.url) },
            { type: 'context', elements: line.map((words) => plainText(words, 200)) },
        ],
    };
}

/**
 * A rule's post to a channel (A38e; its decision 710): the rule's words, then the
 * item's preview, or a button to the page the event is about. `text` is what
 * Slack's own notification shows.
 */
export function channelPost(t: WorkspaceTranslator, post: { words: string; item: PreviewFields | null; pageUrl: string | null }) {
    const words = { type: 'section', text: plainText(post.words, 3000) };
    const page = post.pageUrl ? [{ type: 'actions', elements: [openButton(t, post.pageUrl)] }] : [];
    return { text: escapeMrkdwn(post.words), blocks: [words, ...(post.item ? itemPreview(t, post.item).blocks : page)] };
}
