const API = "https://lichess.org/api";
const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const worker = new Worker(new URL("./engine-worker.js", import.meta.url), { type: "module" });
let analysisWorker = new Worker(new URL("./engine-worker.js", import.meta.url), { type: "module" });

const ui = {
  status: document.querySelector("#connectionStatus"),
  engineInfo: document.querySelector("#engineInfo"),
  form: document.querySelector("#connectForm"),
  token: document.querySelector("#tokenInput"),
  rememberToken: document.querySelector("#rememberToken"),
  connect: document.querySelector("#connectButton"),
  test: document.querySelector("#testButton"),
  run: document.querySelector("#runButton"),
  disconnect: document.querySelector("#disconnectButton"),
  autoAccept: document.querySelector("#autoAccept"),
  message: document.querySelector("#message"),
  activity: document.querySelector("#activityLabel"),
  games: document.querySelector("#games"),
  gameCount: document.querySelector("#gameCount"),
  analysisForm: document.querySelector("#analysisForm"),
  analysisFen: document.querySelector("#analysisFen"),
  analysisMoves: document.querySelector("#analysisMoves"),
  analysisLimit: document.querySelector("#analysisLimit"),
  analysisValue: document.querySelector("#analysisValue"),
  analysisBoard: document.querySelector("#analysisBoard"),
  analysisStatus: document.querySelector("#analysisStatus"),
  analysisBest: document.querySelector("#analysisBest"),
  analysisDepth: document.querySelector("#analysisDepth"),
  analysisNodes: document.querySelector("#analysisNodes"),
  analysisScore: document.querySelector("#analysisScore"),
  analysisEval: document.querySelector("#analysisEval"),
  analysisTime: document.querySelector("#analysisTime"),
  analysisPv: document.querySelector("#analysisPv"),
  playBestMove: document.querySelector("#playBestMove"),
  stopAnalysis: document.querySelector("#stopAnalysis"),
  undoMove: document.querySelector("#undoMove"),
  resetBoard: document.querySelector("#resetBoard"),
  promotion: document.querySelector("#promotionPiece"),
};

let token = "";
let account = null;
let running = false;
let eventAbort = null;
const games = new Map();
const challenges = new Map();
let activeSearch = null;
let analysisPending = null;
let analysisCounter = 0;
let analysisBoardRevision = 0;
let analysisCurrentFen = "";
let analysisSelectedSquare = "";
let analysisBestMove = "";
const positionRequests = new Map();

worker.postMessage({ type: "init" });
worker.addEventListener("message", ({ data }) => {
  if (data.type === "ready") ui.engineInfo.textContent = data.info;
  if (data.type === "error" && data.id === undefined) ui.engineInfo.textContent = "WASM load failed";
  if (data.type === "position") updateGameBoard(data);
  if (data.type === "position-error") {
    const game = games.get(data.gameId);
    if (game) game.error = data.message;
  }
  if (data.type === "info") updateSearchInfo(data);
  if (data.type === "result" || data.type === "error") finishSearch(data);
});
bindAnalysisWorker();
populateAnalysisLimits();
refreshAnalysisBoard();

try {
  const savedToken = localStorage.getItem("veloct-lichess-token");
  if (savedToken) {
    ui.token.value = savedToken;
    ui.rememberToken.checked = true;
    setMessage("Saved token loaded from this browser. Connect to verify it.");
  }
} catch (error) {
  ui.rememberToken.checked = false;
  setMessage(`Browser storage is unavailable: ${error.message}`, "error");
}
setInterval(() => {
  if (running) render();
}, 1000);

ui.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const supplied = ui.token.value.trim();
  if (!supplied) return;
  ui.connect.disabled = true;
  setMessage("Checking token…");
  try {
    const response = await fetch(`${API}/account`, { headers: { Authorization: `Bearer ${supplied}` } });
    if (!response.ok) throw new Error(await responseError(response));
    const user = await response.json();
    token = supplied;
    account = user;
    try {
      if (ui.rememberToken.checked) localStorage.setItem("veloct-lichess-token", supplied);
      else localStorage.removeItem("veloct-lichess-token");
    } catch (error) {
      setMessage(`Connected, but browser storage failed: ${error.message}`, "error");
    }
    ui.token.value = "";
    ui.token.placeholder = `Connected as ${user.username}`;
    ui.connect.hidden = true;
    ui.disconnect.hidden = false;
    ui.test.disabled = false;
    ui.run.disabled = false;
    setConnection(true);
    if (ui.rememberToken.checked) setMessage(`Authenticated as ${user.username}. Token remembered on this device.`, "good");
    else setMessage(`Authenticated as ${user.username}. Ready to start.`, "good");
  } catch (error) {
    setMessage(error.message || "Could not authenticate with Lichess.", "error");
  } finally {
    ui.connect.disabled = false;
  }
});

