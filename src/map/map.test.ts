import { afterEach, describe, expect, it, vi } from "vitest";
import {
	adjust,
	drag,
	focus,
	initialCamera,
	pick,
	project,
	roof,
	zoomBy,
	type Camera,
	type Parcel,
} from "./camera";
import { controls } from "./controls";
import { labels } from "./overlay";

const studio: Parcel = {
	id: 7,
	name: "Studio.vhdx",
	size: "48 GB",
	share: "60%",
	x: 0,
	y: 0,
	w: 660,
	h: 680,
	color: "#59dcca",
	active: true,
};

describe("camera and orthographic projection", () => {
	it("matches the initial orientation, toolbar increments, Fit and Reset", () => {
		const c = initialCamera();
		expect(c.angle).toBe(-0.285);
		expect(Math.sin(c.pitch)).toBeCloseTo(0.68);
		const changed = drag(
			adjust(adjust(c, "right"), "in"),
			false,
			-30,
			16,
			false,
		);
		expect(changed.angle).toBeCloseTo(c.angle + Math.PI / 12);
		expect(adjust(changed, "fit")).toEqual({ ...c, angle: changed.angle });
		expect(adjust(adjust(changed, "flat"), "reset")).toEqual({
			...c,
			flat: true,
		});
		expect(adjust(adjust(changed, "flat"), "3d")).toEqual(changed);
		expect(adjust(adjust(changed, "left"), "out").angle).toBeCloseTo(c.angle);
		expect(adjust(c, "up").pitch).toBeGreaterThan(c.pitch);
		expect(adjust(c, "down").pitch).toBeLessThan(c.pitch);
		expect(zoomBy(c, 100).zoom).toBe(4);
		expect(zoomBy(c, 0.001).zoom).toBe(0.6);
	});

	it("keeps the selected parcel hittable through repeated turns and at both tilt limits", () => {
		for (const dx of [-5000, -1000, 0, 37, 2200, 9000]) {
			for (const dy of [-3000, 0, 3000]) {
				const c = drag(initialCamera(), true, dx, dy, false);
				const view = project(c, 910, 488);
				const center = view.point(330, 340, roof(studio));
				expect(pick([studio], view, center.x, center.y)).toEqual(studio);
				expect(c.angle).toBeCloseTo(-0.285 + 0.006 * dx);
				if (dy) expect((c.pitch * 180) / Math.PI).toBeCloseTo(dy > 0 ? 20 : 87);
			}
		}
	});

	it("picks visible side faces, rejects the gutters and culls hidden surfaces", () => {
		const v = project({ ...initialCamera(), angle: 0 }, 900, 540);
		const front = { ...studio, y: 470, h: 210, id: 8 };
		const rear = { ...studio, y: 0, h: 470, active: false };
		const wall = v.point(320, 676, 12);
		expect(pick([front], v, wall.x, wall.y)).toEqual(front);
		const overlap = v.point(320, 495, 55);
		expect(pick([rear, front], v, overlap.x, overlap.y)).toEqual(front);
		expect(pick([front, rear], v, overlap.x, overlap.y)).toEqual(front);
		const flat = project(adjust(initialCamera(), "flat"), 910, 488);
		const edge = flat.point(320, 470, 0);
		expect(pick([rear, front], flat, edge.x, edge.y)).toBeUndefined();
	});

	it("centers the selected roof without changing the denominator or exceeding maximum zoom", () => {
		const p = { ...studio, w: 0.2, h: 8 };
		for (const width of [480, 900]) {
			const c = focus(initialCamera(), [p], width, 500);
			const v = project(c, width, 500);
			expect(c.zoom).toBe(4);
			const center = v.point(0.1, 4, 55);
			expect(center.x).toBeCloseTo(width / 2);
			expect(center.y).toBeCloseTo(width < 530 ? 241 : 250);
			expect(pick([p], v, center.x, center.y)?.share).toBe("60%");
		}
	});

	it("labels both fixture variants, removing overlapping text in either projection", () => {
		const fillText = vi.fn();
		const ctx = {
			measureText: (s: string) => ({ width: s.length * 11 }),
			fillText,
			beginPath: vi.fn(),
			roundRect: vi.fn(),
			fill: vi.fn(),
		} as unknown as CanvasRenderingContext2D;
		const archive = { ...studio, name: "Archive", group: "9,600 files" };
		for (const flat of [false, true]) {
			const v = project({ ...initialCamera(), flat }, 900, 468);
			for (const p of [studio, archive]) {
				fillText.mockClear();
				labels(ctx, [p, p], v);
				expect(fillText.mock.calls.map((a) => a[0])).toEqual([
					p.name,
					p.name === "Archive" ? "9,600 files · 48 GB" : "48 GB · 60%",
				]);
			}
		}
	});
});

class TestSurface extends EventTarget {
	dataset: Record<string, string> = {};
	captures = new Set<number>();
	setPointerCapture(id: number) {
		this.captures.add(id);
	}
	hasPointerCapture(id: number) {
		return this.captures.has(id);
	}
	releasePointerCapture(id: number) {
		this.captures.delete(id);
	}
}

