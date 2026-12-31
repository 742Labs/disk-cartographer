import {
	BoxGeometry,
	InstancedBufferAttribute,
	InstancedBufferGeometry,
	Matrix4,
	Mesh,
	OrthographicCamera,
	Scene,
	ShaderMaterial,
	Vector3,
	WebGLRenderer,
} from "three";
import { heightScale, world, type Parcel, type Projection } from "./camera";

// One draw for the foundation and all visible boxes. The inset is a stroke
// expressed in CSS pixels, independent of the attributed footprint.
const vertexShader = `
attribute vec4 bounds;
attribute vec4 tint;
attribute vec4 flags;
uniform vec2 extent;
uniform float scale;
uniform float rise;
uniform float hover;
varying vec2 local;
varying vec2 span;
varying vec3 face;
varying vec4 colorLight;
varying vec4 state;
varying float highlight;
void main() {
  bool base = gl_InstanceID == 0;
  float gap = base ? 0. : min(min(3.1, 1.8/scale), min(bounds.z, bounds.w)*.1);
  span = bounds.zw - 2.*gap;
  local = (position.xz + .5)*span;
  vec2 xz = bounds.xy + gap + local - extent*.5;
  float h = base ? position.y - 3.5 : (position.y+.5)*(36.+19.*flags.x);
  face = normal;
  colorLight = tint;
  state = flags;
  highlight = float(gl_InstanceID) == hover ? 1. : 0.;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(xz.x, h*rise, xz.y, 1.);
}`;

// Surface decoration is procedural. Isolines identify large individual
// parcels and a mosaic marks grouped siblings. Neither encodes more bytes.
const fragmentShader = `
uniform float dpr;
varying vec2 local;
varying vec2 span;
varying vec3 face;
varying vec4 colorLight;
varying vec4 state;
varying float highlight;

float contour() {
  vec2 p = (local - span*vec2(.86,.14)) / vec2(1.23,1.);
  float a = atan(p.y,p.x);
  float r = length(p);
  float i = 0.;
  for(int j = 0; j < 2; j++) {
    float wave = 1. + .079*sin(3.*a+.01*i) + .041*cos(6.*a-.045*i) + .021*sin(8.*a+.05*i);
    i = (r/wave-45.)/19.;
  }
  float n = floor(i+.5);
  float aa = max(fwidth(i),.001);
  float weight = mod(n,5.) == 0. ? .1 : .07;
  float line = 1.-smoothstep(0., max(aa,weight), abs(i-n));
  return step(0.,n)*step(n,27.)*line*min(1.,weight/aa);
}
vec3 mosaic(vec3 color) {
  vec2 grid = local/span * max(vec2(5.,4.),floor(span/34.+.5));
  vec2 cell = floor(grid);
  float a = mod(cell.y*117.+cell.x*29.+cell.y*cell.x*31.,37.);
  vec3 tint = a>23. ? vec3(.72,1.,.98) : vec3(.067,.149,.23);
  vec2 dist = (.5-abs(fract(grid)-.5))/max(fwidth(grid),vec2(.0001))/dpr;
  float line = 1.-smoothstep(0.,1.,min(dist.x,dist.y));
  return mix(mix(color,tint,mod(a,11.)*.014),vec3(.1,.2,.3),.32*line);
}
void main() {
  vec3 color = colorLight.rgb;
  if (colorLight.a < 0.) {
    gl_FragColor = vec4(.061,.11,.17,1.);
    return;
  }
  if (face.y > .5) {
    float gradient = dot(local/span,vec2(.44,.56));
    color *= colorLight.a * mix(1.07,.85,gradient);
    if (state.z > .5) color = mosaic(color);
    else if (span.x*span.y > 220000.) color = mix(color,vec3(.04,.41,.37),contour()*.22);
    vec2 pixel = max(fwidth(local),vec2(.0001))*dpr;
    vec4 dist = vec4(local,span-local)/pixel.xyxy;
    vec4 edge = mod(floor(state.w / vec4(1.,2.,4.,8.)),2.);
    bool outlined = max(state.x,highlight) > .5;
    dist -= outlined ? vec4(2.) : vec4(.52)+.77*edge;
    float nearest = min(min(dist.x,dist.y),min(dist.z,dist.w));
    vec3 stroke = outlined ? vec3(.89,1.,.966) : colorLight.rgb*1.15;
    color = mix(stroke,color,smoothstep(-.5,.5,nearest));
  } else {
    color *= abs(face.x)>.5 ? .6 : (face.z>0. ? .47 : .43);
  }
  gl_FragColor = vec4(mix(color,vec3(.085,.15,.22),state.y*.76),1.);
}`;

