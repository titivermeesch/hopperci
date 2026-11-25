import { themes as prismThemes } from "prism-react-renderer";
import type { Config } from "@docusaurus/types";
import type * as Preset from "@docusaurus/preset-classic";

const config: Config = {
  title: "Hopper docs",
  tagline: "End-to-end tests for Minecraft plugins",
  favicon: "img/favicon.svg",
  url: "https://titivermeesch.github.io",
  baseUrl: "/hopperci/",
  organizationName: "titivermeesch",
  projectName: "hopperci",
  trailingSlash: true,
  onBrokenLinks: "throw",
  markdown: { hooks: { onBrokenMarkdownLinks: "throw" } },
  i18n: { defaultLocale: "en", locales: ["en"] },
  headTags: [
    { tagName: "link", attributes: { rel: "preconnect", href: "https://fonts.googleapis.com" } },
    { tagName: "link", attributes: { rel: "preconnect", href: "https://fonts.gstatic.com", crossorigin: "anonymous" } },
    {
      tagName: "link",
      attributes: {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600&family=JetBrains+Mono:wght@400;500&family=Pixelify+Sans:wght@500;700&display=swap",
      },
    },
  ],
  presets: [
    [
      "classic",
      {
        docs: { routeBasePath: "/", sidebarPath: "./sidebars.ts" },
        blog: false,
        theme: { customCss: "./src/css/custom.css" },
      } satisfies Preset.Options,
    ],
  ],
  themeConfig: {
    colorMode: { defaultMode: "dark", respectPrefersColorScheme: true },
    navbar: {
      title: "hopper",
      logo: { alt: "Hopper", src: "img/logo.svg" },
      items: [
        { type: "docSidebar", sidebarId: "guides", position: "left", label: "Guides" },
        { type: "docSidebar", sidebarId: "examples", position: "left", label: "Examples" },
        { type: "docSidebar", sidebarId: "reference", position: "left", label: "Reference" },
        { type: "docSidebar", sidebarId: "internals", position: "left", label: "Internals" },
      ],
    },
    footer: {
      style: "dark",
      copyright: "Hopper. Not affiliated with Mojang or Microsoft.",
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.vsDark,
      additionalLanguages: ["bash", "yaml", "java", "json"],
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
