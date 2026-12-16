import { browser } from "@wdio/globals";
import { appendFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type ImageStation from "../../src/main";
import type { Recipe } from "../../src/contracts";
import { DEFAULT_RECIPE } from "../../src/recipe";

/** Runs the shipped plugin over a folder of pictures and keeps every result, so another tool can judge them. */
const source = process.env.IMAGE_STATION_BENCH_IN ?? "";
const target = process.env.IMAGE_STATION_BENCH_OUT ?? "";
const only = new RegExp(process.env.IMAGE_STATION_BENCH_ONLY ?? "");
const recipes: Record<string, Partial<Recipe>> = {
	"best-highest": { detail: "highest" },
	"best-balanced": { detail: "balanced" },
	"best-smallest": { detail: "smallest" },
	"best-every-pixel": { detail: "every-pixel" },
	"keep-balanced": { type: "keep", detail: "balanced" },
	"keep-every-pixel": { type: "keep", detail: "every-pixel" },
	"webp-balanced": { type: "webp", detail: "balanced" },
	"jpeg-balanced": { type: "jpeg", detail: "balanced" },
	"avif-balanced": { type: "avif", detail: "balanced" },
	"png-balanced": { type: "png", detail: "balanced" },
	...(JSON.parse(process.env.IMAGE_STATION_BENCH_RECIPES ?? "{}") as Record<string, Partial<Recipe>>),
};

describe("Compression measurements", () => {
	for (const name of readdirSync(source).sort())
		for (const [label, recipe] of Object.entries(recipes)) {
			if (!only.test(`${label}/${name}`)) continue;
			it(`${name} ${label}`, async () => {
				const bytes = readFileSync(join(source, name));
				const result = await browser.executeObsidian(
					async ({ app }, base64, file, chosen) => {
						const { engine } = (app as unknown as { plugins: { plugins: Record<string, ImageStation> } })
							.plugins.plugins["image-station"]!;
						const data = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer;
						const start = performance.now();
						try {
							const out = await engine.optimize(data, file, chosen);
							const ms = Math.round(performance.now() - start);
							if (out.status !== "optimized") return { ms, unchanged: out.reason };
							let text = "";
							for (let i = 0; i < out.bytes.length; i += 32768)
								text += String.fromCharCode(...out.bytes.subarray(i, i + 32768));
							const { extension, similarity, technique } = out;
							return { ms, extension, similarity, technique, base64: btoa(text) };
						} catch (error) {
							return { ms: Math.round(performance.now() - start), error: String(error) };
						}
					},
					bytes.toString("base64"),
					name,
					{ ...DEFAULT_RECIPE, ...recipe },
				);
				const folder = join(target, label);
				mkdirSync(folder, { recursive: true });
				const { base64, ...rest } = { base64: undefined, ...result };
				const made = base64 ? Buffer.from(base64, "base64") : null;
				const path = made && "extension" in rest ? join(folder, `${name}.${rest.extension}`) : null;
				if (made && path) writeFileSync(path, made);
				appendFileSync(
					join(target, "results.jsonl"),
					JSON.stringify({ name, label, before: bytes.length, after: made?.length ?? null, path, ...rest }) +
						"\n",
				);
			});
		}
});
