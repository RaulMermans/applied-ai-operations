import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { clearTimeout, setTimeout } from "node:timers";
import { ROOT, SDK_VERSION } from "./sdk-package.mjs";

function run(command, args, cwd, env, expected = 0) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "", stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", reject);
    child.on("close", (code) => code === expected ? resolveRun({ stdout, stderr, code }) :
      reject(new Error(`${command} ${args.join(" ")} exited ${code}\n${(stdout + stderr).slice(-4000)}`)));
  });
}

const sdkDir = join(ROOT, "docs/release/out/sdk");
const studioDir = join(ROOT, "docs/release/out/studio");
if (!existsSync(join(sdkDir, "manifest.json"))) throw new Error("Run pnpm sdk:pack first");
if (!existsSync(join(studioDir, "manifest.json"))) throw new Error("Run pnpm studio:pack first");

const sdkManifest = JSON.parse(readFileSync(join(sdkDir, "manifest.json"), "utf8"));
const studioManifest = JSON.parse(readFileSync(join(studioDir, "manifest.json"), "utf8"));
const tarballs = [
  ...sdkManifest.artifacts.map((item) => join(sdkDir, item.file)),
  ...studioManifest.artifacts.map((item) => join(studioDir, item.file)),
];

const sdkOnly = mkdtempSync(join(tmpdir(), "aao-studio-sdkonly-"));
const withStudio = mkdtempSync(join(tmpdir(), "aao-studio-consumer-"));
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  TMPDIR: process.env.TMPDIR ?? "/tmp",
  npm_config_audit: "false",
  npm_config_fund: "false",
  npm_config_update_notifier: "false",
};

try {
  writeFileSync(join(sdkOnly, "package.json"), JSON.stringify({ name: "sdk-only", private: true, type: "module" }, null, 2));
  const frameworkTar = tarballs.find((file) => file.includes("aao-framework-"));
  await run("npm", ["install", "--ignore-scripts", frameworkTar, ...sdkManifest.artifacts.filter((item) => item.name !== "@aao/framework").map((item) => join(sdkDir, item.file))], sdkOnly, env);
  const missing = await run("npx", ["--no-install", "aao", "studio", "--demo"], sdkOnly, env, 2);
  if (!missing.stderr.includes("AAO_STUDIO_UNAVAILABLE")) throw new Error(`SDK-only install did not fail closed:\n${missing.stderr}`);

  writeFileSync(join(withStudio, "package.json"), JSON.stringify({
    name: "studio-consumer",
    private: true,
    type: "module",
    dependencies: { "@aao/framework": SDK_VERSION, "@aao/control-plane": SDK_VERSION, "@aao/studio": SDK_VERSION },
  }, null, 2));
  await run("npm", ["install", "--ignore-scripts", ...tarballs], withStudio, env);
  const resolved = execFileSync("node", ["-e", "const {createRequire}=require('node:module'); const r=createRequire(process.cwd()+'/package.json'); process.stdout.write(r.resolve('@aao/control-plane/studio')+'\\n'+r.resolve('@aao/studio/package.json'))"], { cwd: withStudio, encoding: "utf8", env });
  if (!resolved.includes("node_modules/@aao/control-plane") || !resolved.includes("node_modules/@aao/studio")) {
    throw new Error(`Independent resolution failed:\n${resolved}`);
  }
  if (resolved.includes(ROOT)) throw new Error(`Consumer resolved into the monorepo:\n${resolved}`);

  const child = spawn("npx", ["--no-install", "aao", "studio", "--demo", "--port", "4011"], {
    cwd: withStudio,
    env: { ...env, AAO_CONTROL_PLANE_PORT: "4011" },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  let stdout = "";
  let stderr = "";
  let started = false;
  await new Promise((resolveReady, reject) => {
    const timer = setTimeout(() => reject(new Error(`Studio did not start\n${stdout}\n${stderr}`)), 20_000);
    const onData = (chunk, stream) => {
      if (stream === "out") stdout += chunk;
      else stderr += chunk;
      if (!started && stdout.includes("Open http://127.0.0.1:4011/studio")) {
        started = true;
        clearTimeout(timer);
        resolveReady();
      }
    };
    child.stdout.on("data", (chunk) => onData(chunk, "out"));
    child.stderr.on("data", (chunk) => onData(chunk, "err"));
    child.on("error", reject);
    child.on("exit", (code) => {
      if (started) return;
      clearTimeout(timer);
      reject(new Error(`Studio exited ${code}\n${stdout}\n${stderr}`));
    });
  });
  const page = await new Promise((resolve, reject) => {
    const req = httpRequest("http://127.0.0.1:4011/studio", (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode ?? 0, body }));
    });
    req.on("error", reject);
    req.end();
  });
  if (page.status !== 200 || !page.body.includes("root")) throw new Error(`Studio assets not served (${page.status})`);
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  await Promise.race([
    new Promise((resolveClose) => child.once("exit", resolveClose)),
    new Promise((resolveKill) => {
      const timer = setTimeout(() => {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
        resolveKill();
      }, 5_000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolveKill();
      });
    }),
  ]);
  process.stdout.write("AAO_STUDIO_INDEPENDENT_INSTALL_VERIFIED\n");
  process.stdout.write(`consumer=${withStudio}\n`);
} finally {
  rmSync(sdkOnly, { recursive: true, force: true });
  rmSync(withStudio, { recursive: true, force: true });
}
