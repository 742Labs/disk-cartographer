export interface Parcel {
	id: number;
	x: number;
	y: number;
	w: number;
	h: number;
	name: string;
	color: string;
	size: string;
	share: string;
	group?: string;
	active?: boolean;
	dim?: boolean;
	/** Folder contour edges, left, top, right and bottom respectively. */
	boundary?: number;
}

export interface Camera {
	angle: number;
	pitch: number;
	x: number;
	y: number;
	zoom: number;
	flat: boolean;
}

const startPitch = Math.asin(0.68);
const rad = Math.PI / 180;
export const heightScale = 1 / Math.cos(startPitch);
export const world = { width: 1100, height: 680 };

export function initialCamera(): Camera {
	return { angle: -0.285, pitch: startPitch, x: 0, y: 0, zoom: 1, flat: false };
}

function clampPitch(value: number) {
	return Math.max(20 * rad, Math.min(87 * rad, value));
}

export function drag(
	c: Camera,
	orbit: boolean,
	dx: number,
	dy: number,
	fallback: boolean,
): Camera {
	if (!orbit) return { ...c, x: c.x + dx, y: c.y + dy };
	if (fallback) return c;
	return {
		...c,
		flat: false,
		angle: c.angle + dx * 0.006,
		pitch: clampPitch(c.pitch - dy * 0.0045),
	};
}

export function zoomBy(c: Camera, factor: number): Camera {
	const zoom = Math.max(0.6, Math.min(4, c.zoom * factor));
	const ratio = zoom / c.zoom;
	return { ...c, zoom, x: c.x * ratio, y: c.y * ratio };
}

export type Command =
	| "left"
	| "right"
	| "up"
	| "down"
	| "in"
	| "out"
	| "reset"
	| "fit"
	| "flat"
	| "3d";

export function adjust(c: Camera, command: Command): Camera {
	switch (command) {
		case "left":
		case "right":
			return c.flat
				? c
				: {
						...c,
						angle: c.angle + ((command === "left" ? -1 : 1) * Math.PI) / 12,
					};
		case "up":
		case "down":
			return c.flat
				? c
				: {
						...c,
						pitch: clampPitch(c.pitch + (command === "up" ? 1 : -1) * 5 * rad),
					};
		case "in":
			return zoomBy(c, 1.25);
		case "out":
			return zoomBy(c, 0.8);
		case "reset":
			return { ...initialCamera(), flat: c.flat };
		case "fit":
			return { ...c, x: 0, y: 0, zoom: 1 };
		case "flat":
		case "3d":
			return { ...c, flat: command === "flat" };
	}
}

/** All distances except camera pan and viewport size live in layout coordinates. */
export function project(c: Camera, width: number, height: number) {
	const ca = Math.cos(c.flat ? 0 : c.angle);
	const sa = Math.sin(c.flat ? 0 : c.angle);
	const tilt = c.flat ? 1 : Math.sin(c.pitch);
	const relief = c.flat ? 0 : Math.cos(c.pitch) * heightScale;
	const spanX = world.width * Math.abs(ca) + world.height * Math.abs(sa);
	const spanY =
		(world.height * Math.abs(ca) + world.width * Math.abs(sa)) * tilt +
		relief * 64;
	const scale =
		Math.max(
			0.001,
			Math.min(
				(width - 36) / spanX,
				(height - (width < 530 ? 61 : 38)) / spanY,
			),
		) * c.zoom;
	const cx = width / 2 + c.x;
	const cy = height / 2 + c.y + 24 * scale * relief - (width < 530 ? 9 : 0);
	const point = (x: number, y: number, z: number) => ({
		x: cx + ((x - world.width / 2) * ca - (y - world.height / 2) * sa) * scale,
		y:
			cy +
			(((x - world.width / 2) * sa + (y - world.height / 2) * ca) * tilt -
				z * relief) *
				scale,
	});
	return { width, height, ca, sa, tilt, relief, scale, cx, cy, point };
}

export type Projection = ReturnType<typeof project>;

export function roof(p: Parcel) {
	return p.active ? 55 : 36;
}

export function inset(p: Parcel, scale: number) {
	return Math.min(3.1, 1.8 / scale, p.w / 10, p.h / 10);
}

/** Invert the orthographic projection. For each visible box, intersect the
 * height interval with the two horizontal slabs. Highest hit wins, including
 * the vertical walls, independently of layout order or the number of turns. */
export function pick(
	parcels: readonly Parcel[],
	v: Projection,
	x: number,
	y: number,
) {
	const u = (x - v.cx) / v.scale;
	const t = (y - v.cy) / (v.scale * v.tilt);
	const x0 = world.width / 2 + u * v.ca + t * v.sa;
	const y0 = world.height / 2 - u * v.sa + t * v.ca;
	const dx = (v.sa * v.relief) / v.tilt;
	const dy = (v.ca * v.relief) / v.tilt;
	let nearest = -1;
	let result: Parcel | undefined;
	for (const p of parcels) {
		const gap = inset(p, v.scale);
		let lo = 0;
		let hi = roof(p);
		const l = p.x + gap - x0,
			r = p.x + p.w - gap - x0;
		if (Math.abs(dx) < 1e-12) {
			if (l > 0 || r < 0) continue;
		} else {
			lo = Math.max(lo, (dx > 0 ? l : r) / dx);
			hi = Math.min(hi, (dx > 0 ? r : l) / dx);
		}
		if (hi < lo || hi <= nearest) continue;
		const b = p.y + gap - y0,
			e = p.y + p.h - gap - y0;
		if (Math.abs(dy) < 1e-12) {
			if (b > 0 || e < 0) continue;
		} else {
			lo = Math.max(lo, (dy > 0 ? b : e) / dy);
			hi = Math.min(hi, (dy > 0 ? e : b) / dy);
		}
		if (hi >= lo && hi > nearest) {
			nearest = hi;
			result = p;
		}
	}
	return result;
}

/** Frame selected parcels while preserving orientation. Frame on the roof,
 * so even a tiny item remains centered at low elevations and maximum zoom. */
export function focus(
	c: Camera,
	parcels: readonly Parcel[],
	width: number,
	height: number,
): Camera {
	const fit = adjust(c, "fit");
	const view = project(fit, width, height);
	let left = Infinity,
		top = Infinity,
		right = -Infinity,
		bottom = -Infinity;
	for (const p of parcels) {
		if (!p.active) continue;
		const center = view.point(p.x + p.w / 2, p.y + p.h / 2, roof(p));
		const halfW =
			((Math.abs(view.ca) * p.w + Math.abs(view.sa) * p.h) * view.scale) / 2;
		const halfH =
			((Math.abs(view.sa) * p.w + Math.abs(view.ca) * p.h) *
				view.scale *
				view.tilt) /
			2;
		left = Math.min(left, center.x - halfW);
		right = Math.max(right, center.x + halfW);
		top = Math.min(top, center.y - halfH);
		bottom = Math.max(bottom, center.y + halfH);
	}
	if (!Number.isFinite(left)) return c;
	const zoom = Math.max(
		1,
		Math.min(4, (width - 50) / (right - left), (height - 50) / (bottom - top)),
	);
	const centerY = height / 2 - (width < 530 ? 9 : 0);
	return {
		...fit,
		zoom,
		x: ((width - left - right) / 2) * zoom,
		y: (centerY - (top + bottom) / 2) * zoom,
	};
}
