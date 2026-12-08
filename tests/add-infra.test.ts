import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseInfraNames, planInfra } from "../src/commands/add-infra.ts";
import { renderTemplate } from "../src/generators/infra.ts";

let cwd: string;

function write(relative: string, content: string): void {
  const file = path.join(cwd, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

const rel = (file: string) => path.relative(cwd, file).split(path.sep).join("/");

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "katax-infra-"));
  write("package.json", JSON.stringify({ dependencies: { "katax-service-manager": "^0.6.2", pg: "^8.13.1" } }));
});

afterEach(() => {
  fs.rmSync(cwd, { recursive: true, force: true });
});

describe("katax add infra", () => {
  it("rejects unknown modules and dedupes", () => {
    expect(() => parseInfraNames(["mongo"])).toThrow(/Unknown infra module/);
    expect(() => parseInfraNames([])).toThrow(/at least one/);
    expect(parseInfraNames(["redis", "redis", "cron"])).toEqual(["redis", "cron"]);
  });

  it("plans the files, the missing deps and the service-manager upgrade", () => {
    const plan = planInfra(cwd, ["postgres", "redis", "cron"]);

    expect(plan.files.map((f) => rel(f.path))).toEqual([
      "src/infra/postgres.ts",
      "src/infra/redis.ts",
      "src/infra/cron.ts",
      "src/shared/db.ts",
    ]);
    expect(plan.missingDependencies).toEqual(["redis", "node-cron", "katax-service-manager@^0.7.0"]);
    expect(plan.missingDevDependencies).toEqual(["@types/pg"]);
    // redis is being added in the same call: cron gets the lock
    expect(plan.files.find((f) => f.path.endsWith("cron.ts"))!.content).toContain("getRedis");
  });

  it("migrates a db.ts that still uses katax.db(), keeps a custom one", () => {
    write("src/shared/db.ts", "export const db = () => katax.db('main');\n");
    expect(planInfra(cwd, ["postgres"]).files.map((f) => rel(f.path))).toContain("src/shared/db.ts");

    write("src/shared/db.ts", "export const db = () => myPool;\n");
    expect(planInfra(cwd, ["postgres"]).files.map((f) => rel(f.path))).not.toContain("src/shared/db.ts");
  });

  it("never overwrites an existing module without --force", () => {
    write("src/infra/redis.ts", "// mine\n");
    const plan = planInfra(cwd, ["redis"]);
    expect(plan.files).toEqual([]);
    expect(plan.skipped[0]).toMatch(/already exists/);
    expect(planInfra(cwd, ["redis"], true).files[0]!.action).toBe("overwrite");
  });

  it("cron without Redis: no lock and a warning", () => {
    const plan = planInfra(cwd, ["cron"]);
    expect(plan.files[0]!.content).not.toContain("getRedis");
    expect(plan.warnings.join("\n")).toMatch(/single PM2 instance/);
  });
});

describe("renderTemplate", () => {
  const tpl = ["a", "// @katax:if redis", "b", "// @katax:endif", "// @katax:if !redis", "c", "// @katax:endif", "d"].join("\n");

  it("keeps the matching blocks and drops the markers", () => {
    expect(renderTemplate(tpl, { redis: true })).toBe("a\nb\nd");
    expect(renderTemplate(tpl, { redis: false })).toBe("a\nc\nd");
  });

  it("fails on unbalanced markers", () => {
    expect(() => renderTemplate("// @katax:if redis\nx", {})).toThrow(/Unclosed/);
    expect(() => renderTemplate("x\n// @katax:endif", {})).toThrow(/Unbalanced/);
  });
});
