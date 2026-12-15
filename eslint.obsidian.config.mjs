import { fileURLToPath } from "node:url";
import { defineConfig } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";

// The directory scanner's own rules over every shipped source file.
export default defineConfig([
	{ ignores: ["**/node_modules/**", ".local/**", "main.js"] },
	{
		files: ["src/**/*.ts"],
		extends: obsidianmd.configs.recommended,
		rules: { "obsidianmd/prefer-create-el": "error" },
		languageOptions: {
			parserOptions: {
				projectService: true,
				tsconfigRootDir: fileURLToPath(new URL(".", import.meta.url)),
			},
		},
	},
]);
