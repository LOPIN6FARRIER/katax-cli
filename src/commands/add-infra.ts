import fs from "fs";
import path from "path";
import { INFRA_NAMES, INFRA_SPECS, renderInfraFile, type InfraName } from "../generators/infra.js";
import { readProjectTemplate, type PlannedFile } from "../generators/resource/project-files.js";
import { error, gray, info, success, title, warning } from "../utils/logger.js";

export interface AddInfraOptions {
  dryRun?: boolean;
  force?: boolean;
}

export interface InfraPlan {
  files: PlannedFile[];
  skipped: string[];
  warnings: string[];
  missingDependencies: string[];
  missingDevDependencies: string[];
}

export function parseInfraNames(names: string[]): InfraName[] {
  if (names.length === 0) {
    throw new Error(`Name at least one module: ${INFRA_NAMES.join(", ")}`);
  }
  const unknown = names.filter((n) => !(INFRA_NAMES as readonly string[]).includes(n));
  if (unknown.length > 0) {
    throw new Error(`Unknown infra module(s): ${unknown.join(", ")}. Available: ${INFRA_NAMES.join(", ")}`);
  }
  return [...new Set(names as InfraName[])];
}

/** major.minor of a semver range like "^0.6.2" (null when it can't be read). */
function minorOf(range: string | undefined): [number, number] | null {
  const match = range?.match(/(\d+)\.(\d+)/);
  return match ? [Number(match[1]), Number(match[2])] : null;
}

/**
 * Plans src/infra/<name>.ts for each module. Existing files are left alone
 * unless `force`. Adding `postgres` also rewrites src/shared/db.ts when it
 * still goes through the deprecated katax.db() (same db()/withTransaction
 * API, so repositories don't change).
 */
export function planInfra(cwd: string, names: InfraName[], force = false): InfraPlan {
  const plan: InfraPlan = { files: [], skipped: [], warnings: [], missingDependencies: [], missingDevDependencies: [] };
  const src = (relative: string) => path.join(cwd, "src", relative);
  const redis = names.includes("redis") || fs.existsSync(src(INFRA_SPECS.redis.file));

  for (const name of names) {
    const target = src(INFRA_SPECS[name].file);
    const exists = fs.existsSync(target);
    if (exists && !force) {
      plan.skipped.push(`src/${INFRA_SPECS[name].file} already exists (use --force to overwrite)`);
      continue;
    }
    plan.files.push({ path: target, content: renderInfraFile(name, { redis }), action: exists ? "overwrite" : "create" });
  }

  if (names.includes("postgres")) {
    const dbFile = src("shared/db.ts");
    const current = fs.existsSync(dbFile) ? fs.readFileSync(dbFile, "utf-8") : null;
    if (current === null || current.includes("katax.db(")) {
      plan.files.push({
        path: dbFile,
        content: readProjectTemplate("shared/db.ts"),
        action: current === null ? "create" : "overwrite",
      });
    }
  }

  if (names.includes("socket") && !fs.existsSync(src("config/cors.config.ts"))) {
    plan.files.push({ path: src("config/cors.config.ts"), content: readProjectTemplate("config/cors.config.ts"), action: "create" });
  }

  if (names.includes("cron") && !redis) {
    plan.warnings.push(
      "cron.ts was generated without a Redis lock: run the API as a single PM2 instance, " +
        "or `katax add infra redis` and then `katax add infra cron --force`.",
    );
  }

  const pkgFile = path.join(cwd, "package.json");
  const pkg = fs.existsSync(pkgFile) ? JSON.parse(fs.readFileSync(pkgFile, "utf-8")) : {};
  const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) } as Record<string, string>;
  for (const name of names) {
    for (const dep of Object.keys(INFRA_SPECS[name].dependencies)) {
      if (!deps[dep] && !plan.missingDependencies.includes(dep)) plan.missingDependencies.push(dep);
    }
    for (const dep of Object.keys(INFRA_SPECS[name].devDependencies)) {
      if (!deps[dep] && !plan.missingDevDependencies.includes(dep)) plan.missingDevDependencies.push(dep);
    }
  }

  const ksm = minorOf(deps["katax-service-manager"]);
  if (!ksm || (ksm[0] === 0 && ksm[1] < 7)) {
    plan.missingDependencies.push("katax-service-manager@^0.7.0");
    plan.warnings.push("The infra modules use katax.register(), added in katax-service-manager 0.7.0.");
  }

  return plan;
}

export async function addInfraCommand(names: string[], options: AddInfraOptions = {}): Promise<void> {
  const cwd = process.cwd();
  try {
    if (!fs.existsSync(path.join(cwd, "package.json"))) {
      throw new Error("No package.json here. Run this command from your project root.");
    }
    const modules = parseInfraNames(names);
    title(`🧱 katax add infra ${modules.join(" ")}`);

    const plan = planInfra(cwd, modules, Boolean(options.force));
    const rel = (file: string) => path.relative(cwd, file).split(path.sep).join("/");

    console.log("");
    for (const file of plan.files) {
      gray(`  ${(file.action === "create" ? "CREATE" : "OVERWRITE").padEnd(9)} ${rel(file.path)}`);
    }
    for (const skipped of plan.skipped) gray(`  SKIP      ${skipped}`);

    if (options.dryRun) {
      console.log("");
      info("Dry run: nothing was written.");
      for (const w of plan.warnings) warning(w);
      return;
    }

    for (const file of plan.files) {
      fs.mkdirSync(path.dirname(file.path), { recursive: true });
      fs.writeFileSync(file.path, file.content, "utf-8");
    }

    console.log("");
    success("Infra modules written");
    for (const w of plan.warnings) warning(w);

    if (plan.missingDependencies.length > 0 || plan.missingDevDependencies.length > 0) {
      warning("Install:");
      if (plan.missingDependencies.length > 0) gray(`  npm install ${plan.missingDependencies.join(" ")}`);
      if (plan.missingDevDependencies.length > 0) gray(`  npm install -D ${plan.missingDevDependencies.join(" ")}`);
    }

    console.log("");
    info("Wire them in src/index.ts (each one registers itself with katax):");
    for (const name of modules) {
      for (const line of INFRA_SPECS[name].wiring) gray(`  ${line}`);
      console.log("");
    }
    info("Order: init() → postgres/redis → cron → listen() (http) → socket on the same port.");
    gray("  Resources close last-registered-first, so the HTTP server stops before the pools.");
    console.log("");
  } catch (e) {
    error(e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  }
}
