/**
 * An inline script of the page's head: a script of the app that did not arrive is
 * taken out of the page.
 *
 * Before webpack asks for a chunk it looks for a script tag with the file's address,
 * and waits for the one it finds. A tag that failed before webpack looked says nothing
 * any more, so webpack gives up after its limit of two minutes, and until then the page
 * takes no tap. With the tag gone webpack asks for the file itself, at once.
 *
 * The scripts that are in the page from the start can fail so early: Next's own, and
 * the texts' (`TextsScript`), which is the largest of them. `error` does not bubble up
 * from a script, so the listener takes it on its way down.
 */
export const DROP_FAILED_SCRIPTS = `addEventListener('error',function(e){var s=e.target;if(s&&s.tagName==='SCRIPT'&&s.src.indexOf('/_next/static/')>0)s.remove();},true);`;
