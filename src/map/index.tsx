import { useLayoutEffect, useRef, type ReactNode } from "react";
import { pick, project, type Camera, type Parcel } from "./camera";
import { controls } from "./controls";
import { flatMap, labels } from "./overlay";
import { makeTerrain } from "./terrain";

export {
	adjust,
	initialCamera,
	focus,
	type Camera,
	type Parcel,
	type Command,
} from "./camera";

interface TerrainProps {
	parcels: readonly Parcel[];
	camera: Camera;
	scope?: string;
	selectedId?: number | null;
	fallback?: boolean;
	onCamera: (camera: Camera) => void;
	onSelect: (id: number) => void;
	onEnter: (id: number) => void;
	onFallback: () => void;
	children?: ReactNode;
}

function attach(
	surface: HTMLDivElement,
	gpu: HTMLCanvasElement,
	overlay: HTMLCanvasElement,
	tip: HTMLDivElement,
) {
	const context = overlay.getContext("2d");
	if (!context) throw new Error("Canvas is unavailable");
	const ctx = context;
	let terrain: ReturnType<typeof makeTerrain>;
	let failed = false;
	let props: TerrainProps;
	let view: ReturnType<typeof project>;
	let hover: Parcel | undefined;
	function fallback() {
		return !!props.fallback || failed;
	}
	function camera() {
		return fallback() ? { ...props.camera, flat: true } : props.camera;
	}
	function disable() {
		if (failed) return;
		failed = true;
		terrain?.dispose();
		terrain = null;
		props.onFallback();
	}
	function lost(e: Event) {
		e.preventDefault();
		disable();
		draw();
	}
	gpu.addEventListener("webglcontextlost", lost);
	function draw() {
		const { clientWidth: w, clientHeight: h } = surface;
		if (!w || !h) return;
		const dpr = Math.min(3, window.devicePixelRatio || 1);
		if (
			overlay.width !== Math.floor(w * dpr) ||
			overlay.height !== Math.floor(h * dpr)
		) {
			overlay.width = Math.floor(w * dpr);
			overlay.height = Math.floor(h * dpr);
		}
		const { parcels } = props;
		view = project(camera(), w, h);
		if (!fallback()) {
			try {
				terrain ??= makeTerrain(gpu);
				if (!terrain?.render(parcels, view, dpr, hover)) disable();
			} catch {
				disable();
			}
		}
		gpu.hidden = fallback();
		surface.dataset.renderer = fallback() ? "cpu" : "webgl";
		surface.dataset.flat = String(camera().flat);
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, w, h);
		if (fallback()) {
			view = project(camera(), w, h);
			flatMap(ctx, parcels, view, hover);
		}
		labels(ctx, parcels, view);
	}
	function hit(e: PointerEvent) {
		const rect = surface.getBoundingClientRect();
		return (
			view &&
			pick(props.parcels, view, e.clientX - rect.left, e.clientY - rect.top)
		);
	}
	function clearHover() {
		tip.hidden = true;
		hover = undefined;
		surface.style.cursor = "";
	}
	const input = controls(surface, {
		camera,
		fallback,
		update: (c) => props.onCamera(c),
		select: (id) => props.onSelect(id),
		enter: (id) => props.onEnter(id),
		hit: (e) => hit(e)?.id,
		hover(e) {
			const p = e && hit(e);
			if (p !== hover) {
				clearHover();
				if (p) {
					hover = p;
					const detail = document.createElement("small");
					const scope = props.scope ? ` of ${props.scope}` : "";
					detail.textContent = [p.group, p.size, p.share + scope]
						.filter(Boolean)
						.join(" · ");
					tip.replaceChildren(document.createTextNode(p.name), detail);
					tip.hidden = false;
					surface.style.cursor = "pointer";
				}
				draw();
			}
			if (p && e) {
				tip.style.left = `${Math.max(0, Math.min(e.clientX + 15, innerWidth - tip.offsetWidth - 10))}px`;
				tip.style.top = `${Math.max(0, Math.min(e.clientY + 15, innerHeight - tip.offsetHeight - 6))}px`;
			}
		},
	});
	const resize = new ResizeObserver(draw);
	resize.observe(surface);
	window.addEventListener("resize", draw);
	return {
		update(next: TerrainProps) {
			if (
				props &&
				(props.scope !== next.scope || props.fallback !== next.fallback)
			)
				input.reset();
			const dirty =
				!props ||
				props.parcels !== next.parcels ||
				props.camera !== next.camera ||
				props.fallback !== next.fallback;
			props = next;
			if (dirty) {
				clearHover();
				draw();
			}
		},
		dispose() {
			window.removeEventListener("resize", draw);
			resize.disconnect();
			input.dispose();
			gpu.removeEventListener("webglcontextlost", lost);
			terrain?.dispose();
		},
	};
}

const fill = {
	position: "absolute",
	inset: 0,
	width: "100%",
	height: "100%",
} as const;

export function Terrain(props: TerrainProps) {
	const surface = useRef<HTMLDivElement>(null);
	const gpu = useRef<HTMLCanvasElement>(null);
	const overlay = useRef<HTMLCanvasElement>(null);
	const tip = useRef<HTMLDivElement>(null);
	const stage = useRef<ReturnType<typeof attach> | null>(null);
	useLayoutEffect(() => {
		if (surface.current && gpu.current && overlay.current && tip.current) {
			stage.current = attach(
				surface.current,
				gpu.current,
				overlay.current,
				tip.current,
			);
		}
		return () => {
			stage.current?.dispose();
		};
	}, []);
	useLayoutEffect(() => {
		stage.current?.update(props);
	});
	const c = props.camera;
	return (
		<div id="field">
			<style>
				{
					"#map[data-dragging=true]{cursor:grabbing!important}#map:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}"
				}
			</style>
			<div
				ref={surface}
				id="map"
				role="application"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: This interactive viewport needs keyboard focus for camera and folder controls.
				tabIndex={0}
				aria-label="Storage map. Drag to pan, hold the wheel and drag to rotate or tilt, scroll to zoom. Press Enter to explore. All items are available in the rankings."
				style={{
					...fill,
					touchAction: "none",
					userSelect: "none",
					filter: "drop-shadow(0 5px 12px #02071199)",
				}}
				data-angle={c.angle}
				data-pitch={c.pitch}
				data-zoom={c.zoom}
				data-pan-x={c.x}
				data-pan-y={c.y}
				onKeyDown={(e) => {
					if (
						e.key !== "Enter" ||
						e.ctrlKey ||
						e.altKey ||
						e.metaKey ||
						e.repeat
					)
						return;
					const id =
						props.selectedId ?? props.parcels.find((p) => p.active)?.id;
					if (id !== undefined) {
						e.preventDefault();
						e.stopPropagation();
						props.onEnter(id);
					}
				}}
			>
				<canvas ref={gpu} style={fill} />
				<canvas ref={overlay} style={fill} />
			</div>
			<div ref={tip} className="tip" hidden />
			{props.children}
		</div>
	);
}
