import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  // ffmpeg.wasm starts its own worker, which the dev server's pre-bundling would break.
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg'] },
  server: {
    port: 5180,
    proxy: { '/api': { target: process.env.API_URL || 'http://localhost:8010' } },
  },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
  test: { environment: 'jsdom', setupFiles: './src/test/setup.js' },
})
