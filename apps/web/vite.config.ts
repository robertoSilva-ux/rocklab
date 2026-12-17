import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { alphaTab } from '@coderline/alphatab-vite';

export default defineConfig({
  // alphaTab copia fontes Bravura/soundfont para /font/ e /soundfont/ e configura workers (F3.2)
  plugins: [react(), alphaTab()],
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://127.0.0.1:5174', changeOrigin: true },
    },
  },
});
