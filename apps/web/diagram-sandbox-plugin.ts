import path from "node:path";

import {build} from "esbuild";
import type {Plugin, ResolvedConfig} from "vite";

const virtualModule = "virtual:markdown-diagram-sandbox";
const resolvedModule = "\0" + virtualModule;
const entryName = "markdown-diagram-sandbox";

/**
 * The Mermaid renderer runs only inside an opaque, network-denied frame. It is
 * bundled separately from Review so that no application chunk is shared with
 * it, and emitted under one directory whose files the server marks as
 * CORS-readable: an opaque frame can then load it as ES modules, which lets
 * Mermaid fetch only the diagram types a document actually uses.
 */
const markdownDiagramDirectory = "assets/markdown-diagram";
const developmentDirectory = "@markdown-diagram";

interface CompiledSandbox {
  readonly entry: string;
  readonly files: ReadonlyMap<string, string>;
}

export function diagramSandboxPlugin(): Plugin {
  let command: ResolvedConfig["command"] = "build";
  let compiled: Promise<CompiledSandbox> | undefined;
  const compile = (): Promise<CompiledSandbox> => {
    compiled ??= build({
      bundle: true,
      chunkNames: "chunk-[hash]",
      entryNames: "[name]-[hash]",
      entryPoints: {
        [entryName]: new URL("./src/review/diagram-sandbox.ts", import.meta.url).pathname,
      },
      format: "esm",
      legalComments: "none",
      minify: true,
      outdir: "/markdown-diagram",
      platform: "browser",
      splitting: true,
      target: "es2022",
      write: false,
    }).then((result) => {
      const files = new Map<string, string>();
      let entry: string | undefined;
      for (const file of result.outputFiles) {
        const name = path.basename(file.path);
        files.set(name, file.text);
        if (name.startsWith(`${entryName}-`)) entry = name;
      }
      if (entry === undefined) throw new Error("The diagram renderer produced no entry module.");
      return {entry, files};
    });
    return compiled;
  };
  return {
    name: "markdown-diagram-sandbox",
    configResolved(config) {
      command = config.command;
    },
    resolveId(id) {
      return id === virtualModule ? resolvedModule : null;
    },
    async load(id) {
      if (id !== resolvedModule) return null;
      const sandbox = await compile();
      const directory = command === "build" ? markdownDiagramDirectory : developmentDirectory;
      if (command === "build") {
        for (const [name, source] of sandbox.files) {
          this.emitFile({fileName: `${markdownDiagramDirectory}/${name}`, source, type: "asset"});
        }
      }
      return `export default ${JSON.stringify(`/${directory}/${sandbox.entry}`)};`;
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = request.url?.split("?", 1)[0] ?? "";
        const prefix = `/${developmentDirectory}/`;
        if (!pathname.startsWith(prefix)) {
          next();
          return;
        }
        void (async () => {
          let source: string | undefined;
          try {
            source = (await compile()).files.get(pathname.slice(prefix.length));
          } catch (error) {
            next(error);
            return;
          }
          if (source === undefined) {
            next();
            return;
          }
          response.setHeader("Access-Control-Allow-Origin", "*");
          response.setHeader("Content-Type", "text/javascript; charset=utf-8");
          response.setHeader("Cache-Control", "no-store");
          response.end(source);
        })();
      });
    },
  };
}
