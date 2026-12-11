import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

export default defineConfig({
  base: '/',
  plugins: [vue()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/uploads': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/exports': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/video': { target: 'http://127.0.0.1:8787', changeOrigin: false },
      '/renders': { target: 'http://127.0.0.1:8787', changeOrigin: false },
    },
  },
  build: {
    outDir: '../public',
    emptyOutDir: true,
    sourcemap: false,
  },
});