function harness(fallback = false) {
	const surface = new TestSurface();
	const frames = new Map<number, () => void>();
	const browser = new EventTarget();
	vi.stubGlobal("window", browser);
	let next = 0;
	vi.stubGlobal("requestAnimationFrame", (callback: () => void) => {
		frames.set(++next, callback);
		return next;
	});
	vi.stubGlobal("cancelAnimationFrame", (id: number) => {
		frames.delete(id);
	});
	let camera = initialCamera();
	const select = vi.fn(),
		enter = vi.fn(),
		hover = vi.fn();
	const update = vi.fn((c: Camera) => {
		camera = c;
	});
	const input = controls(surface as unknown as HTMLElement, {
		camera: () => camera,
		fallback: () => fallback,
		update,
		hit: () => studio.id,
		hover,
		select,
		enter,
	});
	function send(
		type: string,
		button = 1,
		clientX = 0,
		clientY = 0,
		buttons = button ? 4 : 1,
	) {
		const event = Object.assign(new Event(type, { cancelable: true }), {
			clientX,
			clientY,
			button,
			buttons,
			pointerId: 1,
			pointerType: "mouse",
			deltaY: -120,
		});
		surface.dispatchEvent(event);
		return event.defaultPrevented;
	}
	function frame() {
		for (const run of [...frames.values()]) run();
	}
	return {
		surface,
		send,
		frame,
		browser,
		input,
		select,
		enter,
		hover,
		update,
		camera: () => camera,
	};
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("map input", () => {
	it("coalesces motion, pans, zooms and then orbits with no click or selection change", () => {
		const h = harness();
		h.send("pointerdown", 0);
		h.send("pointerup", 0);
		h.send("pointerdown", 0);
		h.send("pointermove", 0, 40, -30);
		h.send("pointerup", 0, 40, -30);
		expect(h.camera()).toEqual({ ...initialCamera(), x: 40, y: -30 });
		expect(h.send("wheel")).toBe(true);
		h.frame();
		const start = h.camera();
		expect(start.zoom).toBeCloseTo(1.11);
		h.send("pointerdown");
		h.send("pointermove", 1, 500);
		h.send("pointermove", 1, 2800);
		expect(h.camera()).toBe(start);
		h.frame();
		expect(h.camera()).toEqual({ ...start, angle: start.angle + 2800 * 0.006 });
		h.send("pointermove", 1, 0, 60);
		h.frame();
		expect(h.camera()).toEqual({ ...start, pitch: start.pitch - 0.0045 * 60 });
		h.send("pointerup", 1, 2800, 60);
		expect(h.camera()).toEqual({
			...start,
			angle: start.angle + 2800 * 0.006,
			pitch: start.pitch - 0.0045 * 60,
		});
		expect(h.select).toHaveBeenCalledExactlyOnceWith(studio.id);
		expect(h.enter).not.toHaveBeenCalled();
		expect(h.surface.captures.size).toBe(0);
	});

	it.each([true, false])(
		"prevents middle defaults, activating 3D only after deliberate motion (fallback=%s)",
		(fallback) => {
			const h = harness(fallback);
			const flat = adjust(initialCamera(), "flat");
			h.update(flat);
			expect(h.send("mousedown")).toBe(true);
			expect(h.send("pointerdown")).toBe(true);
			h.send("pointerup", 1, 0, 1);
			expect(h.send("auxclick")).toBe(true);
			expect(h.send("mousedown", 0)).toBe(false);
			expect(h.camera()).toBe(flat);
			h.send("pointerdown");
			h.send("pointerup", 1, 20, 50);
			expect(h.camera().flat).toBe(fallback);
			expect(h.select).not.toHaveBeenCalled();
			expect(h.enter).not.toHaveBeenCalled();
		},
	);

	it.each([
		"pointerup",
		"pointercancel",
		"lostpointercapture",
		"blur",
		"missing buttons",
	])("ends the drag on %s and accepts the next double-click", (reason) => {
		const h = harness();
		h.send("pointerdown", 0);
		h.send("pointermove", 0, -500, 200);
		if (reason === "blur") h.browser.dispatchEvent(new Event("blur"));
		else if (reason === "missing buttons")
			h.send("pointermove", 0, -700, 200, 0);
		else h.send(reason, 0, -500, 200);
		const end = h.camera();
		h.send("pointermove", 0, 10, 10, 0);
		h.frame();
		expect(h.camera()).toBe(end);
		expect(h.surface.dataset.dragging).toBe("false");
		expect(h.surface.captures.size).toBe(0);
		expect(h.select).not.toHaveBeenCalled();
		expect(h.enter).not.toHaveBeenCalled();
		for (let i = 0; i < 2; i++) {
			h.send("pointerdown", 0);
			h.send("pointerup", 0);
		}
		expect(h.select).toHaveBeenCalledExactlyOnceWith(studio.id);
		expect(h.enter).toHaveBeenCalledExactlyOnceWith(studio.id);
		h.input.dispose();
		expect(h.send("wheel")).toBe(false);
	});
});
