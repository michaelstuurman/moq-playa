/**
 * The page inside another page's frame: `?embed=1` leaves only the picture
 * with its own controls. The header (brand, Settings) and the log below the
 * picture are not shown; the log is still written, and `?pagelog=1` beside
 * `embed=1` shows it again for a diagnosis. Without `embed` the page is as it
 * always was, and `pagelog` means nothing.
 *
 * No `window` access: the page passes `location.search` and puts the classes
 * on its body, where the style sheet of index.html reads them.
 */
export function embedClasses(search: string): string[] {
    const query = new URLSearchParams(search);
    if (query.get('embed') !== '1') return [];
    return query.get('pagelog') === '1' ? ['embed', 'pagelog'] : ['embed'];
}
