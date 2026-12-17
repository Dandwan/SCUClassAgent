/**
 * 打包前置：把 server 构建产物与前端静态资源复制到 desktop/build，
 * 供 electron-builder 作为应用内资源打包。
 *
 * 运行前需先执行 `npm run build`（根工作区脚本会先构建 server/frontend/desktop）。
 */

import { cp, mkdir, readdir, rm, stat } from "node:fs/promises";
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

/**
 * 复制安装包内置评价库 zip。
 *
 * 优先 `BUILTIN_RATINGS_ZIP`；否则查找项目根下的
 * `others/teacher-rating/data/xiaoyuanhelp/scu-teacher-ratings-*.zip` 取最新。
 * 评价数据不进入仓库，只进入构建产物 `build/ratings/`。
 */
async function copyBuiltinRatings() {
  let source = (process.env.BUILTIN_RATINGS_ZIP ?? "").trim();
  if (!source) {
    const ratingsDir = resolve(
      projectDir,
      "others",
      "teacher-rating",
      "data",
      "xiaoyuanhelp",
    );
    try {
      const names = (await readdir(ratingsDir))
        .filter((name) => /^scu-teacher-ratings-.*\.zip$/u.test(name))
        .sort();
      if (names.length > 0) {
        source = join(ratingsDir, names[names.length - 1]);
      }
    } catch {
      // 目录不存在时按“无内置库”处理。
    }
  }
  if (!source) {
    console.warn(
      "未找到内置评价库 zip（BUILTIN_RATINGS_ZIP 或 others/teacher-rating/data/xiaoyuanhelp），安装包将不含内置评价库。",
    );
    return;
  }
  try {
    const info = await stat(source);
    if (!info.isFile()) {
      throw new Error("不是文件");
    }
  } catch (error) {
    console.warn(
      `内置评价库 zip 不可用（${source}）：${error instanceof Error ? error.message : String(error)}；安装包将不含内置评价库。`,
    );
    return;
  }
  const targetDir = join(buildDir, "ratings");
  await mkdir(targetDir, { recursive: true });
  await cp(source, join(targetDir, "builtin-ratings.zip"));
  console.log(`copied builtin ratings -> ${join(targetDir, "builtin-ratings.zip")}`);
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
  await copyBuiltinRatings();
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
