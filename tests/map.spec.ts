import { createRequire } from "node:module";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { initialCamera, project, type Camera } from "../src/map/camera";

type Screenshot = { width: number; height: number; data: Buffer };
const png = createRequire(import.meta.url)("pngjs").PNG.sync as {
	read: (buffer: Buffer) => Screenshot;
};
test.use({
	viewport: { width: 1280, height: 720 },
	colorScheme: "dark",
	deviceScaleFactor: 1,
	reducedMotion: "reduce",
});

function button(page: Page, name: string) {
	return page.getByRole("button", { name, exact: true });
}

async function load(page: Page, fixture: "one" | "many" = "one") {
	await page.goto(`/?fixture=${fixture}`);
	await button(page, "Documents").click();
	const map = page.locator("#map");
	await expect(map).toHaveAttribute("data-renderer", "webgl");
	await expect(
		page.locator("#legend button").filter({ hasText: "Projects" }),
	).toContainText(/52 GB.*65%/);
	const top = page.locator("#rank button").first();
	await expect(top).toContainText(
		fixture === "one"
			? /Studio\.vhdx.*48 GB.*60%/
			: /Workshop\.mp4.*7 GB.*8\.75%/,
	);
	await expect(page.locator("#inspect > h2")).toHaveText(
		fixture === "one" ? "Studio.vhdx" : "Archive",
	);
	await expect(page.locator("#inspect .metric")).toContainText(
		/48 GB.*60% of Documents/,
	);
	await expect(page.locator("#inspect > p")).toContainText(
		/Projects.*Studio.*Builds.*Windows.*VMs.*Archive/,
	);
	return map;
}

function camera(map: Locator): Promise<Camera> {
	return map.evaluate((node) => {
		const d = node.dataset;
		return {
			angle: Number(d.angle),
			pitch: Number(d.pitch),
			x: Number(d.panX),
			y: Number(d.panY),
			zoom: Number(d.zoom),
			flat: d.flat === "true",
		};
	});
}

async function bounds(map: Locator) {
	const box = await map.boundingBox();
	if (!box) throw new Error("Expected a visible map");
	return box;
}

async function drag(
	page: Page,
	dx: number,
	dy: number,
	mouse: "middle" | "left" = "middle",
) {
	const box = await bounds(page.locator("#map"));
	const x = Math.round(box.x + (dx > box.width / 2 ? 64 : box.width / 2));
	const y = Math.round(box.y + box.height / 2);
	await page.mouse.move(x, y);
	await page.mouse.down({ button: mouse });
	await page.mouse.move(x + dx, y + dy, { steps: 4 });
	await page.mouse.up({ button: mouse });
	await expect(page.locator("#map")).toHaveAttribute("data-dragging", "false");
}

function pixels(
	img: Screenshot,
	x: number,
	y: number,
	r: number,
	testColor: (r: number, g: number, b: number) => boolean,
) {
	let count = 0;
	for (let py = Math.round(y) - r; py <= y + r; py++) {
		for (let px = Math.round(x) - r; px <= x + r; px++) {
			const i = (py * img.width + px) * 4;
			if (testColor(img.data[i], img.data[i + 1], img.data[i + 2])) count++;
		}
	}
	return count;
}

async function capture(page: Page, map: Locator, name: string) {
	await page.mouse.move(2, 2);
	const img = png.read(await map.screenshot());
	const view = project(await camera(map), img.width, img.height);
	// Test the actual pixels of the selected 60% region. These checks fail on
	// a blank GPU canvas, a missing text layer, or diverging label/hit geometry.
	const center = view.point(330, 340, 55);
	const edge = view.point(3, 340, 55);
	expect(
		pixels(
			img,
			center.x,
			center.y,
			62,
			(r, g, b) => r < 130 && g > 165 && b > 145,
		),
	).toBeGreaterThan(7000);
	expect(
		pixels(
			img,
			center.x,
			center.y,
			62,
			(r, g, b) => r < 24 && g < 50 && b < 65,
		),
	).toBeGreaterThan(150);
	expect(
		pixels(img, edge.x, edge.y, 8, (r, g, b) => r > 178 && g > 220 && b > 213),
	).toBeGreaterThan(3);
	await page.screenshot({ path: `docs/images/${name}.png` });
}

