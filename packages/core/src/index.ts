// Root barrel — re-exports the channel and task public APIs so callers
// can `import { ... } from "@galact-byte/trellis-core"`. Sub-path
// imports (`@galact-byte/trellis-core/channel`, `/task`) remain the
// recommended form for tree-shake-friendly consumption.

export * from "./channel/index.js";
export * from "./task/index.js";
export { trellisHome } from "./trellis-home.js";
