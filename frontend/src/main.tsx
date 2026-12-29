import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-sans-condensed/latin-400.css';
import '@fontsource/ibm-plex-sans-condensed/latin-500.css';
import '@fontsource/ibm-plex-sans-condensed/latin-600.css';
import './index.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { SettingsProvider } from './lib/settings';
import { Exporters } from './pages/Exporters';
import { Noc } from './pages/Noc';
import { Flows } from './pages/Flows';
import { Overview } from './pages/Overview';
import { Platforms } from './pages/Platforms';

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  navigator.serviceWorker.register('/sw.js').catch((e: unknown) => console.warn('Service worker gagal didaftarkan', e));
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <SettingsProvider>
      <BrowserRouter>
        <Routes>
          <Route path="noc" element={<Noc />} />
          <Route element={<Layout />}>
            <Route index element={<Overview />} />
            <Route path="platforms" element={<Platforms />} />
            <Route path="flows" element={<Flows />} />
            <Route path="exporters" element={<Exporters />} />
            <Route path="*" element={<p className="py-12 text-center">Halaman ini tidak ada. <Link className="link" to="/">Buka Overview</Link></p>} />
          </Route>
        </Routes>
      </BrowserRouter>
    </SettingsProvider>
  </StrictMode>,
);
