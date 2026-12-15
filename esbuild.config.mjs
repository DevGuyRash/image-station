import esbuild from "esbuild";
import process from "node:process";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";

const production = process.argv[2] === "production";

const notices = ["./LICENSE", "./THIRD-PARTY-NOTICES.txt"]
	.map((file) => readFileSync(new URL(file, import.meta.url), "utf8").trim())
	.join("\n\n");
if (notices.includes("*/")) throw new Error("License notices cannot contain a block-comment terminator");

/** Codec binaries ship gzipped inside main.js, because a plugin install only downloads three files. */
const gzippedWasm = {
	name: "gzipped-wasm",
	setup(build) {
		build.onLoad({ filter: /\.wasm$/ }, ({ path }) => ({
			contents: gzipSync(readFileSync(path), { level: 9 }),
			loader: "binary",
		}));
	},
};

/** `import source from "worker:./file"` bundles that file and returns its code as text for a Blob worker. */
const inlineWorker = {
	name: "inline-worker",
	setup(build) {
		build.onResolve({ filter: /^worker:/ }, async ({ path, resolveDir }) => {
			const found = await build.resolve(path.slice("worker:".length), { resolveDir, kind: "import-statement" });
			return found.errors.length ? found : { path: found.path, namespace: "worker" };
		});
		build.onLoad({ filter: /.*/, namespace: "worker" }, async ({ path }) => {
			const result = await esbuild.build({
				...shared,
				entryPoints: [path],
				format: "iife",
				write: false,
				metafile: true,
				plugins: [gzippedWasm],
				define: { ...shared.define, process: "undefined" },
				// Emscripten includes unreachable server-only branches.
				alias: { fs: "./src/engine/empty.ts", path: "./src/engine/empty.ts", crypto: "./src/engine/empty.ts" },
			});
			return {
				contents: result.outputFiles[0].text,
				loader: "text",
				watchFiles: Object.keys(result.metafile.inputs).filter((file) => !file.startsWith("<")),
			};
		});
	},
};

const shared = {
	bundle: true,
	target: "es2022",
	platform: "browser",
	logLevel: "info",
	treeShaking: true,
	minify: production,
	define: { "import.meta.url": JSON.stringify("file:///image-station") },
};

const options = {
	...shared,
	banner: { js: `/*!\nImage Station: generated bundle, do not edit.\n\n${notices}\n*/` },
	entryPoints: ["src/main.ts"],
	format: "cjs",
	sourcemap: production ? false : "inline",
	outfile: "main.js",
	plugins: [inlineWorker, gzippedWasm],
	external: ["obsidian", "electron", "@codemirror/state", "@codemirror/view", "@codemirror/language"],
};

if (production) await esbuild.build(options);
else await (await esbuild.context(options)).watch();
