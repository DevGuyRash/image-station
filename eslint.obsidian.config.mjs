import { fileURLToPath } from "node:url";
import { defineConfig } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

/**
 * The directory shows every warning on the plugin's page, so here each one fails. The few that have to stay are counted
 * per file in eslint.obsidian.accepted.json, with their reasons in RELEASING.md.
 */
const failing = (config) => ({
	...config,
	rules: Object.fromEntries(
		Object.entries(config.rules ?? {}).map(([name, setting]) => {
			const [severity, ...options] = [setting].flat();
			return [name, [severity === "warn" || severity === 1 ? "error" : severity, ...options]];
		}),
	),
});

// The directory scanner's own rules over every shipped source file.
export default defineConfig([
	{ ignores: ["**/node_modules/**", ".local/**", "main.js"] },
	{
		files: ["src/**/*.ts"],
		extends: [...obsidianmd.configs.recommended].map(failing),
		rules: {
			"obsidianmd/prefer-create-el": "error",
			// The directory does not report the plugin's own name.
			"obsidianmd/ui/sentence-case": [
				"error",
				{ enforceCamelCaseLower: true, ignoreRegex: ["^(Open )?Image Station$"] },
			],
		},
		languageOptions: {
			parserOptions: {
				projectService: true,
				tsconfigRootDir: fileURLToPath(new URL(".", import.meta.url)),
			},
		},
	},
]);
