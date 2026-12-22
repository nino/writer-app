import { defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

// The whole app is built into one HTML file, fonts included, so it can be
// opened from disk or hosted anywhere.
export default defineConfig({
  base: './',
  plugins: [viteSingleFile()],
  build: { target: 'es2022', assetsInlineLimit: 10_000_000 },
})
