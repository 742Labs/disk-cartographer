// Opt in with "node tests/camera-bench.mjs".
// Serve only the production frontend. Playwright injects the bounded Rust
// snapshot as the reply to the same query a native webview would issue.
import { execFileSync } from "node:child_process";
import { cpus, release, platform } from "node:os";
import { chromium } from "@playwright/test";
import { build, preview } from "vite";

function snapshot(n, shape) {
	const json = execFileSync(
		"cargo",
		[
			"run",
			"--quiet",
			"--release",
			"--manifest-path",
			"src-tauri/core/Cargo.toml",
			"--example",
			"bench",
			"--",
			String(n),
			shape,
			"--snapshot",
		],
		{ encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
	);
	return JSON.parse(json);
}

function leaves(tiles) {
	return tiles.reduce(
		(n, p) => n + (p.children.length ? leaves(p.children) : 1),
		0,
	);
}

async function measure(browser, n, shape) {
	const view = snapshot(n, shape);
	const page = await browser.newPage({
		viewport: { width: 1280, height: 720 },
		deviceScaleFactor: 1,
		colorScheme: "dark",
	});
	await page.addInitScript((data) => {
		window.queries = 0;
		window.__TAURI_INTERNALS__ = {
			transformCallback: () => 0,
			invoke: async (name) => {
				if (name === "choices")
					return { documents: true, drives: [], windows: true };
				if (name === "begin") return 1;
				if (name === "query") {
					window.queries++;
					return data;
				}
			},
		};
	}, view);
	await page.goto("http://127.0.0.1:1422");
	await page.getByRole("button", { name: "Documents" }).click();
	const map = page.locator("#map");
	await map.waitFor();
	const renderer = await map.evaluate((el) => {
		if (el.dataset.renderer !== "webgl") throw Error("WebGL2 unavailable");
		const gl = el.querySelector("canvas").getContext("webgl2");
		const info = gl.getExtension("WEBGL_debug_renderer_info");
		return gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
	});
	const orbit = await gesture(page, map, "middle", 720);
	await page.getByRole("button", { name: "Reset camera" }).click();
	const pan = await gesture(page, map, "left", 180);
	console.log({ n, shape, parcels: leaves(view.map), renderer, orbit, pan });
	await page.close();
}

async function gesture(page, map, button, distance) {
	const b = await map.boundingBox();
	const x = Math.round(b.x + 80),
		y = Math.round(b.y + b.height / 2);
	await page.mouse.move(x, y);
	await page.mouse.down({ button });
	await page.mouse.move(x + 60, y - 20, { steps: 12 });
	await page.mouse.up({ button });
	await page.mouse.move(x, y);
	await map.evaluate(
		async (el, { button, distance }) => {
			const frame = () =>
				new Promise((resolve) => requestAnimationFrame(resolve));
			await frame();
			await frame();
			// Every sample has a unique horizontal coordinate. Pair input with the
			// first animation frame seeing that pose. Coalesced events produce no
			// frame and cannot artificially inflate the update count.
			const input = new Map();
			const frames = [];
			const orbit = button === "middle";
			const read = () => Number(orbit ? el.dataset.angle : el.dataset.panX);
			const start = read();
			let startX,
				prior = 0,
				done = false;
			el.addEventListener(
				"pointerdown",
				(e) => {
					startX = e.clientX;
				},
				{ once: true },
			);
			el.addEventListener("pointermove", (e) => {
				if (e.buttons === (orbit ? 4 : 1))
					input.set(Math.round(e.clientX - startX), performance.now());
			});
			function observe() {
				const dx = Math.round((read() - start) / (orbit ? 0.006 : 1));
				if (dx !== prior && input.has(dx)) {
					prior = dx;
					frames.push({
						t: performance.now(),
						latency: performance.now() - input.get(dx),
					});
				}
				if (!done) requestAnimationFrame(observe);
			}
			requestAnimationFrame(observe);
			window.readCamera = async () => {
				await frame();
				await frame();
				await frame();
				done = true;
				if (frames.length < 2 || prior !== distance || window.queries !== 1)
					throw Error("Invalid camera sample or unexpected query");
				const times = frames.map((f) => f.latency).sort((a, b) => a - b);
				const duration = frames.at(-1).t - frames[0].t;
				const percentile = (p) =>
					+times[Math.ceil(times.length * p) - 1].toFixed(1);
				return {
					moves: input.size,
					frames: frames.length,
					updatesPerSecond: +(((frames.length - 1) * 1000) / duration).toFixed(
						1,
					),
					medianMs: percentile(0.5),
					p95Ms: percentile(0.95),
				};
			};
		},
		{ button, distance },
	);
	await page.mouse.down({ button });
	await page.mouse.move(x + distance, y + 120, { steps: 180 });
	await page.mouse.up({ button });
	return page.evaluate(() => window.readCamera());
}

const outDir = ".local/camera-bench";
await build({ build: { outDir, emptyOutDir: false } });
const server = await preview({
	build: { outDir },
	preview: { host: "127.0.0.1", port: 1422, strictPort: true, open: false },
});
let browser;
try {
	browser = await chromium.launch({ args: ["--enable-unsafe-swiftshader"] });
	console.log(
		platform(),
		release(),
		cpus()[0].model,
		"Chromium",
		browser.version(),
	);
	for (const n of [100000, 1000000]) {
		for (const shape of ["tree", "wide"]) await measure(browser, n, shape);
	}
} finally {
	await browser?.close();
	await server.close();
}
