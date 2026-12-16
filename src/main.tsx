import '@fontsource/dotgothic16/400.css';
import '@fontsource/jetbrains-mono/latin-400.css';
import '@fontsource/jetbrains-mono/latin-700.css';
import { createRoot } from 'react-dom/client';
import { LabController } from './app/LabController';
import { App } from './ui/App';
import { LabContext } from './ui/context';
import './ui/app.css';

const lab = new LabController();
document.documentElement.lang = lab.state.prefs.lang;
// E2Eと手元の検証用。状態を読むための入口で、ゲーム進行には関与しない
Object.assign(window, { __lab: lab });

createRoot(document.getElementById('root')!).render(
  <LabContext value={lab}>
    <App />
  </LabContext>,
);
