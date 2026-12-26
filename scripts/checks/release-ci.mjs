import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { requireNotes } from "./plan.mjs";

const repo = "galact-byte/Trellis";
const base = `repos/${repo}`;
const macName = "platform-hooks (macos-latest)";
const required = ["build", "platform-hooks (windows-latest)", macName];
const noRunner =
  "The job was not acquired by Runner of type hosted even after multiple attempts";

export function gate(run, jobs, annotations) {
  if (
    run.status !== "completed" ||
    jobs.length !== required.length ||
    required.some((name) => !jobs.some((j) => j.name === name)) ||
    jobs.some(
      (j) =>
        j.head_sha !== run.head_sha ||
        j.run_id !== run.id ||
        j.status !== "completed",
    )
  ) {
    throw Error("CI 作业缺失、未完成或提交不匹配");
  }
  if (
    jobs.every((j) => j.conclusion === "success") &&
    run.conclusion === "success"
  )
    return "passed";
  const mac = jobs.find((j) => j.name === macName);
  const queued = Date.parse(mac.completed_at) - Date.parse(mac.created_at);
  if (
    ["failure", "cancelled"].includes(run.conclusion) &&
    jobs.every((j) => j === mac || j.conclusion === "success") &&
    mac.conclusion === "cancelled" &&
    mac.runner_id === 0 &&
    mac.runner_name === "" &&
    Array.isArray(mac.steps) &&
    mac.steps.length === 0 &&
    queued >= 900000 &&
    annotations.some((a) => a.message === noRunner)
  )
    return "mac-skipped";
  throw Error(
    `CI 未通过：${jobs.map((j) => `${j.name}=${j.conclusion}`).join(", ")}`,
  );
}

function api(route) {
  return JSON.parse(
    execFileSync("gh", ["api", route], {
      encoding: "utf8",
      windowsHide: true,
      timeout: 30000,
      maxBuffer: 8 * 1024 * 1024,
    }),
  );
}
export function checkCI(sha, branch, request = api) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw Error("无效 SHA");
  const { workflow_runs: runs } = request(
    `${base}/actions/workflows/ci.yml/runs?head_sha=${sha}&per_page=100`,
  );
  const run = runs.find(
    (r) =>
      r.head_sha === sha &&
      r.head_repository?.full_name === repo &&
      (branch
        ? r.head_branch === branch
        : r.head_branch && r.head_branch !== "main") &&
      (r.event === "workflow_dispatch" ||
        (r.event === "push" && r.head_branch === "main")),
  );
  if (!run || run.status !== "completed")
    throw Error(
      `没有已完成的目标 CI：${sha}。请检查分支上的 ci.yml 运行或手动触发该工作流。`,
    );
  const { jobs, total_count: total } = request(
    `${base}/actions/runs/${run.id}/jobs?filter=all&per_page=100`,
  );
  if (
    jobs.length !== total ||
    !Number.isInteger(run.run_attempt) ||
    !jobs.some((job) => job.run_attempt === run.run_attempt)
  )
    throw Error("作业清单不完整");
  // 只补跑一个平台时，其余平台的有效记录仍来自上一尝试。
  const latest = new Map();
  for (const job of jobs) {
    if (
      !Number.isInteger(job.run_attempt) ||
      job.run_attempt < 1 ||
      job.run_attempt > run.run_attempt
    )
      throw Error("无效 CI 尝试");
    const prev = latest.get(job.name);
    if (prev?.run_attempt === job.run_attempt) throw Error("平台作业重复");
    if (!prev || prev.run_attempt < job.run_attempt) latest.set(job.name, job);
  }
  const mac = latest.get(macName);
  let annotations = [];
  if (mac?.conclusion === "cancelled") {
    const prefix = `https://api.github.com/${base}/check-runs/`;
    if (!mac.check_run_url?.startsWith(prefix))
      throw Error("缺少 macOS 检查记录");
    const id = mac.check_run_url.slice(prefix.length);
    if (!/^\d+$/.test(id)) throw Error("无效检查 ID");
    annotations = request(`${base}/check-runs/${id}/annotations`);
  }
  const result = gate(run, [...latest.values()], annotations);
  if (result === "mac-skipped")
    console.warn(
      `macOS 等待至少 15 分钟未获机器，跳过（未验证）。可补跑：gh run rerun ${run.id} --job ${mac.id} -R ${repo}`,
    );
  return result;
}

export function pushVerifiedTag(cwd, version, branch, verify = checkCI) {
  const git = (...args) =>
    execFileSync("git", args, {
      cwd,
      windowsHide: true,
      encoding: "utf8",
    }).trim();
  const sha = git("rev-parse", "HEAD");
  const ref = `refs/heads/${branch}`;
  const tag = `v${version}`;
  const ensureTip = () => {
    if (
      git("ls-remote", "--refs", "origin", ref) !== `${sha}\t${ref}` ||
      git("rev-parse", "HEAD") !== sha
    )
      throw Error("远端分支与当前提交不一致，请重新核对版本");
  };
  ensureTip();
  if (
    !/^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?$/.test(version) ||
    ["core", "cli"].some(
      (pkg) =>
        JSON.parse(git("show", `${sha}:packages/${pkg}/package.json`))
          .version !== version,
    )
  )
    throw Error("提交版本不一致");
  requireNotes(git("show", `${sha}:CHANGELOG.md`), version);
  if (!["passed", "mac-skipped"].includes(verify(sha, branch)))
    throw Error("缺少有效的 CI 结果");
  ensureTip();
  if (git("tag", "--list", tag)) {
    if (git("rev-parse", `refs/tags/${tag}^{commit}`) !== sha)
      throw Error("同名标签已指向其他提交");
  } else git("tag", tag, sha);
  git(
    "push",
    "--no-follow-tags",
    "origin",
    `refs/tags/${tag}:refs/tags/${tag}`,
  );
}

if (
  process.argv[1] &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
) {
  const sha = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const version = JSON.parse(
    execFileSync("git", ["show", "HEAD:packages/cli/package.json"], {
      encoding: "utf8",
    }),
  ).version;
  requireNotes(
    execFileSync("git", ["show", "HEAD:CHANGELOG.md"], { encoding: "utf8" }),
    version,
  );
  checkCI(sha, /-(alpha|beta|rc)\./.test(version) ? null : "main");
}
