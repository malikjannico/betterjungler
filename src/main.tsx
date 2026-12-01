import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/roboto-flex/standard.css';
import { AppErrorBoundary } from './components/ErrorBoundary';
import { App } from './App';
import { applyAppearancePreferencesToDocument } from './domain/hudModel';
import type { UserSettings } from './types/coaching';
import './styles/tokens.css';
import './styles/globals.css';
import './styles/m3-expressive.css';

try {
  const raw = localStorage.getItem('betterjungler_settings');
  if (raw) {
    const parsed = JSON.parse(raw) as Partial<UserSettings>;
    applyAppearancePreferencesToDocument({
      theme: parsed.theme,
      colorblindMode: parsed.colorblindMode,
      textScalePct: parsed.textScalePct,
    });
  }
} catch {
  // Ignore invalid localStorage settings during initial paint
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>
);
