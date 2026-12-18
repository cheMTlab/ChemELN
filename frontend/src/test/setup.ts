// Node 25+ has its own `localStorage`/`sessionStorage` globals, which are undefined (or throw) unless Node is
// started with --localstorage-file. They hide jsdom's, so code under test that reads `localStorage.getItem`
// crashes. When the global is unusable, put a plain in-memory Storage in its place (fresh for each test file).

class MemoryStorage implements Storage {
  private items = new Map<string, string>()
  get length() {
    return this.items.size
  }
  clear() {
    this.items.clear()
  }
  getItem(key: string) {
    return this.items.has(String(key)) ? this.items.get(String(key))! : null
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null
  }
  removeItem(key: string) {
    this.items.delete(String(key))
  }
  setItem(key: string, value: string) {
    this.items.set(String(key), String(value))
  }
}

function usable(name: 'localStorage' | 'sessionStorage') {
  try {
    const s = (globalThis as Record<string, unknown>)[name] as Storage | undefined
    return !!s && typeof s.getItem === 'function' && typeof s.clear === 'function'
  } catch {
    return false
  }
}

for (const name of ['localStorage', 'sessionStorage'] as const) {
  if (usable(name)) continue
  const storage = new MemoryStorage()
  for (const target of [globalThis, typeof window === 'undefined' ? undefined : window]) {
    if (target) Object.defineProperty(target, name, { configurable: true, get: () => storage })
  }
}