for (const fixture of ["one", "many"] as const) {
	test(`80 GB · ${fixture} · default, rotated and flat`, async ({ page }) => {
		const map = await load(page, fixture);
		await expect(
			page.getByText("80 GB", { exact: true }).first(),
		).toBeVisible();
		expect(await camera(map)).toEqual(initialCamera());
		await capture(page, map, `${fixture}-default`);
		await drag(page, 138, -62);
		await expect
			.poll(async () => (await camera(map)).angle)
			.toBeCloseTo(-0.285 + 0.006 * 138);
		expect((await camera(map)).pitch).toBeCloseTo(
			Math.asin(0.68) + 0.0045 * 62,
		);
		await capture(page, map, `${fixture}-rotated`);
		await button(page, "Flat").click();
		await button(page, "Reset camera").click();
		await expect(map).toHaveAttribute("data-flat", "true");
		await capture(page, map, `${fixture}-flat`);
		await expect(page.locator("#inspect .metric")).toContainText(
			/48 GB.*60% of Documents/,
		);
		if (fixture === "many") {
			await expect(page.locator("#inspect .cap")).toContainText("9,600");
			await button(page, "Explore this folder").click();
			await expect(page.locator("#rank button").first()).toContainText(
				/Frame-.*5 MB/,
			);
		}
	});
}

test("pan, map zoom, independent list scroll, continuous orbit and both tilt limits", async ({
	page,
}) => {
	const map = await load(page);
	const rows = page.locator("#rank");
	await rows.locator("button").first().click();
	await drag(page, 33, -17, "left");
	await expect
		.poll(() => camera(map))
		.toEqual({ ...initialCamera(), x: 33, y: -17 });
	await page.mouse.wheel(0, -120);
	await expect.poll(async () => (await camera(map)).zoom).toBeCloseTo(1.11);
	const panned = await camera(map);
	await rows.hover();
	await page.mouse.wheel(0, 360);
	await expect
		.poll(() => rows.evaluate((node) => node.scrollTop))
		.toBeGreaterThan(0);
	expect(await camera(map)).toEqual(panned);
	// More than a full turn. Release over the companion panel.
	await drag(page, 1100, 0);
	const angle = panned.angle + 1100 * 0.006;
	await expect.poll(() => camera(map)).toEqual({ ...panned, angle });
	await drag(page, 0, -224);
	await expect
		.poll(async () => (await camera(map)).pitch)
		.toBeCloseTo((87 * Math.PI) / 180);
	expect((await camera(map)).angle).toEqual(angle);
	await drag(page, -92, 310);
	await expect
		.poll(async () => (await camera(map)).pitch)
		.toBeCloseTo((20 * Math.PI) / 180);
	const end = await camera(map);
	expect(end.angle).toBeCloseTo(angle - 92 * 0.006);
	expect({ ...end, angle: panned.angle, pitch: panned.pitch }).toEqual(panned);
	await expect(page.locator("#inspect > h2")).toHaveText("Studio.vhdx");
	await expect(page.locator("#inspect .metric")).toContainText(
		"60% of Documents",
	);
});

test("a wheel click preserves Flat, a drag restores 3D, controls restore the camera", async ({
	page,
}) => {
	const map = await load(page);
	await button(page, "Rotate right").click();
	await expect
		.poll(async () => (await camera(map)).angle)
		.toBeCloseTo(-0.285 + Math.PI / 12);
	await button(page, "Flat").click();
	const flat = await camera(map);
	await map.click({ button: "middle" });
	expect(await camera(map)).toEqual(flat);
	await drag(page, 51, 29);
	await expect(map).toHaveAttribute("data-flat", "false");
	expect((await camera(map)).angle).toBeCloseTo(flat.angle + 51 * 0.006);
	expect((await camera(map)).pitch).toBeCloseTo(flat.pitch - 29 * 0.0045);
	await button(page, "Rotate left").click();
	expect((await camera(map)).angle).toBeCloseTo(-0.285 + 51 * 0.006);
	await button(page, "Zoom in").click();
	expect((await camera(map)).zoom).toBeCloseTo(1.25);
	await button(page, "Zoom out").click();
	expect((await camera(map)).zoom).toBe(1);
	await button(page, "Flat").click();
	await button(page, "Reset camera").click();
	expect(await camera(map)).toEqual({ ...initialCamera(), flat: true });
	await expect(page.locator("#inspect .metric")).toContainText(
		"60% of Documents",
	);
	const prevented = await map.evaluate((el) =>
		["mousedown", "auxclick"].map((type) => {
			const send = (target: Element) =>
				target.dispatchEvent(
					new MouseEvent(type, { button: 1, cancelable: true, bubbles: true }),
				);
			return [send(el), send(document.body)];
		}),
	);
	expect(prevented).toEqual([
		[false, true],
		[false, true],
	]);
});

