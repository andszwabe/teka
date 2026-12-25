declare const __TEKA_VERSION__: string;
document.title = `TEKA v${__TEKA_VERSION__}`;

import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { loadAndApplyInterfaceScale } from '../shared/interface-scale';
import './styles/globals.css';

function renderApp(): void {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </React.StrictMode>,
  );
}

// D-145: apply the saved Interface scale before the first paint, so the window never flashes at
// 100% and then jumps. If the read fails, mount at the default rather than leave a blank window.
void loadAndApplyInterfaceScale(window.teka)
  .catch(() => undefined)
  .finally(renderApp);
