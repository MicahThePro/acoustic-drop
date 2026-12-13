import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  base: '/acoustic-drop/',
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg'],
      manifest: {
        name: 'Acoustic Drop',
        short_name: 'Acoustic Drop',
        description:
          'Offline-first acoustic text transfer — encode text to sound and decode it back locally.',
        theme_color: '#041018',
        background_color: '#041018',
        display: 'standalone',
        start_url: '/acoustic-drop/',
        icons: [
          {
            src: 'favicon.svg',
            sizes: 'any',
            type: 'image/svg+xml',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,svg,woff,woff2,png,webp}'],
        navigateFallback: '/acoustic-drop/index.html',
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  optimizeDeps: {
    include: ['@breezystack/lamejs'],
  },
  build: {
    target: 'es2022',
  },
})
