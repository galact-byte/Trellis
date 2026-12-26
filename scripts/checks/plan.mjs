const docs = new Set([
  "README.md",
  "CONTRIBUTING.md",
  "CONTRIBUTING_CN.md",
  "CHANGELOG.md",
]);
export const manifests = [
  "packages/cli/package.json",
  "packages/core/package.json",
];

export function requireNotes(changelog, version) {
  const entries = changelog
    .split(/^## /m)
    .slice(1)
    .filter((entry) => entry.split(/[（\r\n]/, 1)[0] === version);
  if (
    entries.length !== 1 ||
    !entries[0].split("\n").slice(1).join("\n").trim()
  ) {
    throw Error(`缺少 ${version} 版本说明或标题重复`);
  }
}

export function riskOf(output) {
  const level =
    /^(?:Risk level: |风险等级：)(LOW|MEDIUM|HIGH|CRITICAL)\s*$/im.exec(output);
  const risk = level?.[1].toUpperCase() ?? "UNKNOWN";
  // 不完整的低风险结论不能缩小覆盖，但保留已知的中高风险信号。
  if (
    risk === "LOW" &&
    /PARTIAL RESULT:|LISTING CAPPED:|结果不完整：|列表已截断：/i.test(output)
  )
    return "UNKNOWN";
  return risk;
}

export function plan(files, risk = "UNKNOWN") {
  const tests = { cli: [], core: [] };
  const related = { cli: [], core: [] };
  const modules = new Set();
  let full = ["HIGH", "CRITICAL"].includes(risk);
  const python = [];
  const lint = [];
  for (const file of files) {
    if (docs.has(file)) continue;
    const match = /^packages\/(cli|core)\/(.+)$/.exec(file);
    if (match) modules.add(match[1]);
    if (file.endsWith(".py")) python.push(file);
    if (match && /^test\/.+\.test\.ts$/.test(match[2])) {
      tests[match[1]].push(match[2]);
      if (risk !== "LOW") full = true;
    } else if (
      file.includes("/templates/") ||
      file.startsWith(".trellis/") ||
      file.includes("/hooks/")
    ) {
      full = true;
      tests.cli.push(
        file.endsWith(".py")
          ? "test/regression-scripts.test.ts"
          : "test/templates/workflow-consistency.test.ts",
      );
      if (file.includes("hook"))
        tests.cli.push(
          "test/templates/shared-hooks.test.ts",
          "test/regression-hook-compat.test.ts",
        );
    } else if (match && /^src\/.+\.ts$/.test(match[2])) {
      const [, pkg, source] = match;
      related[pkg].push(source);
      if (pkg === "core") lint.push(source);
      if (source.startsWith("src/configurators/")) {
        tests.cli.push("test/regression-platforms.test.ts");
        full = true;
      }
      if (risk !== "LOW" || pkg === "core") full = true;
    } else {
      full = true;
    }
  }
  if (modules.size > 1) full = true;
  if (risk === "MEDIUM" && modules.has("cli"))
    tests.cli.push("test/regression-platforms.test.ts");
  if (["HIGH", "CRITICAL"].includes(risk))
    tests.cli.push(
      "test/regression-manifests.test.ts",
      "test/regression-platforms.test.ts",
    );
  for (const pkg of ["cli", "core"]) tests[pkg] = [...new Set(tests[pkg])];
  return { tests, related, python, lint, full };
}
