import React from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
// Self-hosted variable fonts (no font CDN, works offline with the PWA cache).
// Allo is the interface face — an Inter fork (same metrics), so Inter stays as
// the fallback. Typeface credit: https://allo.joshpuckett.me (OFL; see footer)
import 'allo-font';
import '@fontsource-variable/inter';
import './styles.css';
import { installGlobalReporter } from './lib/reporter';

// Errors nobody catches are reported to the tracker when a DSN is configured
// (lib/reporter.ts); before anything runs, so a fault at start-up is heard of.
installGlobalReporter();
// preferences earlier builds saved; nothing reads them now, so they are not left behind
try {
  localStorage.removeItem('storemap.rotate');
  localStorage.removeItem('storemap.engine');
  localStorage.removeItem('storemap.engine.guard');
} catch { /* private mode */ }

// PWA: offline shell + cached map payloads
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => { /* offline features degrade quietly */ });
  });
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <BrowserRouter>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);
