// @env node
import { resolve } from 'node:path'
import vue from '@vitejs/plugin-vue'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'

export default defineConfig({
  main: {
    plugins: [
      externalizeDepsPlugin(),
    ],
    build: {
      lib: {
        entry: resolve(__dirname, 'desktop/main/index.ts'),
      },
    },
  },
  preload: {
    plugins: [
      externalizeDepsPlugin(),
    ],
    build: {
      lib: {
        entry: resolve(__dirname, 'desktop/preload/index.ts'),
      },
    },
  },
  renderer: {
    root: resolve(__dirname, 'desktop/renderer'),
    plugins: [
      vue(),
    ],
    build: {
      rollupOptions: {
        input: resolve(__dirname, 'desktop/renderer/index.html'),
      },
    },
  },
})
