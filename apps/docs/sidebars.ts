import type { SidebarsConfig } from "@docusaurus/plugin-content-docs";

const sidebars: SidebarsConfig = {
  guides: [
    "intro",
    "getting-started",
    {
      type: "category",
      label: "Writing tests",
      collapsed: false,
      items: ["guides/yaml-tests", "guides/typescript-tests", "guides/players", "guides/assertions", "guides/events-and-logs", "guides/timing", "guides/isolation-and-retries"],
    },
    {
      type: "category",
      label: "Checks and gameplay",
      collapsed: false,
      items: ["guides/hud", "guides/time-control", "guides/screenshots-and-video", "guides/bots-that-play", "guides/bedrock-players"],
    },
    {
      type: "category",
      label: "Finding bugs",
      collapsed: false,
      items: ["guides/fuzzing", "guides/soak-tests", "guides/restarts-and-upgrades", "guides/compatibility-suites", "guides/performance"],
    },
    {
      type: "category",
      label: "Your setup",
      collapsed: false,
      items: ["config/versions", "config/dependencies", "config/services", "config/networks", "guides/whole-server", "config/lockfile"],
    },
    {
      type: "category",
      label: "Workflow",
      collapsed: false,
      items: ["guides/watch-mode", "guides/recording-tests", "guides/reports-and-ci", "agent"],
    },
    "troubleshooting",
  ],
  examples: [
    "examples/index",
    "examples/shop-plugin",
    "examples/vanilla-matrix",
    "examples/network",
    "examples/network-bungee",
    "examples/shop-mysql",
    "examples/hud-probe",
    "examples/isolation",
    "examples/leaky-plugin",
    "examples/bedrock",
    "examples/imported-server",
  ],
  reference: ["reference/steps", "config/hopper-yml", "reference/cli", "reference/typescript-api", "reference/results"],
  internals: ["internals/architecture", "internals/harness-protocol", "internals/contributing"],
};

export default sidebars;