async function testBot() {
  if (!token || analysisPending) return;
  const testingToken = token;
  ui.test.disabled = true;
  setMessage("Testing Lichess account and local WASM engine…");
  try {
    const user = await api("/account");
    const result = await runAnalysis({
      fen: "startpos",
      moves: "",
      limitType: "time",
      limitValue: 200,
    });
    if (token === testingToken) {
      setMessage(`Test passed: ${user.username} · ${result.bestMove} · ${formatNumber(result.nps)} NPS`, "good");
    }
  } catch (error) {
    if (error.message !== "Analysis stopped" && token === testingToken) {
      setMessage(`Bot test failed: ${error.message || String(error)}`, "error");
    }
  } finally {
    ui.test.disabled = !token;
  }
}

function populateAnalysisLimits() {
  const options = ui.analysisLimit.value === "depth"
    ? [6, 8, 10, 12, 14, 16, 20, 24, 32].map((depth) => [depth, `Depth ${depth}`])
    : [[250, "250 ms"], [500, "500 ms"], [1000, "1 second"], [2000, "2 seconds"], [5000, "5 seconds"]];
  const selected = ui.analysisValue.value;
  ui.analysisValue.innerHTML = options
    .map(([value, label]) => `<option value="${value}">${label}</option>`)
    .join("");
  if (options.some(([value]) => String(value) === selected)) ui.analysisValue.value = selected;
  else ui.analysisValue.value = ui.analysisLimit.value === "depth" ? "12" : "1000";
}

