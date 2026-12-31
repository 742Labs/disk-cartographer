import {
	inset,
	pick,
	roof,
	world,
	type Parcel,
	type Projection,
} from "./camera";
import { brightness } from "./terrain";

type Ctx = CanvasRenderingContext2D;

function shade(color: string, light: number) {
	const hex = Number.parseInt(color.slice(1), 16);
	const channel = (shift: number) => Math.round(((hex >> shift) & 255) * light);
	return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
}

/** Separate 2D canvas so losing the GPU context never loses the flat view. */
export function flatMap(
	ctx: Ctx,
	parcels: readonly Parcel[],
	v: Projection,
	hover?: Parcel,
) {
	const { scale: k } = v;
	const origin = v.point(0, 0, 0);
	ctx.fillStyle = "#101d2b";
	ctx.fillRect(
		origin.x - k * 3,
		origin.y - k * 3,
		(world.width + 6) * k,
		(world.height + 6) * k,
	);
	for (const p of parcels) {
		const gap = inset(p, k) * k;
		const x = origin.x + p.x * k + gap,
			y = origin.y + p.y * k + gap;
		const w = p.w * k - 2 * gap,
			h = p.h * k - 2 * gap;
		if (
			x + w < 0 ||
			x > v.width ||
			y + h < 0 ||
			y > v.height ||
			w <= 0 ||
			h <= 0
		)
			continue;
		const light = brightness(p);
		ctx.globalAlpha = p.dim ? 0.24 : 1;
		const gradient = ctx.createLinearGradient(x, y, x + w * 0.8, y + h);
		gradient.addColorStop(0, shade(p.color, light * 1.07));
		gradient.addColorStop(1, shade(p.color, light * 0.85));
		ctx.fillStyle = gradient;
		ctx.fillRect(x, y, w, h);
		if (p.group && w * h > 1600) {
			const nx = Math.max(5, Math.round(p.w / 34));
			const ny = Math.max(4, Math.round(p.h / 34));
			ctx.strokeStyle = "rgba(25,52,77,.26)";
			ctx.lineWidth = 0.75;
			for (let i = 0; i < nx; i++) {
				for (let j = 0; j < ny; j++) {
					const a = (j * 117 + i * 29 + j * i * 31) % 37;
					ctx.fillStyle =
						a > 23 ? "#b8fffa19" : a < 10 ? "#11263b15" : "#11263b04";
					ctx.fillRect(x + (i * w) / nx, y + (j * h) / ny, w / nx, h / ny);
					ctx.strokeRect(x + (i * w) / nx, y + (j * h) / ny, w / nx, h / ny);
				}
			}
		}
		const active = p.active || p === hover;
		ctx.lineWidth = Math.min(w, h, active ? 2.2 : 0.85);
		ctx.strokeStyle = active ? "#e1fff6" : shade(p.color, 1.13);
		ctx.strokeRect(x, y, w, h);
		ctx.globalAlpha = 1;
	}
}

const family = '"Segoe UI Variable Text", "Segoe UI", Arial, sans-serif';
const font = (px: number, weight = 650) => `${weight} ${px}px ${family}`;

function truncate(ctx: Ctx, text: string, maxWidth: number) {
	if (ctx.measureText(text).width <= maxWidth) return text;
	const chars = Array.from(text);
	let lo = 0,
		hi = chars.length;
	while (lo + 1 < hi) {
		const n = Math.floor((lo + hi) / 2);
		if (ctx.measureText(`${chars.slice(0, n).join("")}…`).width <= maxWidth)
			lo = n;
		else hi = n;
	}
	return `${chars.slice(0, lo).join("")}…`;
}

interface Label {
	x: number;
	y: number;
	w: number;
	h: number;
}

