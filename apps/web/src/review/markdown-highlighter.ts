import type {HighlighterCore, LanguageInput} from "shiki/core";

/**
 * A finite, lazily loaded grammar set. Each grammar is its own chunk and is
 * fetched only when a document contains a fence in that language. The
 * JavaScript regular-expression engine avoids Shiki's WebAssembly payload.
 */
const grammars = {
  css: () => import("shiki/langs/css.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  dockerfile: () => import("shiki/langs/dockerfile.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  java: () => import("shiki/langs/java.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsonc: () => import("shiki/langs/jsonc.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  shellscript: () => import("shiki/langs/shellscript.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  toml: () => import("shiki/langs/toml.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  xml: () => import("shiki/langs/xml.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
} satisfies Record<string, LanguageInput>;

/** A grammar this preview can highlight. */
export type GrammarName = keyof typeof grammars;

function isGrammarName(name: string): name is GrammarName {
  return Object.hasOwn(grammars, name);
}

const aliases: ReadonlyMap<string, GrammarName> = new Map([
  ["bash", "shellscript"], ["cjs", "javascript"], ["docker", "dockerfile"],
  ["golang", "go"], ["js", "javascript"], ["md", "markdown"],
  ["mjs", "javascript"], ["mts", "typescript"], ["patch", "diff"],
  ["py", "python"], ["rs", "rust"], ["sh", "shellscript"],
  ["shell", "shellscript"], ["svg", "xml"], ["ts", "typescript"],
  ["yml", "yaml"], ["zsh", "shellscript"],
]);

/** The canonical grammar for a fence info string, or null when unsupported. */
export function supportedLanguage(info: string): GrammarName | null {
  const name = info.trim().split(/\s/u, 1)[0]?.toLowerCase() ?? "";
  return aliases.get(name) ?? (isGrammarName(name) ? name : null);
}

let highlighter: Promise<HighlighterCore> | undefined;

async function createHighlighter(): Promise<HighlighterCore> {
  const [core, engine, light, dark] = await Promise.all([
    import("shiki/core"),
    import("shiki/engine/javascript"),
    import("shiki/themes/github-light.mjs"),
    import("shiki/themes/github-dark.mjs"),
  ]);
  return core.createHighlighterCore({
    engine: engine.createJavaScriptRegexEngine(),
    langs: [],
    themes: [light.default, dark.default],
  });
}

/**
 * Highlight one block with both Review themes at once. Colors are emitted as
 * `--shiki-light` and `--shiki-dark` custom properties, so the document
 * switches theme with CSS alone and never re-renders.
 */
export async function highlightCode(text: string, language: GrammarName): Promise<string> {
  const grammar = grammars[language];
  highlighter ??= createHighlighter();
  const instance = await highlighter;
  await instance.loadLanguage(grammar);
  return instance.codeToHtml(text, {
    defaultColor: false,
    lang: language,
    themes: {dark: "github-dark", light: "github-light"},
  });
}
