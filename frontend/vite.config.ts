import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { VitePWA } from 'vite-plugin-pwa'

// Keep the browser's Host header (changeOrigin: false) so Django sees the same origin as the
// page, just like behind Caddy in production. Otherwise CSRF origin checks reject logins.
const apiTarget = { target: process.env.VITE_API_PROXY ?? 'http://localhost:8000', changeOrigin: false }

export default defineConfig({
  plugins: [
    react(),
    // The phone app: installable via "Add to Home Screen"; it opens on the phone home (/phone).
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'CheMTlab',
        short_name: 'CheMTlab',
        description: 'Open-source ELN and chemical inventory',
        theme_color: '#1c7ed6',
        background_color: '#ffffff',
        display: 'standalone',
        start_url: '/phone',
        scope: '/',
        orientation: 'portrait',
        shortcuts: [
          { name: 'Daily work', short_name: 'Today', url: '/projects/today' },
          { name: 'Scan a bottle', short_name: 'Scan', url: '/stocktake' },
          { name: 'Lab map', short_name: 'Map', url: '/labs' },
        ],
        icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      },
      workbox: {
        // Never cache API responses or auth endpoints in the service worker.
        navigateFallbackDenylist: [/^\/api\//, /^\/_allauth\//, /^\/admin\//],
        // The Ketcher editor (~21 MB, includes the Indigo WASM engine) is loaded on demand, not precached.
        globIgnores: ['**/ketcher-*.js', '**/ketcher-*.css'],
      },
    }),
  ],
  // Ketcher (and some of its dependencies) read Node globals at runtime; browsers have neither.
  define: {
    'process.env': {},
    global: 'globalThis',
  },
  server: {
    port: 5173,
    proxy: {
      '/api': apiTarget,
      '/_allauth': apiTarget,
      '/admin': apiTarget,
      '/static': apiTarget,
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
  },
})
