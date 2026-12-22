import { builtinModules } from 'module'
import { defineConfig } from 'vite'

// The main process and the preload script. Preload scripts in a sandboxed
// window have to be CommonJS, so both are built that way.
export default defineConfig({
  build: {
    outDir: 'dist-electron',
    target: 'node22',
    minify: false,
    lib: { entry: { main: 'electron/main.ts', preload: 'electron/preload.ts' }, formats: ['cjs'], fileName: (_f, name) => `${name}.cjs` },
    rollupOptions: { external: ['electron', ...builtinModules, ...builtinModules.map(m => `node:${m}`)] },
  },
})
