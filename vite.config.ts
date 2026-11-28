import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths: the build must work from any folder (YouTube Playables, other portals).
  base: './',
  server: { port: 5180, strictPort: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 2000 },
});
