import { defineConfig } from "@playwright/test";
export default defineConfig({
	testDir: "tests",
	workers: 1,
	timeout: 45000,
	expect: { timeout: 8000 },
	use: {
		baseURL: "http://127.0.0.1:1421",
		viewport: { width: 1280, height: 720 },
		colorScheme: "dark",
		launchOptions: { args: ["--enable-unsafe-swiftshader"] },
	},
	webServer: {
		command: "node tests/serve.mjs",
		url: "http://127.0.0.1:1421",
		reuseExistingServer: false,
		timeout: 180000,
	},
});
