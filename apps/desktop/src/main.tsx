import { createRoot } from 'react-dom/client';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource-variable/geist';
import '@fontsource-variable/geist-mono';
import '@fontsource/pixelify-sans/400.css';
import './styles/app.css';
import './styles/layout.css';
import './styles/review.css';
import './styles/agent-mode.css';
import './editor/monaco';
import { App } from './App';
import { useStore } from './state/store';
import './state/prefs';
import { wireWorkspace } from './state/workspace';
import { wireMenu } from './commands/menu';
import { wireLangs } from './editor/langs';
import { wireLsp } from './editor/lsp';
import { wireEditorContext } from './editor/context';
import { wireOnboardingDefaults } from './onboarding/sample';
import { wireCatchUp } from './learn/catchup';
import { wireDemoOwnership } from './demo/ownership';
import { wireLearn } from './learn/data';
import { wireSettings } from './state/settingsSync';
import { wireNotifications } from './shell/notify';
import { loadRecentLog } from './core/bridge';
import { wireCrashReporting } from './feedback/report';
import { ErrorBoundary } from './feedback/FeedbackDialog';

document.documentElement.dataset.theme = useStore.getState().theme;
// macOS draws the window buttons over our title bar (titleBarStyle Overlay); leave room for them.
if ('__TAURI_INTERNALS__' in window && navigator.userAgent.includes('Mac')) document.documentElement.classList.add('mac-overlay');

wireCrashReporting();
wireWorkspace();
wireMenu();
wireLangs();
wireLsp();
wireEditorContext();
wireOnboardingDefaults();
wireDemoOwnership();
wireLearn();
wireCatchUp();
wireNotifications();
void wireSettings();
void loadRecentLog();

// Dev only: open a project on start (VITE_VEERIA_OPEN=/path pnpm tauri dev).
if (import.meta.env.DEV && import.meta.env.VITE_VEERIA_OPEN && useStore.getState().core) {
  useStore.getState().openProject(import.meta.env.VITE_VEERIA_OPEN).catch(() => {});
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary><App /></ErrorBoundary>,
);
