import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  // VITE_RELEASE, VITE_BUILD_ID, VITE_SOURCEMAPS and VITE_SENTRY_DSN: from
  // the shell or a .env file, alike
  const env = loadEnv(mode, process.cwd(), 'VITE_');

  // Stamped into every build. A public store map is asked for under it (see
  // api.publicStore): the offline service worker saves a map under its address,
  // so without the stamp a visit with no signal after a deploy would fall back
  // to the previous build's map — another layout, other shelf ids.
  //
  // A build that names its stamp (npm run deploy in worker/, and CI, pass the
  // commit as VITE_BUILD_ID) makes the very same files as any other build of
  // that commit. Identical code means identical layouts, which is all the
  // stamp protects — so this is what lets the source maps CI uploaded for the
  // commit fit the deploy. Without a name it is the build time, as it always was.
  const BUILD_ID = env.VITE_BUILD_ID || String(Date.now());

  return defineConfig({
    plugins: [react()],
    define: {
      __BUILD_ID__: JSON.stringify(BUILD_ID),
      // the commit this build came from: the error tracker's "release" (lib/reporter.ts)
      __RELEASE__: JSON.stringify(env.VITE_RELEASE || 'dev'),
    },
    server: {
      port: 5173,
      // the code the page shares with the Worker is kept at the repo's root
      // (shared/), outside this package: a dev server may only serve from
      // inside the package unless it is told otherwise
      fs: { allow: ['..'] },
      proxy: {
        '/api': 'http://localhost:8787',
        '/uploads': 'http://localhost:8787',
        // demo product photos, served from the database
        '/media': 'http://localhost:8787',
      },
    },
    // @jsquash/avif — the upload pipeline's AVIF encoder (lib/avifEncode.ts) —
    // needs two things from Vite. In a dev server it must be served without
    // pre-bundling: it fetches its wasm from beside its own code, which
    // pre-bundling moves elsewhere. In a build its worker — the multi-thread
    // build, which only a cross-origin-isolated page ever starts — must be
    // emitted as an ES module, and that takes the "es" worker format. Nothing
    // else in the app bundles a worker.
    optimizeDeps: { exclude: ['@jsquash/avif'] },
    worker: { format: 'es' },
    // Source maps only for a build that asks (VITE_SOURCEMAPS: npm run deploy
    // in worker/, and CI's "Source maps" step), which uploads them. They carry
    // the source, so every other build — a plain `npm run build`, the Worker's
    // test harness, a direct `wrangler deploy` — emits none: there is no map
    // to forget to delete. "hidden": written beside the scripts, with no
    // script pointing at them.
    build: { sourcemap: env.VITE_SOURCEMAPS ? 'hidden' : false, chunkSizeWarningLimit: 900 },
  });
});
