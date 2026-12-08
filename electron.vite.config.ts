import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

export default defineConfig({
  main: {
    build: {
      sourcemap: true,
      // Bundled rather than loaded from node_modules: pnpm's isolated layout leaves its own
      // dependencies (flatbuffers) out of the packaged app.
      externalizeDeps: { exclude: ['apache-arrow'] },
      rollupOptions: { output: { interop: 'auto' } },
    },
  },
  preload: {},
  renderer: {
    plugins: [react()],
  },
});
