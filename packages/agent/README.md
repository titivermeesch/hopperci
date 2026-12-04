# @hopperci/agent

Agents for [Hopper](https://titivermeesch.github.io/hopperci), on the Claude API. They need `ANTHROPIC_API_KEY`.

- `runAgent({ projectDir, goal })` explores a plugin on a live sandbox server, writes YAML tests, runs them and
  reports suspected bugs. Pass `diff` (a unified diff) to test what a change adds or modifies.
- `triageRun({ result, cellKey, testName, serverLog, ... })` explains a failing test: plugin bug, test bug, flaky,
  environment or unknown, with the evidence and, where it can, a corrected file.
- `cliTriage(argv)` is the `hopper triage` command: newest run in `.hopper/runs`, first failing test.

```ts
import { runAgent } from "@hopperci/agent";

const out = await runAgent({ projectDir: ".", goal: "cover /pay, including invalid amounts" });
console.log(out.files.map((f) => f.path), out.suspectedBugs);
```

The CLI uses this package for `hopper generate`, but most people use it through the CLI.
