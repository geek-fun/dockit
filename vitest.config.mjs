import path from 'node:path';
import vue from '@vitejs/plugin-vue';
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [vue()],
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(import.meta.dirname, 'src') },
      {
        find: /^monaco-editor(\/.*)?$/,
        replacement: path.resolve(
          import.meta.dirname,
          'node_modules/monaco-editor/esm/vs/editor/editor.api.js',
        ),
      },
    ],
  },
  test: {
    environment: 'node',
    // Defaulting to Vitest worker pool; if you hit CI OOMs, set maxWorkers here.
    coverage: {
      provider: 'v8',
      reporter: ['json-summary', 'text', 'html', 'lcov'],
    },
    include: ['**/__tests__/**/*.?([mc])[jt]s?(x)', '**/?(*.)+(spec|test).?([mc])[jt]s?(x)'],
    exclude: [...configDefaults.exclude, '**/?claude/**', '**/dist/**'],
  },
});
