/**
 * How the PM module's item text looks, being written and being read alike
 * (Islestone module A12d; Islestone's `page-editor.css`, same licensor, its
 * item-text part as utilities on the design tokens).
 */
export const ITEM_TEXT_CLASS = [
    'break-words text-sm text-content-default',
    '[&_p+p]:mt-2 [&_ul]:my-1 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:my-1 [&_ol]:list-decimal [&_ol]:pl-5',
    // The editor's h1 to h3, as the `Heading` primitive draws them where the text is shown (h4 to h6 there).
    '[&_:is(h1,h2,h3,h4,h5,h6)]:mt-2 [&_:is(h1,h2,h3)]:font-semibold [&_:is(h1,h2)]:text-content-emphasis [&_h1]:text-lg [&_h3]:text-content-muted',
    '[&_blockquote]:my-1 [&_blockquote]:border-l-2 [&_blockquote]:border-border-subtle [&_blockquote]:pl-3 [&_blockquote]:text-content-muted',
    '[&_code]:rounded [&_code]:bg-bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-xs',
    '[&_pre]:my-1 [&_pre]:whitespace-pre-wrap [&_pre]:rounded-md [&_pre]:bg-bg-muted [&_pre]:p-2',
    '[&_hr]:my-2 [&_hr]:border-border-subtle [&_a]:text-content-info [&_a]:underline',
].join(' ');

/** A person a text mentions, or the agent a comment asked. */
export const PERSON_CHIP_CLASS = 'rounded bg-bg-muted px-1 text-content-info';
