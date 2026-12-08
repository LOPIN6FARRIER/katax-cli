import type { Server as HttpServer } from 'http';
import { Server } from 'socket.io';
import { katax } from 'katax-service-manager';
import { corsOptions } from '../config/cors.config.js';

let io: Server | null = null;

/**
 * Creates the Socket.IO server and registers it with katax.
 * - Same port as Express: pass the http.Server, after listen() so the
 *   sockets close before the HTTP server drains its requests.
 * - Own port: pass the port number.
 *
 * Add authentication with io.use((socket, next) => ...) before accepting
 * events from clients.
 */
export function createSocketServer(target: HttpServer | number): Server {
  if (io) return io;

  const server = new Server({ cors: corsOptions });
  if (typeof target === 'number') server.listen(target);
  else server.attach(target);

  katax.register('socket', {
    close: () => server.close(),
  });

  io = server;
  katax.logger.info({
    message:
      typeof target === 'number'
        ? `Socket.IO listening on port ${target}`
        : 'Socket.IO attached to the HTTP server',
  });
  return server;
}

/** The server created by createSocketServer(). */
export function getIo(): Server {
  if (!io) {
    throw new Error('Socket.IO is not created: call createSocketServer() at startup');
  }
  return io;
}
