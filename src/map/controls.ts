import { drag, zoomBy, type Camera } from "./camera";

export interface Controls {
	camera: () => Camera;
	fallback: () => boolean;
	update: (c: Camera) => void;
	hit: (e: PointerEvent) => number | undefined;
	hover: (e?: PointerEvent) => void;
	select: (id: number) => void;
	enter: (id: number) => void;
}

type Press = {
	pointer: number;
	orbit: boolean;
	x: number;
	y: number;
	start: Camera;
	id: number | undefined;
	moved: boolean;
};

/** The map owns the entire gesture. No orbit-controller defaults or click
 * listeners can reinterpret a drag, middle press, or synthetic click. */
export function controls(surface: HTMLElement, handlers: Controls) {
	const events = new AbortController();
	const options = { signal: events.signal };
	let press: Press | undefined;
	let last: { id: number; time: number } | undefined;
	let queued: Camera | undefined;
	let preview: PointerEvent | undefined;
	let frame: number | undefined;

	function flush() {
		if (frame !== undefined) cancelAnimationFrame(frame);
		frame = undefined;
		const next = queued;
		queued = undefined;
		if (next) handlers.update(next);
		if (preview && !press) handlers.hover(preview);
		preview = undefined;
	}
	function request() {
		if (frame === undefined) frame = requestAnimationFrame(flush);
	}
	function hide() {
		preview = undefined;
		handlers.hover();
	}
	function finish() {
		const old = press;
		press = undefined;
		surface.dataset.dragging = "false";
		if (old && surface.hasPointerCapture(old.pointer))
			surface.releasePointerCapture(old.pointer);
		flush();
	}
	function interrupt() {
		last = undefined;
		hide();
		finish();
	}
	function preventMiddle(e: MouseEvent) {
		if (e.button === 1) e.preventDefault();
	}

	surface.addEventListener("mousedown", preventMiddle, options);
	surface.addEventListener("auxclick", preventMiddle, options);
	surface.addEventListener(
		"pointerdown",
		(e) => {
			preventMiddle(e);
			const orbit = e.button === 1;
			if (press || (!orbit && e.button !== 0)) return;
			hide();
			const id = orbit ? undefined : handlers.hit(e);
			if (id === undefined) last = undefined;
			press = {
				pointer: e.pointerId,
				orbit,
				x: e.clientX,
				y: e.clientY,
				start: queued ?? handlers.camera(),
				id,
				moved: false,
			};
			surface.setPointerCapture(e.pointerId);
			surface.dataset.dragging = String(orbit);
		},
		options,
	);
	function move(e: PointerEvent) {
		if (!press) return;
		const dx = e.clientX - press.x,
			dy = e.clientY - press.y;
		if (!press.moved && Math.abs(dx) + Math.abs(dy) < (press.orbit ? 2 : 5))
			return;
		press.moved = true;
		last = undefined;
		surface.dataset.dragging = "true";
		queued = drag(press.start, press.orbit, dx, dy, handlers.fallback());
		request();
	}
	surface.addEventListener(
		"pointermove",
		(e) => {
			if (!press) {
				if (e.pointerType !== "touch") {
					preview = e;
					request();
				}
				return;
			}
			if (press.pointer !== e.pointerId) return;
			if (e.pointerType === "mouse" && !(e.buttons & (press.orbit ? 4 : 1))) {
				interrupt();
				return;
			}
			move(e);
		},
		options,
	);
	surface.addEventListener(
		"pointerup",
		(e) => {
			if (!press || press.pointer !== e.pointerId) return;
			move(e);
			const { orbit, moved, id } = press;
			finish();
			if (orbit || moved || id === undefined) return;
			const time = performance.now();
			if (last?.id === id && time - last.time < 410) {
				last = undefined;
				handlers.enter(id);
			} else {
				last = { id, time };
				handlers.select(id);
			}
		},
		options,
	);
	function cancel(e: PointerEvent) {
		if (press?.pointer === e.pointerId) interrupt();
	}
	surface.addEventListener("lostpointercapture", cancel, options);
	surface.addEventListener("pointercancel", cancel, options);
	surface.addEventListener("pointerleave", hide, options);
	window.addEventListener("blur", interrupt, options);
	surface.addEventListener(
		"wheel",
		(e) => {
			e.preventDefault();
			if (press || !e.deltaY) return;
			hide();
			last = undefined;
			queued = zoomBy(queued ?? handlers.camera(), e.deltaY > 0 ? 0.9 : 1.11);
			request();
		},
		{ ...options, passive: false },
	);

	return {
		reset() {
			queued = undefined;
			interrupt();
		},
		dispose() {
			events.abort();
			if (frame !== undefined) cancelAnimationFrame(frame);
			if (press && surface.hasPointerCapture(press.pointer))
				surface.releasePointerCapture(press.pointer);
		},
	};
}
