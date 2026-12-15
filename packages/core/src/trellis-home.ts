import os from "node:os";
import path from "node:path";

/** Global data only; project discovery must still use the local .trellis. */
export function trellisHome(): string {
  const home = process.env.TRELLIS_HOME?.trim();
  if (!home) return path.join(os.homedir(), ".trellis");
  // A drive-relative root on Windows would follow the caller's current drive.
  if (
    !path.isAbsolute(home) ||
    (process.platform === "win32" && path.parse(home).root.length < 3)
  ) {
    throw new Error("TRELLIS_HOME must be an absolute path");
  }
  return path.resolve(home);
}
