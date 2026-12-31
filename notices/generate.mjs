// Run from the project root after frozen pnpm install and locked cargo fetch.
// No network requests. The shipped text is identical on both target platforms.
import { execFileSync } from "node:child_process";
import {
	readdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const read = (file) => readFileSync(file, "utf8");
const parse = (file) => JSON.parse(read(file));
const clean = (text) =>
	text
		.replace(/\r\n/g, "\n")
		.replace(/[ \t]+$/gm, "")
		.trim();
const extra = (name) => read(join("notices/upstream", `${name}.txt`));
const licenses = new Map();
const index = [];

function add(label, expression, url, documents) {
	const ids = new Set();
	for (const document of documents) {
		const body = clean(document);
		if (!body || body.includes("\uFFFD"))
			throw Error(`Invalid text for ${label}`);
		if (!licenses.has(body)) licenses.set(body, licenses.size + 1);
		ids.add(licenses.get(body));
	}
	if (!ids.size) throw Error(`Missing license for ${label}`);
	index.push(
		`${label}  |  ${expression}  |  ${[...ids].join(", ")}`,
		`    ${url}`,
	);
}

function section(label) {
	index.push("", label, "-".repeat(label.length));
}

const isNotice = (name) =>
	/^(licen[cs]e|unlicense|copyright|notice|copying)([._-]|$)/i.test(name);
const notices = (root) =>
	readdirSync(root)
		.filter(isNotice)
		.sort()
		.map((name) => read(join(root, name)));

section("Web interface");
const app = parse("package.json");
const nodePackages = new Set();
function frontend(root) {
	const { name, version, dependencies, license } = parse(
		join(root, "package.json"),
	);
	const key = `${name} ${version}`;
	if (nodePackages.has(key)) return;
	nodePackages.add(key);
	const docs =
		name === "vite"
			? [
					read(join(root, "LICENSE.md")).split(
						"# Licenses of bundled dependencies",
					)[0],
				]
			: notices(root);
	add(key, license, `https://www.npmjs.com/package/${name}/v/${version}`, docs);
	// Include the generated module loader and runtime helpers. Build tools
	// themselves and their private dependencies are not part of the app.
	const children =
		name === "vite"
			? ["rolldown"]
			: name === "rolldown"
				? []
				: Object.keys(dependencies || {}).sort();
	for (const dep of children) {
		const dirs = createRequire(join(root, "package.json")).resolve.paths(dep);
		const parent = dirs.find((d) => {
			try {
				return parse(join(d, dep, "package.json")).name === dep;
			} catch {
				return false;
			}
		});
		if (!parent) throw Error(`Missing npm dependency ${dep}`);
		frontend(realpathSync(join(parent, dep)));
	}
}
for (const dep of [...Object.keys(app.dependencies), "vite"].sort()) {
	frontend(realpathSync(join("node_modules", dep)));
}

section(
	"Rust dependencies for Windows and Linux, including build dependencies",
);
const cargo = (cmd, ...args) =>
	execFileSync(
		"cargo",
		[
			cmd,
			"--manifest-path",
			"src-tauri/Cargo.toml",
			"--locked",
			"--offline",
			"--features",
			"tauri/custom-protocol",
			...args,
		],
		{ encoding: "utf8", maxBuffer: 128 * 1024 * 1024 },
	);
const active = new Set();
for (const target of ["x86_64-pc-windows-msvc", "x86_64-unknown-linux-gnu"]) {
	for (const line of cargo(
		"tree",
		"--prefix",
		"none",
		"--edges",
		"normal,build",
		"--target",
		target,
	).split("\n")) {
		if (line.trim()) active.add(line.trim().split(" ").slice(0, 2).join(" "));
	}
}
const { packages } = JSON.parse(cargo("metadata", "--format-version", "1"));
const crates = packages.filter(
	(p) => active.delete(`${p.name} v${p.version}`) && p.source,
);
if (active.size) throw Error("Unresolved Cargo package in target graph");
const directory = (name) =>
	dirname(crates.find((p) => p.name === name).manifest_path);
function supplemental(name, version) {
	// These crates omit workspace licenses in their registry archives.
	// The source of each additional text is recorded in THIRD_PARTY.md.
	switch (`${name} ${version}`) {
		case "alloc-stdlib 0.3.0":
			return [read(join(directory("alloc-no-stdlib"), "LICENSE"))];
		case "clipboard-win 5.5.1":
			return [read(join(directory("error-code"), "LICENSE"))];
		case "selectors 0.41.0":
			return [read(join(directory("cssparser"), "LICENSE"))];
		case "dlopen2 0.8.2":
		case "dlopen2_derive 0.4.3":
			return [extra("dlopen2-LICENSE")];
		case "webview2-com 0.39.1":
		case "webview2-com-sys 0.39.1":
		case "webview2-com-macros 0.8.1":
			return [extra("webview2-rs-LICENSE")];
		case "regex-syntax 0.8.12":
			return [
				read(join(directory(name), "src/unicode_tables/LICENSE-UNICODE")),
			];
		default:
			return [];
	}
}

const mpl = [];
for (const pkg of crates) {
	const { name, version, license, manifest_path } = pkg;
	if (!pkg.source.startsWith("registry+") || !license)
		throw Error(`Review source of ${name}`);
	const url = `https://crates.io/api/v1/crates/${name}/${version}/download`;
	add(`${name} ${version}`, license, url, [
		...notices(dirname(manifest_path)),
		...supplemental(name, version),
	]);
	if (license === "MPL-2.0") mpl.push(name);
}

section("Toolchain and platform components");
add(
	"Rust standard library",
	"MIT OR Apache-2.0",
	"https://doc.rust-lang.org/stable/COPYRIGHT-library.html",
	[extra("rust-LICENSE-MIT")],
);
add(
	"WebView2 SDK loader 1.0.3800.47",
	"Microsoft SDK license and notices",
	"https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47",
	[extra("WebView2-1.0.3800.47"), extra("WebView2-1.0.3800.47-NOTICE")],
);
add(
	"NSIS 3.13 and Modern UI 2",
	"NSIS terms including LZMA exception",
	"https://sourceforge.net/projects/nsis/files/NSIS%203/3.13/",
	[extra("NSIS-3.13-COPYING"), extra("Modern-UI-2-LICENSE")],
);
add(
	"nsis_tauri_utils 0.6.1",
	"MIT OR Apache-2.0",
	"https://github.com/tauri-apps/nsis-tauri-utils",
	[extra("nsis_tauri_utils-0.6.1-LICENSE-MIT")],
);

const lines = [
	`Disk Cartographer ${app.version} | Third-party software notices`,
	"",
	"Each entry gives the component, upstream license expression and notice numbers.",
	"Identical texts appear once. Several upstream packages offer multiple licenses.",
	"Some entries apply only to one platform or to code generation and packaging.",
	"These notices cover third-party components only.",
	"",
	"The following unmodified crates use the Mozilla Public License 2.0.",
	`${mpl.join(", ")}.`,
	"Obtain their exact source archives using the download links in the index.",
	...index,
];
for (const [body, number] of licenses) {
	lines.push("", "=".repeat(72), `Notice ${number}`, "=".repeat(72), "", body);
}
const output = `${lines.join("\n")}\n`;
const file = "notices/THIRD-PARTY.txt";
if (output.includes(resolve("."))) throw Error("Local path in notices");
if (process.argv.includes("--check")) {
	if (read(file).replace(/\r\n/g, "\n") !== output)
		throw Error(`Refresh ${file}`);
} else {
	writeFileSync(file, output);
}
console.log(
	nodePackages.size +
		" frontend packages, " +
		crates.length +
		" Rust packages, " +
		licenses.size +
		" notice texts.",
);
