/**
 * 打包前置：把 server 构建产物与前端静态资源复制到 desktop/build，
 * 供 electron-builder 作为应用内资源打包。
 *
 * 运行前需先执行 `npm run build`（根工作区脚本会先构建 server/frontend/desktop）。
 */

import { cp, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(here, "..");
const projectDir = resolve(desktopDir, "..");
const buildDir = join(desktopDir, "build");

const sources = [
  {
    from: join(projectDir, "server", "dist"),
    to: join(buildDir, "server"),
    label: "server/dist",
  },
  {
    from: join(projectDir, "frontend", "dist"),
    to: join(buildDir, "frontend"),
    label: "frontend/dist",
  },
];

async function ensureDirectory(path, label) {
  try {
    const info = await stat(path);
    if (!info.isDirectory()) {
      throw new Error(`${label} 不是目录`);
    }
  } catch (error) {
    throw new Error(
      `缺少 ${label}，请先在项目根目录执行 npm run build。\n${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function main() {
  for (const source of sources) {
    await ensureDirectory(source.from, source.label);
  }
  await rm(buildDir, { recursive: true, force: true });
  for (const source of sources) {
    await cp(source.from, source.to, { recursive: true });
    console.log(`copied ${source.label} -> ${source.to}`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