function requestAnalysisPosition(fen, moves) {
  const id = `position-${++analysisCounter}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      positionRequests.delete(id);
      reject(new Error("Position validation timed out"));
    }, 10000);
    positionRequests.set(id, { resolve, reject, timer });
    analysisWorker.postMessage({ type: "position", id, fen, moves });
  });
}

function settlePositionRequest(message) {
  const pending = positionRequests.get(message.id);
  if (!pending) return;
  clearTimeout(pending.timer);
  positionRequests.delete(message.id);
  if (message.type === "position-error") pending.reject(new Error(message.message));
  else pending.resolve(message.fen);
}

async function refreshAnalysisBoard() {
  const revision = ++analysisBoardRevision;
  const fen = ui.analysisFen.value.trim() || "startpos";
  const moves = ui.analysisMoves.value.trim();
  try {
    const currentFen = await requestAnalysisPosition(fen, moves);
    if (revision !== analysisBoardRevision) return;
    analysisCurrentFen = currentFen;
    analysisSelectedSquare = "";
    renderAnalysisBoard();
    setAnalysisStatus("Position ready. Click a piece and destination to make moves.", "");
  } catch (error) {
    if (revision !== analysisBoardRevision) return;
    setAnalysisStatus(`Invalid position: ${error.message}`, "error");
  }
}

async function analyzePosition(event) {
  event.preventDefault();
  const fen = ui.analysisFen.value.trim() || "startpos";
  const moves = ui.analysisMoves.value.trim();
  try {
    analysisCurrentFen = await requestAnalysisPosition(fen, moves);
    renderAnalysisBoard();
    const result = await runAnalysis({
      fen,
      moves,
      limitType: ui.analysisLimit.value,
      limitValue: Number(ui.analysisValue.value),
    });
    showAnalysisResult(result);
    setAnalysisStatus(`Search complete at depth ${result.depth}.`, "good");
  } catch (error) {
    if (error.message !== "Analysis stopped") {
      setAnalysisStatus(`Analysis failed: ${error.message || String(error)}`, "error");
    }
  }
}

function runAnalysis({ fen, moves, limitType, limitValue }) {
  if (analysisPending) return Promise.reject(new Error("An analysis is already running"));
  const id = `analysis-${++analysisCounter}`;
  ui.analysisForm.querySelector("button[type=submit]").disabled = true;
  ui.stopAnalysis.disabled = false;
  ui.test.disabled = true;
  ui.analysisStatus.textContent = "Analyzing…";
  ui.analysisStatus.className = "";
  ui.analysisBest.textContent = "—";
  ui.analysisDepth.textContent = "—";
  ui.analysisNodes.textContent = "—";
  ui.analysisScore.textContent = "—";
  ui.analysisEval.textContent = "—";
  ui.analysisTime.textContent = "—";
  ui.analysisPv.textContent = "PV —";
  ui.playBestMove.disabled = true;
  analysisBestMove = "";

  return new Promise((resolve, reject) => {
    analysisPending = { id, resolve, reject };
    analysisWorker.postMessage({ type: "analyze", id, fen, moves, limitType, limitValue });
  });
}

function updateAnalysisInfo(message) {
  if (!analysisPending || message.id !== analysisPending.id) return;
  const info = parseEngineInfo(message.line);
  if (!info) return;
  ui.analysisBest.textContent = info.pv[0] || "—";
  ui.analysisDepth.textContent = `${info.depth ?? "—"} / ${info.selDepth ?? "—"}`;
  ui.analysisNodes.textContent = `${formatNumber(info.nodes)} / ${formatNumber(info.nps)}`;
  ui.analysisScore.textContent = info.scoreText || "—";
  ui.analysisEval.textContent = "Updating after search";
  ui.analysisTime.textContent = `${((info.elapsedMs || 0) / 1000).toFixed(1)}s`;
  ui.analysisPv.textContent = `PV ${info.pv.join(" ") || "—"}`;
  setAnalysisStatus(`Searching · depth ${info.depth ?? "—"} · ${formatNumber(info.nodes)} nodes`, "");
}

function finishAnalysis(message) {
  if (!analysisPending || message.id !== analysisPending.id) return;
  const pending = analysisPending;
  analysisPending = null;
  ui.analysisForm.querySelector("button[type=submit]").disabled = false;
  ui.stopAnalysis.disabled = true;
  ui.test.disabled = !token;
  if (message.type === "error") {
    pending.reject(new Error(message.message));
    return;
  }
  showAnalysisResult(message.result);
  pending.resolve(message.result);
}

function bindAnalysisWorker() {
  analysisWorker.addEventListener("message", ({ data }) => {
    if (data.type === "ready") ui.engineInfo.textContent = data.info;
    if (data.type === "position") settlePositionRequest(data);
    if (data.type === "position-error") settlePositionRequest(data);
    if (data.type === "info") updateAnalysisInfo(data);
    if (data.type === "result" || data.type === "error") finishAnalysis(data);
  });
  analysisWorker.postMessage({ type: "init" });
}

function stopAnalysis() {
  if (!analysisPending) return;
  const pending = analysisPending;
  analysisPending = null;
  analysisWorker.terminate();
  analysisWorker = new Worker(new URL("./engine-worker.js", import.meta.url), { type: "module" });
  bindAnalysisWorker();
  ui.analysisForm.querySelector("button[type=submit]").disabled = false;
  ui.stopAnalysis.disabled = true;
  ui.test.disabled = !token;
  setAnalysisStatus("Analysis stopped.", "");
  pending.reject(new Error("Analysis stopped"));
}

function showAnalysisResult(result) {
  analysisBestMove = result.bestMove || "";
  ui.analysisBest.textContent = analysisBestMove || "—";
  ui.analysisDepth.textContent = `${result.depth} / ${result.selDepth}`;
  ui.analysisNodes.textContent = `${formatNumber(result.nodes)} / ${formatNumber(result.nps)}`;
  ui.analysisScore.textContent = result.score || formatCentipawns(result.scoreCp);
  ui.analysisEval.textContent = formatCentipawns(result.evalCp);
  ui.analysisTime.textContent = `${(result.elapsedMs / 1000).toFixed(1)}s`;
  ui.analysisPv.textContent = `PV ${(result.pv || []).join(" ") || "—"}`;
  ui.playBestMove.disabled = !analysisBestMove || analysisBestMove === "(none)";
}

function setAnalysisStatus(text, kind) {
  ui.analysisStatus.textContent = text;
  ui.analysisStatus.className = kind;
}

function renderAnalysisBoard() {
  ui.analysisBoard.innerHTML = boardMarkup(analysisCurrentFen, true, analysisSelectedSquare);
}

async function playAnalysisSquare(square) {
  if (!analysisCurrentFen || analysisPending) return;
  const pieces = piecesFromFen(analysisCurrentFen);
  if (!analysisSelectedSquare) {
    const piece = pieces.get(square);
    const side = analysisCurrentFen.split(/\s+/)[1] || "w";
    if (piece && ((side === "w" && piece === piece.toUpperCase()) || (side === "b" && piece === piece.toLowerCase()))) {
      analysisSelectedSquare = square;
      renderAnalysisBoard();
    }
    return;
  }
  if (square === analysisSelectedSquare) {
    analysisSelectedSquare = "";
    renderAnalysisBoard();
    return;
  }
  const movingPiece = pieces.get(analysisSelectedSquare);
  let move = `${analysisSelectedSquare}${square}`;
  if (movingPiece?.toLowerCase() === "p" && (square.endsWith("8") || square.endsWith("1"))) {
    move += ui.promotion.value;
  }
  const previousMoves = ui.analysisMoves.value.trim();
  const moves = `${previousMoves} ${move}`.trim();
  try {
    const nextFen = await requestAnalysisPosition(ui.analysisFen.value.trim() || "startpos", moves);
    ui.analysisMoves.value = moves;
    analysisCurrentFen = nextFen;
    analysisSelectedSquare = "";
    analysisBestMove = "";
    ui.playBestMove.disabled = true;
    renderAnalysisBoard();
    setAnalysisStatus(`Move ${move} added.`, "good");
  } catch (error) {
    analysisSelectedSquare = "";
    renderAnalysisBoard();
    setAnalysisStatus(`Illegal move: ${error.message}`, "error");
  }
}

function undoAnalysisMove() {
  const moves = ui.analysisMoves.value.trim().split(/\s+/).filter(Boolean);
  moves.pop();
  ui.analysisMoves.value = moves.join(" ");
  void refreshAnalysisBoard();
}

function resetAnalysisBoard() {
  ui.analysisFen.value = "startpos";
  ui.analysisMoves.value = "";
  analysisBestMove = "";
  ui.playBestMove.disabled = true;
  void refreshAnalysisBoard();
}

async function playAnalysisBestMove() {
  if (!analysisBestMove || analysisBestMove === "(none)" || analysisPending) return;
  const moves = `${ui.analysisMoves.value.trim()} ${analysisBestMove}`.trim();
  try {
    analysisCurrentFen = await requestAnalysisPosition(ui.analysisFen.value.trim() || "startpos", moves);
    ui.analysisMoves.value = moves;
    analysisSelectedSquare = "";
    analysisBestMove = "";
    ui.playBestMove.disabled = true;
    renderAnalysisBoard();
    setAnalysisStatus("Best move played on the analysis board.", "good");
  } catch (error) {
    setAnalysisStatus(`Could not play best move: ${error.message}`, "error");
  }
}

function boardMarkup(fen, interactive, selectedSquare = "") {
  const pieces = piecesFromFen(fen);
  const glyphs = {
    K: "♔", Q: "♕", R: "♖", B: "♗", N: "♘", P: "♙",
    k: "♚", q: "♛", r: "♜", b: "♝", n: "♞", p: "♟",
  };
  const squares = [];
  for (let rank = 8; rank >= 1; rank -= 1) {
    for (let file = 0; file < 8; file += 1) {
      const square = `${"abcdefgh"[file]}${rank}`;
      const piece = pieces.get(square);
      const color = (file + rank) % 2 === 1 ? "dark" : "light";
      const chosen = square === selectedSquare ? " selected" : "";
      const coordinate = file === 0 || rank === 1
        ? `<span class="square-coordinate">${file === 0 ? rank : ""}${rank === 1 ? "abcdefgh"[file] : ""}</span>`
        : "";
      const contents = `${piece ? `<span class="chess-piece ${piece === piece.toLowerCase() ? "black" : "white"}">${glyphs[piece] || ""}</span>` : ""}${coordinate}`;
      if (interactive) {
        squares.push(`<button type="button" class="chess-square ${color}${chosen}" data-square="${square}" aria-label="${square}${piece ? ` ${piece}` : ""}">${contents}</button>`);
      } else {
        squares.push(`<div class="chess-square ${color}${chosen}">${contents}</div>`);
      }
    }
  }
  return squares.join("");
}

function piecesFromFen(fen) {
  const placement = fen === "startpos" ? START_FEN.split(" ")[0] : String(fen || "").trim().split(/\s+/)[0];
  const ranks = placement.split("/");
  const pieces = new Map();
  if (ranks.length !== 8) return pieces;
  for (let row = 0; row < 8; row += 1) {
    let file = 0;
    for (const char of ranks[row]) {
      if (/[1-8]/.test(char)) file += Number(char);
      else if (file < 8) pieces.set(`${"abcdefgh"[file++]}${8 - row}`, char);
    }
  }
  return pieces;
}

ui.run.addEventListener("click", async () => {
  if (running) {
    stopBot();
    return;
  }
  if (!token) return;
  running = true;
  const controller = new AbortController();
  eventAbort = controller;
  ui.run.textContent = "Stop bot";
  ui.run.classList.remove("secondary");
  ui.run.classList.add("ghost");
  ui.activity.textContent = "Listening for games";
  setMessage("Bot is running in this tab.", "good");

  try {
    const playing = await api("/account/playing");
    if (!running || controller.signal.aborted) return;
    for (const game of playing.nowPlaying || []) startGame(game.gameId);
    void streamEvents(controller.signal);
  } catch (error) {
    stopBot();
    setMessage(error.message || "Could not start the Lichess event stream.", "error");
  }
});

ui.disconnect.addEventListener("click", disconnect);
ui.test.addEventListener("click", testBot);
ui.autoAccept.addEventListener("change", () => {
  if (ui.autoAccept.checked) {
    for (const challenge of challenges.values()) void acceptChallenge(challenge.id);
  }
});
ui.rememberToken.addEventListener("change", () => {
  if (ui.rememberToken.checked) return;
  try {
    localStorage.removeItem("veloct-lichess-token");
    setMessage("Saved token removed from this browser.");
  } catch (error) {
    setMessage(`Could not remove the saved token: ${error.message}`, "error");
  }
});
ui.analysisLimit.addEventListener("change", populateAnalysisLimits);
ui.analysisForm.addEventListener("submit", analyzePosition);
ui.analysisBoard.addEventListener("click", (event) => {
  const square = event.target.closest("[data-square]");
  if (square) void playAnalysisSquare(square.dataset.square);
});
ui.analysisMoves.addEventListener("change", refreshAnalysisBoard);
ui.analysisFen.addEventListener("change", refreshAnalysisBoard);
ui.undoMove.addEventListener("click", undoAnalysisMove);
ui.resetBoard.addEventListener("click", resetAnalysisBoard);
ui.playBestMove.addEventListener("click", playAnalysisBestMove);
ui.stopAnalysis.addEventListener("click", stopAnalysis);

function setConnection(connected) {
  ui.status.className = `status-pill ${connected ? "online" : "offline"}`;
  ui.status.innerHTML = `<span class="status-dot"></span>${connected ? "Connected" : "Disconnected"}`;
}

function setMessage(text, kind = "") {
  ui.message.textContent = text;
  ui.message.className = kind;
}

async function responseError(response) {
  const body = await response.text();
  return body.trim() || `Lichess returned HTTP ${response.status}`;
}

async function api(path, options = {}) {
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json",
      ...(options.headers || {}),
    },
  });
  if (!response.ok) throw new Error(await responseError(response));
  return response.status === 204 ? null : response.json().catch(() => null);
}

async function* readNdjson(response, signal) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end;
      while ((end = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (line) yield JSON.parse(line);
      }
    }
    if (buffer.trim()) yield JSON.parse(buffer);
  } finally {
    reader.releaseLock();
  }
}

async function streamEvents(signal) {
  try {
    const response = await fetch(`${API}/stream/event`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/x-ndjson" },
      signal,
    });
    if (!response.ok) throw new Error(await responseError(response));
    for await (const event of readNdjson(response, signal)) {
      if (event.type === "gameStart") startGame(event.game.gameId);
      if (event.type === "gameFinish") finishGame(event.game.gameId, event.game.status);
      if (event.type === "challenge") {
        if (ui.autoAccept.checked) void acceptChallenge(event.challenge.id);
        else addChallenge(event.challenge);
      }
      if (event.type === "challengeCanceled" || event.type === "challengeDeclined") {
        challenges.delete(event.challenge?.id);
        render();
      }
    }
    if (!signal.aborted && running) throw new Error("Lichess event stream closed.");
  } catch (error) {
    if (!signal.aborted) {
      stopBot();
      setMessage(error.message || "Lichess event stream disconnected.", "error");
    }
  }
}

async function acceptChallenge(id) {
  if (!token || !id) return;
  try {
    await api(`/challenge/${encodeURIComponent(id)}/accept`, { method: "POST" });
    challenges.delete(id);
    render();
    setMessage("Challenge accepted. Opening game stream.", "good");
  } catch (error) {
    challenges.delete(id);
    render();
    setMessage(`Challenge could not be accepted: ${error.message}`, "error");
  }
}

function addChallenge(challenge) {
  challenges.set(challenge.id, challenge);
  render();
}

function startGame(id) {
  if (!running || !id || games.has(id)) return;
  const game = {
    id,
    initialFen: "startpos",
    positionFen: "startpos",
    moves: "",
    opponent: "Opponent",
    myColor: "",
    status: "started",
    searching: false,
    searchKey: "",
    nps: 0,
    nodes: 0,
    depth: 0,
    selDepth: 0,
    evalCp: 0,
    scoreCp: null,
    scoreMate: null,
    scoreText: "",
    elapsedMs: 0,
    wtime: null,
    btime: null,
    winc: 0,
    binc: 0,
    clockUpdatedAt: performance.now(),
    pv: [],
    controller: new AbortController(),
  };
  games.set(id, game);
  render();
  void streamGame(game);
}

async function streamGame(game) {
  try {
    const response = await fetch(`${API}/bot/game/stream/${encodeURIComponent(game.id)}`, {
      headers: { Authorization: `Bearer ${token}`, Accept: "application/x-ndjson" },
      signal: game.controller.signal,
    });
    if (!response.ok) throw new Error(await responseError(response));
    for await (const event of readNdjson(response, game.controller.signal)) {
      if (event.type === "gameFull") {
        game.initialFen = event.initialFen || "startpos";
        game.positionFen = game.initialFen;
        const isWhite = event.white?.id?.toLowerCase() === account?.username?.toLowerCase();
        game.myColor = isWhite ? "white" : "black";
        game.opponent = isWhite ? event.black?.name || event.black?.id : event.white?.name || event.white?.id;
        game.variant = event.variant?.key || "standard";
        if (event.state) updateGame(game, event.state);
      } else if (event.type === "gameState") {
        updateGame(game, event);
      }
    }
    if (!game.controller.signal.aborted && game.status === "started") {
      game.status = "stream ended";
      render();
    }
  } catch (error) {
    if (!game.controller.signal.aborted) {
      game.status = `stream error`;
      game.error = error.message;
      render();
    }
  }
}

function updateGame(game, state) {
  game.moves = state.moves || "";
  game.status = state.status || "started";
  for (const key of ["wtime", "btime", "winc", "binc"]) {
    if (Number.isFinite(state[key])) game[key] = state[key];
  }
  game.clockUpdatedAt = performance.now();
  if (game.status !== "started") game.controller.abort();
  render();
  worker.postMessage({
    type: "position",
    id: `board:${game.id}:${Date.now()}`,
    gameId: game.id,
    fen: game.initialFen,
    moves: game.moves,
  });
  queueSearch(game);
}

function updateGameBoard(message) {
  const game = games.get(message.gameId);
  if (!game || game.moves !== message.moves) return;
  game.positionFen = message.fen;
  render();
}

function isOurTurn(game) {
  if (game.status !== "started" || !game.myColor || game.variant !== "standard") return false;
  return sideToMove(game) === game.myColor;
}

function sideToMove(game) {
  const initialSide = game.initialFen === "startpos" ? "white" : game.initialFen.split(/\s+/)[1] === "b" ? "black" : "white";
  const plies = game.moves.trim() ? game.moves.trim().split(/\s+/).length : 0;
  return plies % 2 === 0 ? initialSide : (initialSide === "white" ? "black" : "white");
}

function moveTimeBudget(game) {
  const clock = game.myColor === "white" ? game.wtime : game.btime;
  const increment = game.myColor === "white" ? game.winc : game.binc;
  if (!Number.isFinite(clock)) return 900;
  const target = Math.floor(clock / 30 + increment * 0.75);
  const safeTime = Math.max(50, clock - Math.max(250, clock * 0.08));
  return Math.max(50, Math.min(2500, target, safeTime));
}

function queueSearch(game) {
  if (!running || !isOurTurn(game) || game.searching || game.searchKey === game.moves) return;
  if (activeSearch) return;
  const id = `${game.id}:${Date.now()}`;
  game.moveTimeBudget = moveTimeBudget(game);
  activeSearch = { id, gameId: game.id, moves: game.moves };
  game.searching = true;
  render();
  worker.postMessage({
    type: "analyze",
    id,
    fen: game.initialFen,
    moves: game.moves,
    limitType: "time",
    limitValue: game.moveTimeBudget,
  });
}

function updateSearchInfo(message) {
  if (!activeSearch || message.id !== activeSearch.id) return;
  const game = games.get(activeSearch.gameId);
  if (!game) return;

  const info = parseEngineInfo(message.line);
  if (!info) return;
  game.depth = info.depth ?? game.depth;
  game.selDepth = info.selDepth ?? game.selDepth;
  game.nodes = info.nodes ?? game.nodes;
  game.nps = info.nps ?? game.nps;
  game.elapsedMs = info.elapsedMs ?? game.elapsedMs;
  game.scoreText = info.scoreText || game.scoreText;
  game.pv = info.pv.length ? info.pv : game.pv;
  render();
}

function parseEngineInfo(line) {
  const fields = line.trim().split(/\s+/);
  const numberAfter = (field) => {
    const index = fields.indexOf(field);
    if (index < 0) return null;
    const value = Number(fields[index + 1]);
    return Number.isFinite(value) ? value : null;
  };
  const scoreIndex = fields.indexOf("score");
  let scoreText = "";
  if (scoreIndex >= 0) {
    const kind = fields[scoreIndex + 1];
    const value = Number(fields[scoreIndex + 2]);
    if (Number.isFinite(value) && kind === "cp") scoreText = formatCentipawns(value);
    if (Number.isFinite(value) && kind === "mate") scoreText = `Mate in ${value}`;
  }
  const pvIndex = fields.indexOf("pv");
  return {
    depth: numberAfter("depth"),
    selDepth: numberAfter("seldepth"),
    nodes: numberAfter("nodes"),
    nps: numberAfter("nps"),
    elapsedMs: numberAfter("time"),
    scoreText,
    pv: pvIndex >= 0 ? fields.slice(pvIndex + 1) : [],
  };
}

async function finishSearch(message) {
  if (!activeSearch || message.id !== activeSearch.id) return;
  const current = activeSearch;
  activeSearch = null;
  const game = games.get(current.gameId);
  if (!game) return;
  game.searching = false;
  if (message.type === "error") {
    game.error = message.message;
    game.searchKey = current.moves;
    render();
    return;
  }
  const result = message.result;
  game.nps = result.nps;
  game.nodes = result.nodes;
  game.depth = result.depth;
  game.selDepth = result.selDepth;
  game.evalCp = result.evalCp;
  game.scoreCp = result.scoreCp;
  game.scoreMate = null;
  game.scoreText = result.score || formatCentipawns(result.scoreCp);
  game.elapsedMs = result.elapsedMs;
  game.pv = result.pv || [];
  game.searchKey = current.moves;
  render();
  if (!result.bestMove || result.bestMove === "(none)") {
    game.error = "Engine returned no legal move";
    queueNextSearch();
    render();
    return;
  }
  if (game.moves !== current.moves || !isOurTurn(game) || !running) {
    queueNextSearch();
    return;
  }
  try {
    await api(`/bot/game/${encodeURIComponent(game.id)}/move/${encodeURIComponent(result.bestMove)}`, { method: "POST" });
    game.error = "";
    setMessage(`Played ${result.bestMove} in ${game.opponent}'s game.`, "good");
  } catch (error) {
    game.error = error.message;
    setMessage(`Move failed for ${game.opponent}: ${error.message}`, "error");
  } finally {
    queueNextSearch();
    render();
  }
}

