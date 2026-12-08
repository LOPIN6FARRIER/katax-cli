import { once } from 'events';
import type { Server } from 'http';
import { katax } from 'katax-service-manager';

/**
 * Starts the HTTP server and registers it with katax. Call it after every
 * other resource is connected: resources close last-registered-first, so the
 * server stops taking requests before the pools those requests use close.
 */
export async function listen(server: Server, port: number): Promise<Server> {
  const closed = once(server, 'close');
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => {
      server.off('error', reject);
      resolve();
    });
  });
  katax.register('http', {
    close: () => closeHttpServer(server, closed),
    timeoutMs: 10_000,
  });
  return server;
}

/**
 * Stops accepting connections, drops idle keep-alive sockets, waits up to
 * `graceMs` for in-flight requests and then closes whatever is left.
 */
export async function closeHttpServer(
  server: Server,
  closed: Promise<unknown> = once(server, 'close'),
  graceMs = 5000
): Promise<void> {
  if (server.listening) server.close();
  server.closeIdleConnections();
  let timer: NodeJS.Timeout | undefined;
  const grace = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, graceMs);
  });
  await Promise.race([closed, grace]);
  clearTimeout(timer);
  server.closeAllConnections();
}
