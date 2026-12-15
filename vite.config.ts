import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { agentBridgeVitePlugin } from './src/core/agent/viteAgentBridge';

export default defineConfig({
  plugins: [react(), agentBridgeVitePlugin()],
  build: {
    target: 'es2022',
  },
});
