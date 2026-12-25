/** Loads a `.tsx` module through Vite, since the test type check has no JSX. */
import path from 'node:path';
import { createServer } from 'vite';

export async function loadComponentModule<T>(modulePath: string) {
  const server = await createServer({
    root: path.resolve(__dirname, '..', '..'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  return {
    module: (await server.ssrLoadModule(modulePath)) as T,
    close: () => server.close(),
  };
}
