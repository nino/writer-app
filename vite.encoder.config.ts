import { defineConfig, type Plugin } from 'vite'

/** The encoders come in variants for browsers with and without threads or SIMD.
 * Chromium always has SIMD, and threads would need a cross-origin isolated page. */
const oneVariant: Plugin = {
  name: 'one-variant', enforce: 'pre',
  resolveId(id) {
    if (id === 'wasm-feature-detect') return '\0features'
    if (/avif_enc_mt\.js$|pkg-parallel|\/webp_enc\.js$/.test(id)) return '\0unused'
  },
  load(id) {
    if (id === '\0features') return 'export const threads = async () => false; export const simd = async () => true'
    if (id === '\0unused') return 'export default null'
  },
}

// The worker that encodes pictures, as one file with its WebAssembly inside. The
// main process hands it to the page when the first picture arrives.
export default defineConfig({
  plugins: [oneVariant],
  build: {
    outDir: 'dist-electron', emptyOutDir: false, target: 'es2022',
    lib: { entry: 'src/pictures/worker.ts', formats: ['es'], fileName: () => 'encoder.js' },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
})