export function brightness(p: Parcel) {
	return p.active ? 1.08 : 0.94 - ((Math.abs(p.id) * 37) % 5) * 0.038;
}

function boxes(parcels: readonly Parcel[]) {
	const geometry = new InstancedBufferGeometry();
	const cube = new BoxGeometry(1, 1, 1);
	geometry.setIndex(cube.index);
	geometry.setAttribute("position", cube.getAttribute("position"));
	geometry.setAttribute("normal", cube.getAttribute("normal"));
	geometry.instanceCount = parcels.length + 1;
	const bounds = new InstancedBufferAttribute(
		new Float32Array(geometry.instanceCount * 4),
		4,
	);
	const tint = new InstancedBufferAttribute(
		new Float32Array(geometry.instanceCount * 4),
		4,
	);
	const flags = new InstancedBufferAttribute(
		new Float32Array(geometry.instanceCount * 4),
		4,
	);
	bounds.setXYZW(0, -3, -3, world.width + 6, world.height + 6);
	tint.setXYZW(0, 0, 0, 0, -1);
	parcels.forEach((p, i) => {
		const hex = Number.parseInt(p.color.slice(1), 16);
		bounds.setXYZW(i + 1, p.x, p.y, p.w, p.h);
		tint.setXYZW(
			i + 1,
			(hex >> 16) / 255,
			((hex >> 8) & 255) / 255,
			(hex & 255) / 255,
			brightness(p),
		);
		flags.setXYZW(
			i + 1,
			p.active ? 1 : 0,
			p.dim ? 1 : 0,
			p.group ? 1 : 0,
			p.boundary ?? 0,
		);
	});
	geometry.setAttribute("bounds", bounds);
	geometry.setAttribute("tint", tint);
	geometry.setAttribute("flags", flags);
	return geometry;
}

export function makeTerrain(canvas: HTMLCanvasElement) {
	const context = canvas.getContext("webgl2", { antialias: true, alpha: true });
	if (!context) return null;

	const renderer = new WebGLRenderer({
		canvas,
		context,
		alpha: true,
		antialias: true,
	});
	let shaderError = false;
	renderer.debug.onShaderError = () => {
		shaderError = true;
	};
	const camera = new OrthographicCamera(-1, 1, 1, -1, 1, 4000);
	const scene = new Scene();
	const uniforms = {
		extent: { value: [world.width, world.height] },
		scale: { value: 1 },
		rise: { value: heightScale },
		dpr: { value: 1 },
		hover: { value: -1 },
	};
	const material = new ShaderMaterial({
		vertexShader,
		fragmentShader,
		uniforms,
	});
	let last: readonly Parcel[] = [];
	const mesh = new Mesh(boxes(last), material);
	// The source unit cube's bounds do not include the instanced layout.
	// Off-screen geometry is clipped in hardware before rasterization.
	mesh.frustumCulled = false;
	scene.add(mesh);
	const orientation = new Matrix4();
	const back = new Vector3(),
		up = new Vector3(),
		right = new Vector3();
	return {
		render(
			parcels: readonly Parcel[],
			view: Projection,
			dpr: number,
			hover: Parcel | undefined,
		) {
			if (context.isContextLost()) return false;
			if (parcels !== last) {
				mesh.geometry.dispose();
				mesh.geometry = boxes(parcels);
				last = parcels;
			}
			const { width, height, ca, sa, tilt, relief, scale, cx, cy } = view;
			if (
				canvas.width !== Math.floor(width * dpr) ||
				canvas.height !== Math.floor(height * dpr)
			) {
				renderer.setDrawingBufferSize(width, height, dpr);
			}
			uniforms.dpr.value = dpr;
			uniforms.scale.value = scale;
			uniforms.hover.value = hover ? parcels.indexOf(hover) + 1 : -1;
			camera.left = -cx / scale;
			camera.right = (width - cx) / scale;
			camera.top = cy / scale;
			camera.bottom = (cy - height) / scale;
			camera.updateProjectionMatrix();
			// XZ is the ground. This orthonormal basis also works directly overhead.
			const cosPitch = relief / heightScale;
			back.set(sa * cosPitch, tilt, ca * cosPitch);
			right.set(ca, 0, -sa);
			up.set(-sa * tilt, cosPitch, -ca * tilt);
			camera.quaternion.setFromRotationMatrix(
				orientation.makeBasis(right, up, back),
			);
			camera.position.copy(back).multiplyScalar(2000);
			renderer.render(scene, camera);
			return !shaderError;
		},
		dispose() {
			mesh.geometry.dispose();
			material.dispose();
			renderer.dispose();
		},
	};
}