test("pointer cancellation, lost capture and blur recover before the next click or double-click", async ({
	page,
}) => {
	const map = await load(page);
	const b = await bounds(map);
	for (const reason of ["pointercancel", "lostpointercapture", "blur"]) {
		await page.mouse.move(b.x + 250, b.y + 180);
		await page.mouse.down();
		await page.mouse.move(b.x + 300, b.y + 200);
		await expect(map).toHaveAttribute("data-dragging", "true");
		await map.evaluate((el, why) => {
			if (why === "blur") window.dispatchEvent(new Event("blur"));
			else
				el.dispatchEvent(
					new PointerEvent(why, { pointerId: 1, pointerType: "mouse" }),
				);
		}, reason);
		await expect(map).toHaveAttribute("data-dragging", "false");
		await page.mouse.up();
		const end = await camera(map);
		await page.mouse.move(b.x + 80, b.y + 80);
		expect(await camera(map)).toEqual(end);
		await expect(page.locator("#inspect > h2")).toHaveText("Studio.vhdx");
	}
	await button(page, "Reset camera").click();
	await button(page, "Flat").click();
	const view = project(await camera(map), b.width, b.height);
	await map.click({ position: view.point(820, 140, 36) });
	await expect(page.locator("#inspect > h2")).toHaveText("Workshop.mp4");
	await expect(page.locator("#inspect .metric")).toContainText(
		"8.75% of Documents",
	);
	await map.dblclick({ position: view.point(330, 340, 55) });
	await expect(page.locator("#inspect .metric")).toContainText(
		"100% of Archive",
	);
});

test("Back and Forward preserve projection, camera and the share in each scope", async ({
	page,
}) => {
	const map = await load(page);
	await drag(page, 63, -37);
	await drag(page, 29, -21, "left");
	await button(page, "Zoom in").click();
	await button(page, "Flat").click();
	const documents = await camera(map);
	await page.locator("#legend button").filter({ hasText: "Projects" }).click();
	await expect(page.locator("#inspect .metric")).toContainText(
		/92\.3[01]?% of Projects/,
	);
	await button(page, "3D").click();
	await drag(page, -17, 15);
	const projects = await camera(map);
	await button(page, "Back").click();
	await expect(page.locator("#inspect .metric")).toContainText(
		"60% of Documents",
	);
	expect(await camera(map)).toEqual(documents);
	await button(page, "Forward").click();
	await expect(page.locator("#inspect .metric")).toContainText(
		/92\.3[01]?% of Projects/,
	);
	expect(await camera(map)).toEqual(projects);
});

test("keyboard alternatives, zoom to selection, Fit and folder navigation", async ({
	page,
}) => {
	const map = await load(page);
	await map.focus();
	await page.keyboard.press("Shift+ArrowLeft");
	await expect
		.poll(async () => (await camera(map)).angle)
		.toBeCloseTo(-0.285 - Math.PI / 12);
	await page.keyboard.press("Shift+ArrowUp");
	await expect
		.poll(async () => (await camera(map)).pitch)
		.toBeGreaterThan(Math.asin(0.68));
	await page.keyboard.press("ArrowRight");
	await expect.poll(async () => (await camera(map)).x).toBe(32);
	await page.keyboard.press("=");
	await expect.poll(async () => (await camera(map)).zoom).toBe(1.25);
	await page.keyboard.press("-");
	await expect.poll(async () => (await camera(map)).zoom).toBe(1);
	await page.keyboard.press("f");
	await expect(map).toHaveAttribute("data-flat", "true");
	await page.keyboard.press("3");
	await expect(map).toHaveAttribute("data-flat", "false");
	await page.keyboard.press("0");
	await expect.poll(() => camera(map)).toEqual(initialCamera());
	await page.keyboard.press("z");
	await expect.poll(async () => (await camera(map)).x).toBeGreaterThan(0);
	await button(page, "Fit").click();
	await expect.poll(() => camera(map)).toEqual(initialCamera());
	await map.press("Enter");
	await expect(page.locator("#inspect .metric")).toContainText(
		"100% of Archive",
	);
	await page.keyboard.press("Alt+ArrowLeft");
	await expect(page.locator("#inspect .metric")).toContainText(
		"60% of Documents",
	);
	await page.keyboard.press("Alt+ArrowRight");
	await expect(page.locator("#inspect .metric")).toContainText(
		"100% of Archive",
	);
	await page.keyboard.press("Alt+ArrowUp");
	await expect(page.locator(".crumbs button").last()).toContainText("VMs");
});

test("WebGL context loss keeps a usable flat map and list", async ({
	page,
}) => {
	const map = await load(page);
	const lost = await map
		.locator("canvas")
		.first()
		.evaluate((node: HTMLCanvasElement) => {
			const recovery = node
				.getContext("webgl2")
				?.getExtension("WEBGL_lose_context");
			recovery?.loseContext();
			return !!recovery;
		});
	expect(lost).toBe(true);
	await expect(map).toHaveAttribute("data-renderer", "cpu");
	await expect(map).toHaveAttribute("data-flat", "true");
	await expect(button(page, "3D")).toBeDisabled();
	await drag(page, 40, 28);
	await expect(map).toHaveAttribute("data-flat", "true");
	const b = await bounds(map);
	const view = project(await camera(map), b.width, b.height);
	await map.click({ position: view.point(820, 140, 36) });
	await expect(page.locator("#inspect > h2")).toHaveText("Workshop.mp4");
	await page.locator("#rank button").first().click();
	await expect(page.locator("#inspect .metric")).toContainText(
		"60% of Documents",
	);
});
