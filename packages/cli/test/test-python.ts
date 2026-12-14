// Use the same interpreter for availability checks and actual script invocations.
export const testPython = process.platform === "win32" ? "python" : "python3";
