import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installGlobalAgentApi, startBrowserAgentBridge } from './core/agent';
import { useFlowStore } from './core/store';
import { initializeFlowPersistence } from './core/store/persistence';
import { initTheme } from './core/store/theme';
import { deepLearningExtension } from './extensions/deep-learning';
import './index.css';

initTheme();
initializeFlowPersistence(useFlowStore);
useFlowStore.getState().registerExtension(deepLearningExtension);

const agentApi = installGlobalAgentApi();
startBrowserAgentBridge(agentApi);

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
