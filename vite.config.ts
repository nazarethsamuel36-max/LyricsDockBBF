import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      workbox: {
        maximumFileSizeToCacheInBytes: 10 * 1024 * 1024,
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}', 'exports/*.json'],
        navigateFallbackDenylist: [/^\/api\//, /^\/ws$/],
      },
    }),
  ],
  server: {
    host: '0.0.0.0',
    port: 5173,
    open: true,
  },
})
