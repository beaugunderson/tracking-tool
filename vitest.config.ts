import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    projects: [
      {
        extends: true,
        test: {
          name: 'renderer',
          environment: 'jsdom',
          include: ['src/renderer/src/**/*.test.{ts,tsx}'],
          setupFiles: './src/renderer/src/setupTests.ts',
        },
      },
      {
        // Main process and shared tests run in Node (no jsdom, no renderer setup)
        extends: true,
        resolve: {
          // electron-vite builds the worker; tests run its shard on their own thread
          alias: [
            {
              find: './encounter-worker?nodeWorker',
              replacement: fileURLToPath(
                new URL('./src/main/encounter-worker-in-process.ts', import.meta.url),
              ),
            },
          ],
        },
        test: {
          name: 'node',
          environment: 'node',
          include: ['src/main/**/*.test.ts', 'src/shared/**/*.test.ts'],
        },
      },
    ],
  },
});