function queueNextSearch() {
  for (const game of games.values()) {
    if (isOurTurn(game) && game.searchKey !== game.moves) {
      queueSearch(game);
      break;
    }
  }
}

function finishGame(id, status) {
  const game = games.get(id);
  if (!game) return;
  game.status = status || "finished";
  game.controller.abort();
  render();
}

function stopBot() {
  running = false;
  eventAbort?.abort();
  eventAbort = null;
  for (const game of games.values()) game.controller.abort();
  games.clear();
  challenges.clear();
  activeSearch = null;
  ui.run.textContent = "Start bot";
  ui.run.classList.add("secondary");
  ui.run.classList.remove("ghost");
  ui.activity.textContent = "Bot stopped";
  setMessage("Bot stopped in this tab. Lichess games are unchanged.", "");
  render();
}

function disconnect() {
  stopBot();
  token = "";
  account = null;
  games.clear();
  challenges.clear();
  ui.token.value = "";
  ui.token.placeholder = "Paste a bot:play token";
  ui.connect.hidden = false;
  ui.disconnect.hidden = true;
  ui.test.disabled = true;
  ui.run.disabled = true;
  setConnection(false);
  ui.activity.textContent = "Waiting for connection";
  setMessage("Disconnected. Your token was cleared from memory.");
  render();
}

