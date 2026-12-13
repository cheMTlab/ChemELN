/** App-wide hook into the quick finder (a plain DOM event). */

export function openFinder(opts: { q?: string; draw?: boolean } = {}) {
  window.dispatchEvent(new CustomEvent('ct-open-palette', { detail: opts }))
}
