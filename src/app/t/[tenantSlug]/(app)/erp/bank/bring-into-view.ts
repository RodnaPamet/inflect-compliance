/**
 * A ref for an answer that appears away from the button that asked for it: a
 * long sheet or form, on a phone above all, would leave it out of sight. It
 * runs once, when the answer is put on the page.
 */
export const bringIntoView = (node: HTMLElement | null): void => {
    node?.scrollIntoView?.({ block: 'nearest' });
};
