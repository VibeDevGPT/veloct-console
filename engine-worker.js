import init, { analyze, engine_info, position_fen } from "./engine/veloct.js";

let ready = false;
let booting;
let activeRequestId = null;

self.__veloct_output = (output) => {
  for (const line of String(output).split(/\r?\n/)) {
    if (activeRequestId && line.startsWith("info ")) {
      self.postMessage({ type: "info", id: activeRequestId, line });
    }
  }
};

self.onmessage = async ({ data }) => {
  if (!["analyze", "init", "position"].includes(data.type)) return;
  try {
    if (!ready) {
      booting ||= init();
      await booting;
      ready = true;
      self.postMessage({ type: "ready", info: engine_info() });
    }
    if (data.type === "init") return;
    if (data.type === "position") {
      self.postMessage({
        type: "position",
        id: data.id,
        gameId: data.gameId,
        moves: data.moves,
        fen: position_fen(data.fen, data.moves),
      });
      return;
    }
    activeRequestId = data.id;
    const result = JSON.parse(analyze(data.fen, data.moves, data.limitType, data.limitValue));
    activeRequestId = null;
    self.postMessage({ type: "result", id: data.id, moves: data.moves, result });
  } catch (error) {
    activeRequestId = null;
    self.postMessage({
      type: data.type === "position" ? "position-error" : "error",
      id: data.id,
      message: error?.message || String(error),
    });
  }
};