export function labels(ctx: Ctx, parcels: readonly Parcel[], v: Projection) {
	const used: Label[] = [];
	const active = parcels.filter((p) => p.active);
	const tiny = active[0];
	// Keep a subpixel selection discoverable without changing its area or
	// assigning a hit target larger than the measured footprint.
	if (active.length === 1 && Math.min(tiny.w, tiny.h) * v.tilt * v.scale < 3) {
		const { x, y } = v.point(
			tiny.x + tiny.w / 2,
			tiny.y + tiny.h / 2,
			roof(tiny),
		);
		ctx.beginPath();
		for (const direction of [-1, 1]) {
			ctx.moveTo(x + direction * 4, y);
			ctx.lineTo(x + direction * 13, y);
			ctx.moveTo(x, y + direction * 4);
			ctx.lineTo(x, y + direction * 13);
		}
		ctx.strokeStyle = "#071821";
		ctx.lineWidth = 4;
		ctx.stroke();
		ctx.strokeStyle = "#e1fff6";
		ctx.lineWidth = 2;
		ctx.stroke();
		used.push({ x, y, w: 26, h: 26 });
	}
	const candidates = parcels.filter(
		(p) => !p.dim && p.w * p.h * v.scale ** 2 * v.tilt >= 640,
	);
	candidates.sort(
		(a, b) => Number(!!b.active) - Number(!!a.active) || b.w * b.h - a.w * a.h,
	);
	const ca = Math.abs(v.ca),
		sa = Math.abs(v.sa);
	ctx.textAlign = "center";
	ctx.fillStyle = "#071821";
	for (const p of candidates) {
		if (used.length >= 48) break;
		const { x, y } = v.point(p.x + p.w / 2, p.y + p.h / 2, roof(p));
		if (x < 10 || x > v.width - 10 || y < 12 || y > v.height - 12) continue;
		// Width of a horizontal text rectangle fully inside the projected roof.
		const maxWidth = (height: number) =>
			Math.min(
				(p.w * v.scale - (sa * height) / v.tilt) / Math.max(0.0001, ca),
				(p.h * v.scale - (ca * height) / v.tilt) / Math.max(0.0001, sa),
				2 * Math.min(x, v.width - x),
			) - 12;
		if (maxWidth(16) < 28) continue;
		const large = p.w * p.h > 200000 && maxWidth(50) >= 110;
		const preferred = large
			? Math.min(28, v.width * 0.03, Math.max(13, maxWidth(50) / 9))
			: Math.max(10, Math.min(16, v.width * 0.0165));
		const sub = p.group ? `${p.group} · ${p.size}` : `${p.size} · ${p.share}`;
		// Offer one compact text size before dropping the title on a
		// foreshortened parcel. Keep the group plate inside its own roof.
		const measure = (fs: number) => {
			const subSize = Math.max(10, Math.min(17, fs * 0.77));
			const available = maxWidth(fs * 2.72) - (p.group ? 18 : 0);
			ctx.font = font(subSize, 530);
			const subWidth = ctx.measureText(sub).width;
			ctx.font = font(fs);
			const full =
				subWidth <= available &&
				(large || ctx.measureText(p.name).width <= available);
			return { fs, subSize, available, subWidth, full };
		};
		const normal = measure(preferred);
		const { fs, subSize, available, subWidth, full } =
			normal.full || preferred <= 13 ? normal : measure(13);
		let h = fs * 2.72;
		if (!full) {
			h = 17;
			ctx.font = font(11.5);
		}
		const title = full
			? truncate(ctx, p.name, available)
			: p.group
				? p.name
				: p.size;
		let w = Math.max(full ? subWidth : 0, ctx.measureText(title).width);
		if (p.group && full)
			w = Math.min(available, Math.max(w, sub.length * subSize * 0.54)) + 18;
		if (w > maxWidth(h) || y < h / 2 || y + h / 2 > v.height) continue;
		if (
			used.some(
				(b) =>
					2 * Math.abs(b.x - x) < b.w + w + 6 &&
					2 * Math.abs(b.y - y) < b.h + h + 6,
			)
		)
			continue;
		if (!p.active && v.relief && active.length && pick(parcels, v, x, y) !== p)
			continue;
		used.push({ x, y, w, h });
		if (full) {
			if (p.group) {
				ctx.beginPath();
				ctx.roundRect(x - w / 2, y - h / 2, w, h, 8);
				ctx.fillStyle = p.color;
				ctx.fill();
				ctx.fillStyle = "#071821";
			}
			ctx.fillText(title, x, y - fs * 0.06);
			ctx.font = font(subSize, 530);
			ctx.fillText(sub, x, y + subSize * 1.35);
		} else ctx.fillText(title, x, y + 4);
	}
}