function render() {
  ui.gameCount.textContent = String(games.size);
  const cards = [];
  for (const challenge of challenges.values()) {
    const name = challenge.challenger?.name || challenge.challenger?.id || "Lichess player";
    const clock = challenge.timeControl?.limit ? `${Math.floor(challenge.timeControl.limit / 60)}+${challenge.timeControl.increment || 0}` : "Casual";
    cards.push(`<article class="challenge-card"><div class="challenge-heading"><span>INCOMING CHALLENGE</span><span>${escapeHtml(clock)}</span></div><p>vs ${escapeHtml(name)} · ${escapeHtml(challenge.variant?.key || "standard")}</p><button class="button secondary" data-accept="${escapeHtml(challenge.id)}">Accept challenge</button></article>`);
  }
  for (const game of games.values()) {
    const runningState = game.status === "started";
    const badge = game.searching ? "ENGINE THINKING" : runningState ? "LIVE" : escapeHtml(game.status.toUpperCase());
    const evaluation = game.evalCp > 0 ? `+${(game.evalCp / 100).toFixed(2)}` : (game.evalCp / 100).toFixed(2);
    const score = game.scoreText || "—";
    const moves = game.moves ? game.moves.split(/\s+/).slice(-9).join(" ") : "Waiting for game state…";
    const whiteClock = formatClock(game.wtime, game, "white");
    const blackClock = formatClock(game.btime, game, "black");
    cards.push(`<article class="game-card">
      <div class="game-top"><div class="opponent"><span class="avatar">${escapeHtml((game.opponent || "?").slice(0, 1).toUpperCase())}</span><div><strong>vs ${escapeHtml(game.opponent)}</strong><small>${escapeHtml(game.myColor || "connecting")} · ${escapeHtml(game.variant || "standard")}</small></div></div><span class="${runningState ? "playing" : "finished"} game-meta">${badge}</span></div>
      <div class="game-meta"><span>${escapeHtml(game.id.slice(0, 10))}</span><span>White ${whiteClock} · Black ${blackClock}</span></div>
      <div class="chessboard game-board" aria-label="Current game position">${boardMarkup(game.positionFen || game.initialFen, false)}</div>
      <div class="moves">${escapeHtml(moves)}</div>
      <div class="metrics"><div class="metric-row">
        <div class="metric"><span>NPS</span><strong>${formatNumber(game.nps)}</strong></div>
        <div class="metric"><span>Nodes</span><strong>${formatNumber(game.nodes)}</strong></div>
        <div class="metric"><span>Depth / sel</span><strong>${game.depth ? `${game.depth} / ${game.selDepth}` : "—"}</strong></div>
        <div class="metric"><span>Score</span><strong>${score}</strong></div>
        <div class="metric"><span>Eval</span><strong>${game.depth ? `${evaluation} cp` : "—"}</strong></div>
        <div class="metric"><span>Search time</span><strong>${game.elapsedMs ? `${(game.elapsedMs / 1000).toFixed(1)}s` : "—"}</strong></div>
      </div><div class="pv">${game.searching ? `AUTO THINKING · ${formatNumber(game.moveTimeBudget)} ms budget · ` : ""}PV ${escapeHtml(game.pv.slice(0, 8).join(" ") || (game.error ? `Error: ${game.error}` : "Waiting for engine search"))}</div></div>
    </article>`);
  }
  ui.games.innerHTML = cards.join("") || `<div class="empty-state"><span class="empty-icon">♞</span><strong>No games in view</strong><span>${running ? "Listening for challenges and game starts." : "Connect and start the bot to stream current games."}</span></div>`;
  ui.games.querySelectorAll("[data-accept]").forEach((button) => {
    button.addEventListener("click", () => void acceptChallenge(button.dataset.accept));
  });
}

function formatNumber(value) {
  return value ? new Intl.NumberFormat().format(value) : "—";
}

function formatCentipawns(value) {
  if (!Number.isFinite(value)) return "—";
  return `${value > 0 ? "+" : ""}${(value / 100).toFixed(2)} cp`;
}

function formatClock(time, game, color) {
  if (!Number.isFinite(time)) return "—";
  let remaining = time;
  if (game.status === "started" && sideToMove(game) === color) {
    remaining -= performance.now() - game.clockUpdatedAt;
  }
  const seconds = Math.max(0, remaining) / 1000;
  const minutes = Math.floor(seconds / 60);
  const wholeSeconds = Math.floor(seconds % 60).toString().padStart(2, "0");
  const tenths = Math.floor((seconds % 1) * 10);
  return `${minutes}:${wholeSeconds}.${tenths}`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}
