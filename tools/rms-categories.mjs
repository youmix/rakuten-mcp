#!/usr/bin/env node
/**
 * 楽天 RMS の店舗カテゴリーツリーを標準出力（またはファイル）へ出力するCLI。
 *
 * 使い方:
 *   RMS_SERVICE_SECRET=... RMS_LICENSE_KEY=... node tools/rms-categories.mjs
 *   RMS_SERVICE_SECRET=... RMS_LICENSE_KEY=... node tools/rms-categories.mjs --json
 *   RMS_SERVICE_SECRET=... RMS_LICENSE_KEY=... node tools/rms-categories.mjs --json --output categories.json
 *
 * オプション:
 *   --json                 階層を保ったJSONで出力
 *   --output <path>        標準出力ではなくファイルへ保存
 *   --category-set-id <id> カテゴリセットID（既定: 0）
 *   --help                 この説明を表示
 */

import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fetchRmsCategoryTree } from "../src/rms-categories.ts";

const HELP = `使い方:
  RMS_SERVICE_SECRET=... RMS_LICENSE_KEY=... node tools/rms-categories.mjs [--json] [--output <path>] [--category-set-id <id>]

  --json                 階層を保ったJSONで出力
  --output <path>        標準出力ではなくファイルへ保存
  --category-set-id <id> カテゴリセットID（既定: 0）
  --help                 この説明を表示`;

function parseArgs(argv) {
  const options = { json: false, output: null, categorySetId: "0", help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--json") options.json = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--output" || arg === "--category-set-id") {
      const value = argv[++i];
      if (!value || value.startsWith("--")) throw new Error(`${arg} の値を指定してください`);
      if (arg === "--output") options.output = value;
      else options.categorySetId = value;
    } else throw new Error(`不明なオプション: ${arg}`);
  }
  return options;
}

function textTree(categories) {
  const lines = [];
  const visit = (nodes, depth) => {
    for (const category of nodes) {
      lines.push(`${"  ".repeat(depth)}- ${category.title} [${category.categoryId}]${category.display ? "" : "（非表示）"}`);
      visit(category.children, depth + 1);
    }
  };
  visit(categories, 0);
  return lines.length ? lines.join("\n") + "\n" : "カテゴリーはありません。\n";
}

function countCategories(categories) {
  return categories.reduce((sum, category) => sum + 1 + countCategories(category.children), 0);
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(HELP);
    process.exit(0);
  }

  const categories = await fetchRmsCategoryTree(process.env, options.categorySetId);
  const output = options.json ? JSON.stringify(categories, null, 2) + "\n" : textTree(categories);
  if (options.output) {
    const path = resolve(options.output);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, output, "utf8");
    console.log(`出力: ${path}（${countCategories(categories)}カテゴリー）`);
  } else {
    process.stdout.write(output);
  }
} catch (error) {
  console.error(`エラー: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
