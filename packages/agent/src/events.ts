// Progress events emitted by the test-writing agent. The CLI prints them.

export type AgentEvent =
  | { type: "status"; text: string } // "booting sandbox server", "reading plugin.yml"
  | { type: "thinking"; text: string } // short progress note from the model between tool calls
  | { type: "tool"; name: string; summary: string } // "run_console: eco give alice 100"
  | { type: "tool_result"; name: string; ok: boolean; summary: string }
  | { type: "file"; path: string; content: string } // a test file was written or updated
  | { type: "test_run"; path: string; status: "passed" | "failed" | "errored"; error: string | null }
  | { type: "done"; summary: string; files: string[]; suspectedBugs: string[] }
  | { type: "error"; text: string };
