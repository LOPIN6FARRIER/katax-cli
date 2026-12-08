import { readProjectTemplate } from "./resource/project-files.js";

/**
 * Infrastructure modules generated into src/infra/. Each one creates its
 * client (pg Pool, node-redis, socket.io, node-cron, http.Server) and
 * registers it with katax.register(), so katax-service-manager closes it on
 * shutdown and reports it in /api/health without owning the connection.
 */
export const INFRA_NAMES = ["http", "postgres", "redis", "cron", "socket"] as const;
export type InfraName = (typeof INFRA_NAMES)[number];

export interface InfraSpec {
  /** Path relative to src/ */
  file: string;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  /** How to wire it in src/index.ts (printed by `katax add infra`) */
  wiring: string[];
}

export const INFRA_SPECS: Record<InfraName, InfraSpec> = {
  http: {
    file: "infra/http.ts",
    dependencies: {},
    devDependencies: {},
    wiring: [
      "import { createServer } from 'http';",
      "import { listen } from './infra/http.js';",
      "// last, after the other resources:",
      "const server = await listen(createServer(app), PORT);",
    ],
  },
  postgres: {
    file: "infra/postgres.ts",
    dependencies: { pg: "^8.13.1" },
    devDependencies: { "@types/pg": "^8.11.10" },
    wiring: [
      "import { connectPostgres } from './infra/postgres.js';",
      "// after katax.init():",
      "await connectPostgres(); // replaces await katax.database({ type: 'postgresql', ... })",
    ],
  },
  redis: {
    file: "infra/redis.ts",
    dependencies: { redis: "^4.7.0" },
    devDependencies: {},
    wiring: [
      "import { connectRedis } from './infra/redis.js';",
      "// after katax.init():",
      "const redis = await connectRedis(); // replaces await katax.database({ type: 'redis', ... })",
    ],
  },
  cron: {
    file: "infra/cron.ts",
    dependencies: { "node-cron": "^4.2.1" },
    devDependencies: {},
    wiring: [
      "import { schedule } from './infra/cron.js';",
      "// after connectRedis() (the lock uses it):",
      "schedule({ name: 'cleanup', schedule: '0 3 * * *', task: cleanup }); // replaces katax.cron({...})",
    ],
  },
  socket: {
    file: "infra/socket.ts",
    dependencies: { "socket.io": "^4.8.1" },
    devDependencies: {},
    wiring: [
      "import { createSocketServer } from './infra/socket.js';",
      "// after listen() (same port) or with its own port:",
      "const io = createSocketServer(server); // or createSocketServer(3001); replaces katax.socket({...})",
    ],
  },
};

export interface InfraFlags {
  /** src/infra/redis.ts exists: cron.ts takes a Redis lock per job */
  redis: boolean;
}

/**
 * Keeps or drops the blocks between `// @katax:if <flag>` (or `!<flag>`)
 * and `// @katax:endif` lines. Marker lines are always removed.
 */
export function renderTemplate(content: string, flags: Record<string, boolean>): string {
  const out: string[] = [];
  const stack: boolean[] = [];
  for (const line of content.split("\n")) {
    const open = line.match(/^\s*\/\/ @katax:if (!?)(\w+)\s*$/);
    if (open) {
      const value = Boolean(flags[open[2]!]);
      stack.push(open[1] === "!" ? !value : value);
      continue;
    }
    if (/^\s*\/\/ @katax:endif\s*$/.test(line)) {
      if (stack.length === 0) throw new Error("Unbalanced // @katax:endif in template");
      stack.pop();
      continue;
    }
    if (stack.every(Boolean)) out.push(line);
  }
  if (stack.length > 0) throw new Error("Unclosed // @katax:if in template");
  return out.join("\n");
}

export function renderInfraFile(name: InfraName, flags: InfraFlags): string {
  return renderTemplate(readProjectTemplate(INFRA_SPECS[name].file), { ...flags });
}
