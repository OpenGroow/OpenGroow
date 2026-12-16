import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

it("uses extensionless relative imports for TypeScript so Turbopack can resolve them", () => {
  const files = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "*.ts", "*.tsx", "*.mts", "*.cts"],
    { encoding: "utf8" },
  ).split("\0");
  const violations: string[] = [];
  for (const file of files) {
    if (!file || file.endsWith(".d.ts") || !existsSync(file)) continue;
    const source = readFileSync(file, "utf8");
    if (!source.includes(".js")) continue;
    for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
      if (!/^\.\.?\/.*\.js$/.test(fileName)) continue;
      const target = resolve(dirname(file), fileName.slice(0, -3));
      if (existsSync(target + ".js")) continue;
      if ([".ts", ".tsx", ".d.ts"].some((extension) => existsSync(target + extension))) {
        violations.push(`${file} imports ${fileName}`);
      }
    }
  }
  expect(violations).toEqual([]);
});
