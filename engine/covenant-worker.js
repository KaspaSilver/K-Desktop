// Started by engine/covenant-work.js for one sum: { kind, input } in, { value } or { error } out.
import { covenantWork } from "./covenant-work.js";

self.onmessage = ({ data }) => {
  try { self.postMessage({ value: covenantWork(data.kind, data.input) }); } catch (error) { self.postMessage({ error: error?.message || String(error) }); }
};
