import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:5178',
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Vite 的动态导入预加载 helper 必须留在入口侧，否则会被并进 Mermaid 分块导致首屏就加载它。
          if (id.includes('vite/preload-helper')) return 'vendor';
          if (!id.includes('node_modules')) return undefined;
          if (id.includes('marked') || id.includes('dompurify')) return 'markdown';
          // 安全堡垒编辑器（CodeMirror 6 / Lezer）单独成块，不拖累首屏主干。
          if (
            id.includes('/@codemirror/') ||
            id.includes('/@lezer/') ||
            id.includes('/crelt/') ||
            id.includes('/style-mod/') ||
            id.includes('/w3c-keyname/')
          ) {
            return 'editor';
          }
          // Mermaid 体积大且只在文档含流程图时才加载，单独成块按需载入。
          if (
            id.includes('/mermaid/') ||
            id.includes('/@mermaid-js/') ||
            id.includes('/dagre-d3-es/') ||
            id.includes('/cytoscape/') ||
            id.includes('/cytoscape-') ||
            id.includes('/khroma/') ||
            id.includes('/katex/') ||
            id.includes('/elkjs/') ||
            id.includes('/roughjs/') ||
            id.includes('/d3-')
          ) {
            return 'mermaid';
          }
          return 'vendor';
        },
      },
    },
  },
});
