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

createRoot(document.getElementById('root')!).render(
  <App />,
);
