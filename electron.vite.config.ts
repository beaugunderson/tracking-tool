import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

export default defineConfig({
  main: {
    build: {
      sourcemap: true,
      rollupOptions: { output: { interop: 'auto' } },
    },
  },
  preload: {},
  renderer: {
    plugins: [react()],
  },
});
