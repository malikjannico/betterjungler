import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/roboto-flex/standard.css';
import { AppErrorBoundary } from './components/ErrorBoundary';
import { App } from './App';
import './styles/tokens.css';
import './styles/globals.css';
import './styles/m3-expressive.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>
);
