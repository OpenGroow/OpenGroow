// General hooks toolkit for OpenClaw plugins that run in-process in the Gateway.
// An agent's own plugin (shipped inside its package) imports from here and adds
// its agent-specific hooks; see AGENTS.md.
export { isNodeHostExecCall, type ToolCallLikeEvent } from "./command-match";
export {
  GATEWAY_PATH_BLOCK_REASON,
  handleBeforeToolCall,
  type NodeCommandPolicy,
} from "./gateway-path-guard";
export { runOnNode, shellQuote, type NodesRuntime } from "./node-run";
export { createPluginRuntimeDeps, type PluginRuntimeDeps } from "./plugin-runtime-deps";
