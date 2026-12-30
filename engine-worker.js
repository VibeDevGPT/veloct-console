import init, { analyze, engine_info } from "./engine/veloct.js";

let ready = false;
let booting;

self.onmessage = async ({ data }) => {
  if (data.type !== "analyze" && data.type !== "init") return;
  try {
    if (!ready) {
      booting ||= init();
      await booting;
      ready = true;
      self.postMessage({ type: "ready", info: engine_info() });
    }
    if (data.type === "init") return;
    const result = JSON.parse(analyze(data.fen, data.moves, data.depth));
    self.postMessage({ type: "result", id: data.id, moves: data.moves, result });
  } catch (error) {
    self.postMessage({ type: "error", id: data.id, message: error?.message || String(error) });
  }
};
