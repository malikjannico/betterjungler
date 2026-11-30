import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/roboto-flex/standard.css';
import './styles/tokens.css';
import './styles/globals.css';
import { AppErrorBoundary } from './components/ErrorBoundary';
import { HudApp } from './HudApp';

createRoot(document.getElementById('hud-root')!).render(
  <StrictMode>
    <AppErrorBoundary compact>
      <HudApp />
    </AppErrorBoundary>
  </StrictMode>
);
