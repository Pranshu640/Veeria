import { createRoot } from 'react-dom/client';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import '@fontsource/pixelify-sans/400.css';
import './styles/app.css';
import './styles/layout.css';
import './styles/review.css';
import './editor/monaco';
import { App } from './App';
import { useStore } from './state/store';

document.documentElement.dataset.theme = useStore.getState().theme;
// macOS draws the window buttons over our title bar (titleBarStyle Overlay); leave room for them.
if ('__TAURI_INTERNALS__' in window && navigator.userAgent.includes('Mac')) document.documentElement.classList.add('mac-overlay');

createRoot(document.getElementById('root')!).render(
  <App />,
);
