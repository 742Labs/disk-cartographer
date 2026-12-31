// A test-only bridge. The same Rust snapshot code handles every UI query.
// The production bundle contains neither this server nor a fixture switch.
import { createServer } from "vite";
import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import process from "node:process";

execFileSync(
	"cargo",
	[
		"build",
		"--manifest-path",
		"src-tauri/core/Cargo.toml",
		"--example",
		"fixture",
	],
	{ stdio: "inherit" },
);
const fixture = spawn(
	"src-tauri/core/target/debug/examples/fixture" +
		(process.platform === "win32" ? ".exe" : ""),
);
const pending = [];
createInterface({ input: fixture.stdout }).on("line", (line) =>
	pending.shift()?.end(line),
);
fixture.stderr.pipe(process.stderr);

const script = `
let serial=0
window.calls=[]
window.__TAURI_INTERNALS__={
 transformCallback:()=>0,
 invoke:async(name,args)=>{
 window.calls.push([name,args])
 if(name==='choices')return {drives:[],documents:true,windows:true}
 if(name==='begin')return ++serial
 if(name==='scan')return
 if(name==='query'){
 const many=new URL(location.href).searchParams.get('fixture')==='many'
 const response=await fetch('/__fixture',{method:'POST',body:JSON.stringify({many,query:args.request})})
 const value=await response.json()
 if(value.error)throw Error(value.error)
 return value
 }
 if(name==='file_action')return {message:'Test action',refresh:false}
 }
}`;
const server = await createServer({
	server: { port: 1421, strictPort: true, host: "127.0.0.1", watch: null, hmr: false },
	plugins: [
		{
			name: "fixture",
			transformIndexHtml: () => [
				{ tag: "script", children: script, injectTo: "head-prepend" },
			],
			configureServer(server) {
				server.middlewares.use("/__fixture", (req, res) => {
					let raw = "";
					req.on("data", (chunk) => {
						raw += chunk;
					});
					req.on("end", () => {
						if (req.method !== "POST" || raw.length > 32000) {
							res.writeHead(400);
							res.end();
							return;
						}
						pending.push(res);
						fixture.stdin.write(raw.replaceAll("\n", "") + "\n");
					});
				});
			},
		},
	],
});
await server.listen();
