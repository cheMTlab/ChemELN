/** App-wide hooks into the lab assistant and the quick finder (plain DOM events). */

export function askAssistant(question: string) {
  window.dispatchEvent(new CustomEvent('ct-ask-assistant', { detail: { question } }))
}

export function openFinder(opts: { q?: string; draw?: boolean } = {}) {
  window.dispatchEvent(new CustomEvent('ct-open-palette', { detail: opts }))
}

const QUESTION_START = /^(what|which|who|where|when|why|how|do|does|did|is|are|can|could|should|would|will|have|has|list|show|find|summari[sz]e|explain|compare|estimate|calculate|suggest|tell|give)\b/i

/** Natural-language questions go to the assistant rather than to the search. */
export function looksLikeQuestion(text: string): boolean {
  const t = text.trim()
  if (t.length < 6) return false
  return t.endsWith('?') || (QUESTION_START.test(t) && t.split(/\s+/).length >= 3)
}
