// Every name a file uses is declared in it or is the browser's own: a const removed with a screen, still used by another,
// builds fine and throws only when that screen opens (found 2026-12-31: the Welcome Guide's icons in Create a Room).
//   node tools/test-undeclared-names.mjs
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseAst as parse } from "vite";

const root = fileURLToPath(new URL("..", import.meta.url)).replace(/\/$/, "");
const globals = new Set([...Object.getOwnPropertyNames(globalThis), "window","document","localStorage","sessionStorage","location","history","navigator","indexedDB","caches","self","arguments","undefined","HTMLElement","HTMLInputElement","HTMLTextAreaElement","HTMLButtonElement","HTMLImageElement","HTMLSelectElement","HTMLCanvasElement","Element","Node","Image","FileReader","File","CSS","getComputedStyle","requestAnimationFrame","cancelAnimationFrame","requestIdleCallback","cancelIdleCallback","MutationObserver","ResizeObserver","IntersectionObserver","MediaRecorder","Notification","Audio","AudioContext","matchMedia","createImageBitmap","OffscreenCanvas","ClipboardItem","DOMParser","XMLSerializer","KeyboardEvent","PointerEvent","MouseEvent","IDBKeyRange","Path2D","VideoDecoder","ImageDecoder","BarcodeDetector","screen","Worker","AudioEncoder","AudioData","PublicKeyCredential","alert","confirm","innerWidth","innerHeight","devicePixelRatio","HTMLVideoElement","HTMLAudioElement","DataTransfer","getSelection","ImageData","SVGElement","NodeFilter","visualViewport","scrollTo","scrollY","InputEvent",
  "__K_TESTNET_ONLY__"]);
const missing = [];
let files = 0;
for (const dir of ["ui","engine","engine/kachat-names"]) for (const f of readdirSync(`${root}/${dir}`)) {
  if (!f.endsWith(".js")) continue;
  files += 1;
  const code = readFileSync(`${root}/${dir}/${f}`, "utf8");
  const ast = parse(code);
  const declared = new Set(), used = new Map();
  const pat = (p) => { if (!p) return; if (p.type === "Identifier") declared.add(p.name); else if (p.type === "ObjectPattern") p.properties.forEach((x) => pat(x.type === "RestElement" ? x.argument : x.value)); else if (p.type === "ArrayPattern") p.elements.forEach(pat); else if (p.type === "AssignmentPattern") pat(p.left); else if (p.type === "RestElement") pat(p.argument); };
  const walk = (n, parent, key) => {
    if (!n || typeof n !== "object") return;
    if (Array.isArray(n)) { for (const x of n) walk(x, parent, key); return; }
    if (!n.type) return;
    if (n.type === "VariableDeclarator") pat(n.id);
    if (/Function/.test(n.type)) { if (n.id) pat(n.id); (n.params || []).forEach(pat); }
    if (/^Class/.test(n.type) && n.id) pat(n.id);
    if (n.type === "CatchClause") pat(n.param);
    if (/^Import.*Specifier$/.test(n.type)) { pat(n.local); return; }
    if (n.type === "ExportSpecifier" || n.type === "ImportAttribute") return;
    if (n.type === "Identifier") {
      if (parent.type === "MemberExpression" && key === "property" && !parent.computed) return;
      if (parent.type === "Property" && key === "key" && !parent.computed) return;
      if (/^(MethodDefinition|PropertyDefinition)$/.test(parent.type) && key === "key" && !parent.computed) return;
      if (/Label|Break|Continue/.test(parent.type)) return;
      if (parent.type === "MetaProperty") return;
      if (!used.has(n.name)) used.set(n.name, n.start); return;
    }
    for (const k of Object.keys(n)) if (k !== "type" && k !== "start" && k !== "end") walk(n[k], n, k);
  };
  walk(ast, {}, "");
  for (const [name, at] of used) if (!declared.has(name) && !globals.has(name)) missing.push(`${dir}/${f}:${code.slice(0, at).split("\n").length} ${name}`);
}
assert.ok(files > 200, `${files} files read`);
assert.deepEqual(missing, [], "names used and never declared");
console.log(`${files} files: every name is declared`);
