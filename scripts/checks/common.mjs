import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const git = (...args) =>
  execFileSync("git", args, {
    windowsHide: true,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  }).trimEnd();
export const stateDir = () =>
  path.resolve(git("rev-parse", "--git-path", "trellis-checks"));
export function save(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(data));
    fs.renameSync(temp, file);
  } catch (error) {
    try {
      fs.unlinkSync(temp);
    } catch {
      // ignore cleanup error
    }
    throw error;
  }
}
export function read(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
export function cleanEnv() {
  const env = { ...process.env };
  for (const key of git("rev-parse", "--local-env-vars").split(/\r?\n/))
    delete env[key];
  return env;
}
// Git for Windows 提供 sh；参数作为位置参数传递，不拼接文件名到命令字符串。
export const pnpmArgs = (args) => ["-c", 'exec pnpm "$@"', "pnpm", ...args];
