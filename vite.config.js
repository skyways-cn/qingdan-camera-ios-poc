import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath, URL } from 'node:url'

export default defineConfig({
  plugins: [vue()],
  // acad-ts（DWG 解析）内部按类名（constructor.name）查找 DXF 元数据，
  // 压缩时必须保留类名，否则会报 “xxx is not a DXF subclass”
  esbuild: {
    keepNames: true
  },
  base: './',
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  build: {
    target: 'es2017',
    outDir: 'dist',
    chunkSizeWarningLimit: 2500
  }
})
