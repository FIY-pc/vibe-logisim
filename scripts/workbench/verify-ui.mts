import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { build } from "esbuild";

const root = fileURLToPath(new URL("../../", import.meta.url));
const jsdom = createRequire(path.join(root, "package.json")).resolve("jsdom");
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "vibe-ui-check-"));
const turnsOnly = process.argv.includes("--turns");
const updatesOnly = process.argv.includes("--updates");
const classroomOnly = process.argv.includes("--classroom");
const focused = turnsOnly || updatesOnly || classroomOnly;
try {
  const entry = path.join(temp, "entry.tsx");
  if (focused) {
    const [file, run] = classroomOnly
      ? ["classroom", "verifyClassroomUI"]
      : updatesOnly
        ? ["updates", "verifyUpdates"]
        : ["conversation-turns", "verifyConversationTurns"];
    const source = path.join(root, "scripts/workbench/ui", file + ".tsx");
    await fs.writeFile(
      entry,
      `import { ${run} } from ${JSON.stringify(source)};\nawait ${run}();process.exit(0);`,
    );
  }
  await build({
    entryPoints: focused
      ? { scenarios: entry }
      : {
          scenarios: path.join(root, "scripts/workbench/ui/scenarios.tsx"),
          sourceEditor: path.join(
            root,
            "scripts/workbench/ui/source-editor.tsx",
          ),
        },
    define: {
      "import.meta.env.VITE_CLASSROOM_ENABLED": JSON.stringify(
        String(classroomOnly),
      ),
    },
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "automatic",
    // jsdom checks behavior. The browser suite checks CSS and geometry.
    loader: { ".css": "empty" },
    nodePaths: [
      path.join(root, "apps/workbench/node_modules"),
      path.join(root, "node_modules"),
    ],
    outdir: temp,
    outExtension: { ".js": ".mjs" },
    plugins: [
      {
        name: "host-fixture",
        setup(builder) {
          builder.onLoad({ filter: /[\\/]shared[\\/]transport\.ts$/ }, () => ({
            contents:
              "import {createClient} from '../../../../sdk/typescript/index.ts';export const workbench=createClient({request:(v)=>globalThis.__command(v)});export const command=workbench.request;export const desktop=()=>globalThis.__desktop??false;export const openPath=async()=>null;export const savePath=async()=>null;",
          }));
          builder.onLoad(
            { filter: /@tauri-apps[\\/]plugin-dialog[\\/].*\.js$/ },
            () => ({
              contents:
                "export const open=async()=>globalThis.__pickedFiles??null;export const save=async()=>globalThis.__saveTarget??null;",
            }),
          );
          builder.onLoad(
            { filter: /@tauri-apps[\\/]api[\\/]core\.js$/ },
            () => ({
              contents:
                "export class Channel{};export const invoke=(name,args)=>globalThis.__nativeInvoke ? globalThis.__nativeInvoke(name,args) : window.__TAURI_INTERNALS__.invoke(name,args);",
            }),
          );
          builder.onLoad(
            { filter: /@tauri-apps[\\/]api[\\/]event\.js$/ },
            () => ({
              contents:
                "export const listen=async(name,handler)=>globalThis.__nativeListen?.(name,handler)??(()=>{});",
            }),
          );
          builder.onLoad(
            { filter: /@tauri-apps[\\/]api[\\/]webview\.js$/ },
            () => ({
              contents:
                "export const getCurrentWebview=()=>({onDragDropEvent:async(handler)=>{const handlers=globalThis.__fileDropHandlers??=new Set();handlers.add(handler);globalThis.__fileDropHandler=(event)=>{for(const callback of handlers)callback(event)};return ()=>{handlers.delete(handler);if(!handlers.size)delete globalThis.__fileDropHandler}}});",
            }),
          );
          builder.onLoad({ filter: /[\\/]shared[\\/]events\.ts$/ }, () => ({
            contents:
              "export const subscribeEvents=(fn)=>globalThis.__subscribe(fn);",
          }));
          builder.onLoad({ filter: /[\\/]workspace[\\/]pdf\.ts$/ }, () => ({
            contents:
              "export const openPdf=async()=>{throw new Error('PDF is not rendered under jsdom')};export const pageText=async()=>'';",
          }));
        },
      },
    ],
  });
  await fs.writeFile(
    path.join(temp, "setup.mjs"),
    `
import {JSDOM} from ${JSON.stringify(pathToFileURL(jsdom).href)};
const dom=new JSDOM('<div id="root"></div>',{url:'http://localhost/'});
// DOM helpers call EventTarget.prototype methods directly on jsdom elements.
globalThis.EventTarget=dom.window.EventTarget;
Object.assign(globalThis,{window:dom.window,document:dom.window.document,localStorage:dom.window.localStorage,sessionStorage:dom.window.sessionStorage,FormData:dom.window.FormData,HTMLElement:dom.window.HTMLElement,HTMLTextAreaElement:dom.window.HTMLTextAreaElement,HTMLDialogElement:dom.window.HTMLDialogElement,HTMLFormElement:dom.window.HTMLFormElement,HTMLButtonElement:dom.window.HTMLButtonElement,HTMLInputElement:dom.window.HTMLInputElement,HTMLSelectElement:dom.window.HTMLSelectElement,HTMLSpanElement:dom.window.HTMLSpanElement,HTMLDivElement:dom.window.HTMLDivElement,SVGElement:dom.window.SVGElement,Element:dom.window.Element,Node:dom.window.Node,Text:dom.window.Text,DocumentFragment:dom.window.DocumentFragment,MutationObserver:dom.window.MutationObserver,getComputedStyle:dom.window.getComputedStyle.bind(dom.window),Event:dom.window.Event,CustomEvent:dom.window.CustomEvent,MouseEvent:dom.window.MouseEvent,KeyboardEvent:dom.window.KeyboardEvent,FocusEvent:dom.window.FocusEvent,devicePixelRatio:1,IS_REACT_ACT_ENVIRONMENT:true,requestAnimationFrame:(fn)=>setTimeout(fn,0),cancelAnimationFrame:(id)=>clearTimeout(id)});
// jsdom has no PointerEvent; the shared Select reads pointerType off it.
if(!dom.window.PointerEvent){dom.window.PointerEvent=class PointerEvent extends dom.window.MouseEvent{constructor(type,init={}){super(type,init);this.pointerType=init.pointerType??'mouse';this.pointerId=init.pointerId??1}}}
globalThis.PointerEvent=dom.window.PointerEvent;
Object.defineProperty(globalThis,'navigator',{value:dom.window.navigator,configurable:true});
// A context menu anchors to a rectangle at the pointer.
globalThis.DOMRect=dom.window.DOMRect;
globalThis.NodeFilter=dom.window.NodeFilter;
globalThis.Window=dom.window.Window;
globalThis.innerHeight=dom.window.innerHeight;
// jsdom has no text layout; these stubs support lifecycle tests, not geometry proof.
dom.window.Range.prototype.getClientRects=()=>[];
dom.window.Range.prototype.getBoundingClientRect=()=>new DOMRect();
globalThis.ResizeObserver=dom.window.ResizeObserver=class{constructor(fn){this.fn=fn}observe(target){this.fn([{target,contentRect:{width:600,height:400},borderBoxSize:[{inlineSize:0,blockSize:0}]}])}unobserve(){}disconnect(){}};
// Radix measures form controls through window's animation frames.
dom.window.requestAnimationFrame=globalThis.requestAnimationFrame;dom.window.cancelAnimationFrame=globalThis.cancelAnimationFrame;
// Synthetic drags land on the mounted canvas unless a scenario supplies
// a hit map. The browser suite checks actual bounds and off-canvas releases.
document.elementFromPoint=()=>document.querySelector('.canvas');
// The editor picture paints through Canvas2D, which jsdom does not have.
dom.window.HTMLCanvasElement.prototype.getContext=()=>null;
HTMLElement.prototype.scrollIntoView=()=>{};HTMLElement.prototype.setPointerCapture=()=>{};HTMLElement.prototype.releasePointerCapture=()=>{};HTMLElement.prototype.hasPointerCapture=()=>false;
HTMLDialogElement.prototype.showModal=function(){this.open=true};HTMLDialogElement.prototype.close=function(){this.open=false};
if (process.argv[2] === 'sourceEditor') {
  const {verifySourceEditor} = await import('./sourceEditor.mjs');
  await verifySourceEditor();
  process.exit(0);
}
await import('./scenarios.mjs');
`,
  );
  // A failed DOM identity assertion can otherwise inspect the entire React
  // object graph. Keep a bad test from exhausting the developer's machine.
  // Rendering two large XML documents in jsdom needs a fresh heap. Keep
  // the same cap and release it before mounting the workbench scenarios.
  for (const suite of focused ? ["scenarios"] : ["sourceEditor", "scenarios"])
    execFileSync(
      process.execPath,
      ["--max-old-space-size=768", path.join(temp, "setup.mjs"), suite],
      {
        stdio: "inherit",
        // The classroom scenario waits on a one-second grading poller.
        timeout: turnsOnly || updatesOnly ? 60000 : 240000,
        killSignal: "SIGKILL",
      },
    );
} finally {
  await fs.rm(temp, { recursive: true, force: true });
}
