import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import {
  renderApp,
  renderEcosystem,
  renderEnv,
  renderIndex,
  renderPackageJson,
  renderRoutes,
  scaffoldProject,
  staticFiles,
} from "../src/generators/project/scaffold.ts";
import { getTemplatesDir } from "../src/utils/file-utils.ts";
import { isValidProjectName } from "../src/commands/init.ts";
import type { ProjectConfig } from "../src/types/index.ts";

const base: ProjectConfig = {
  name: "my-api",
  description: "Test API",
  port: 3000,
  database: "postgresql",
  dbConfig: { host: "localhost", port: "5432", user: "postgres", password: "secret", database: "my_api" },
  useRedis: false,
  authentication: "jwt",
  useWebSocket: false,
  useSeparateSocketPort: false,
  useCron: false,
  socketPort: 3001,
  useRegistry: false,
  registryMode: "none",
  useLifecycleHooks: false,
  listRoutes: true,
  packageManager: "pnpm",
  ignoreInstallScripts: false,
  createNpmrcForIgnoreScripts: false,
  initGit: false,
};

describe("katax init scaffold", () => {
  it("every static template exists", () => {
    const all = staticFiles({ ...base, useRedis: true });
    for (const file of all) {
      expect(fs.existsSync(path.join(getTemplatesDir(), "project", "src", file)), file).toBe(true);
    }
  });

  it("pins current katax versions and bcryptjs 3, only the needed peers", () => {
    const pkg = JSON.parse(renderPackageJson(base));
    expect(pkg.dependencies["katax-core"]).toBe("^1.6.7");
    expect(pkg.dependencies["katax-service-manager"]).toBe("^0.7.0");
    expect(pkg.dependencies.bcryptjs).toMatch(/^\^3/);
    expect(pkg.dependencies.pg).toBeDefined();
    expect(pkg.dependencies["swagger-ui-express"]).toBeDefined();
    expect(pkg.dependencies.redis).toBeUndefined();
    expect(pkg.dependencies.ioredis).toBeUndefined();

    const none = JSON.parse(renderPackageJson({ ...base, database: "none", authentication: "none", useRedis: true }));
    expect(none.dependencies.pg).toBeUndefined();
    expect(none.dependencies.jsonwebtoken).toBeUndefined();
    expect(none.dependencies.redis).toBeDefined();
    expect(none.dependencies["node-cron"]).toBeUndefined();

    const cron = JSON.parse(renderPackageJson({ ...base, useCron: true }));
    expect(cron.dependencies["node-cron"]).toBeDefined();
    expect(cron.devDependencies["@types/pg"]).toBeDefined();
  });

  it(".env has real secrets, .env.example only placeholders", () => {
    const real = renderEnv(base, true);
    const example = renderEnv(base, false);
    expect(real).toMatch(/JWT_SECRET=[0-9a-f]{128}/);
    expect(real).toContain("DB_PASSWORD=secret");
    expect(example).toContain("JWT_SECRET=change-me");
    expect(example).toContain("DB_PASSWORD=your_password");
    expect(example).not.toContain("secret\n");
  });

  it("index.ts loads .env first, connects the infra modules and registers the HTTP server last", () => {
    const index = renderIndex(base);
    expect(index.split("\n").find((l) => l.startsWith("import"))).toBe("import 'dotenv/config';");
    expect(index).not.toContain("katax.database(");
    expect(index).not.toContain("katax.socket(");
    expect(index).toContain("await connectPostgres();");
    expect(index).not.toContain("connectRedis");
    expect(index).toContain("shutdownTimeoutMs: 10_000");
    expect(index).toContain("printStartupRoutes(app, 'my-api'");
    expect(renderIndex({ ...base, listRoutes: false })).not.toContain("printStartupRoutes");
    // http is registered after every other resource, so it closes first
    expect(index.indexOf("await connectPostgres();")).toBeLessThan(index.indexOf("await listen("));

    const ws = renderIndex({ ...base, useWebSocket: true, useRedis: true, useCron: true });
    expect(ws).toContain("await connectRedis();");
    expect(ws).toContain("registerJobs();");
    expect(ws.indexOf("await connectRedis();")).toBeLessThan(ws.indexOf("registerJobs();"));
    // same port: attached after listen() so sockets close before the HTTP server drains
    expect(ws.indexOf("await listen(")).toBeLessThan(ws.indexOf("createSocketServer(server)"));

    const separate = renderIndex({ ...base, useWebSocket: true, useSeparateSocketPort: true, socketPort: 3101 });
    expect(separate).toContain("createSocketServer(3101);");
    expect(separate).not.toContain("createSocketServer(server)");

    const hooks = renderIndex({ ...base, useRegistry: true, registryMode: "url", useLifecycleHooks: true });
    expect(hooks).toMatch(/prettyPrint: katax\.isDev\n {6}\},\n {6}shutdownTimeoutMs: 10_000,\n {6}registry: \{/);
    expect(hooks).toMatch(/\n {6}\},\n {6}hooks: \{/);
  });

  it("writes only the chosen infra modules, cron with a Redis lock only when Redis exists", () => {
    const paths = (config: ProjectConfig) =>
      scaffoldProject("/p", config).files.map((f) => path.relative("/p", f.path).replace(/\\/g, "/"));

    expect(paths(base)).toEqual(expect.arrayContaining(["src/infra/http.ts", "src/infra/postgres.ts"]));
    expect(paths(base)).not.toContain("src/infra/redis.ts");
    expect(paths(base)).not.toContain("src/jobs.ts");

    const withCron = (useRedis: boolean) =>
      scaffoldProject("/p", { ...base, useCron: true, useRedis }).files.find((f) =>
        f.path.endsWith(path.join("infra", "cron.ts")),
      )!.content;
    expect(withCron(true)).toContain("import { getRedis } from './redis.js';");
    expect(withCron(true)).not.toContain("@katax:");
    expect(withCron(false)).not.toContain("getRedis");
    expect(withCron(false)).not.toContain("randomUUID");
    expect(paths({ ...base, useCron: true })).toContain("src/jobs.ts");
  });

  it("ecosystem gives katax time to shut down", () => {
    expect(renderEcosystem(base)).toContain("kill_timeout: 12000");
  });

  it("app.ts mounts docs, the API router, 404 and the error middleware in order", () => {
    const app = renderApp(base);
    const order = ["import './shared/async-errors.js';", "mountApiDocs(app", "app.use('/api', router);", "notFoundHandler", "app.use(errorMiddleware);"];
    const positions = order.map((s) => app.lastIndexOf(s));
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(app).toContain("app.set('trust proxy', 1);");
  });

  it("routes.ts: requireAuth only with JWT", () => {
    expect(renderRoutes(base)).toContain("router.use(requireAuth);");
    expect(renderRoutes({ ...base, authentication: "none" })).not.toContain("requireAuth");
  });

  it("no swagger file generation, no hello example, no database/connection.ts", () => {
    const files = scaffoldProject("/p", base).files.map((f) => f.path);
    expect(files.some((f) => /openapi\.json|swagger|hello|connection\.ts/.test(f))).toBe(false);
  });

  it("validates project names", () => {
    expect(isValidProjectName("my-api_2")).toBe(true);
    expect(isValidProjectName("../x")).toBe(false);
    expect(isValidProjectName("a b")).toBe(false);
  });
});
