import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { BUILD } from './build-info.mjs';

// Tauri expects a fixed port and no clearing of the terminal.
export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: { port: 1420, strictPort: true, host: '127.0.0.1' },
  envPrefix: ['VITE_', 'TAURI_'],
  define: { __VEERIA_BUILD__: JSON.stringify(BUILD) },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
});
