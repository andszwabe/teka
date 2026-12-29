declare const __TEKA_VERSION__: string;
document.title = `TEKA v${__TEKA_VERSION__}`;

import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { loadAndApplyInterfaceScale } from '../shared/interface-scale';
import { loadTheme, THEME_DEFAULT, type Theme } from '../shared/theme';
import './styles/globals.css';

function renderApp(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App initialTheme={theme} />
      </ErrorBoundary>
    </React.StrictMode>,
  );
}

// D-145: apply the saved Interface scale and theme before the first paint, so the window never flashes
// and then jumps. If a read fails, mount at the default rather than leave a blank window.
void Promise.all([
  loadTheme(window.teka).catch(() => THEME_DEFAULT),
  loadAndApplyInterfaceScale(window.teka).catch(() => undefined),
]).then(([theme]) => renderApp(theme));
