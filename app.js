const API = "https://lichess.org/api";
const worker = new Worker(new URL("./engine-worker.js", import.meta.url), { type: "module" });

const ui = {
  status: document.querySelector("#connectionStatus"),
  engineInfo: document.querySelector("#engineInfo"),
  form: document.querySelector("#connectForm"),
  token: document.querySelector("#tokenInput"),
  depth: document.querySelector("#depthInput"),
  connect: document.querySelector("#connectButton"),
  run: document.querySelector("#runButton"),
  disconnect: document.querySelector("#disconnectButton"),
  autoAccept: document.querySelector("#autoAccept"),
  message: document.querySelector("#message"),
  activity: document.querySelector("#activityLabel"),
  games: document.querySelector("#games"),
  gameCount: document.querySelector("#gameCount"),
};

let token = "";
let account = null;
let running = false;
let eventAbort = null;
const games = new Map();
const challenges = new Map();
let activeSearch = null;

worker.postMessage({ type: "init" });
worker.addEventListener("message", ({ data }) => {
  if (data.type === "ready") ui.engineInfo.textContent = data.info;
  if (data.type === "error" && data.id === undefined) ui.engineInfo.textContent = "WASM load failed";
  if (data.type === "result" || data.type === "error") finishSearch(data);
});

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
    ui.token.value = "";
    ui.token.placeholder = `Connected as ${user.username}`;
    ui.connect.hidden = true;
    ui.disconnect.hidden = false;
    ui.run.disabled = false;
    setConnection(true);
    setMessage(`Authenticated as ${user.username}. Ready to start.`, "good");
  } catch (error) {
    setMessage(error.message || "Could not authenticate with Lichess.", "error");
  } finally {
    ui.connect.disabled = false;
  }
});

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
ui.autoAccept.addEventListener("change", () => {
  if (ui.autoAccept.checked) {
    for (const challenge of challenges.values()) void acceptChallenge(challenge.id);
  }
});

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
    moves: "",
    opponent: "Opponent",
    myColor: "",
    status: "started",
    searching: false,
    searchKey: "",
    nps: 0,
    nodes: 0,
    depth: 0,
    evalCp: 0,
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
  if (game.status !== "started") game.controller.abort();
  render();
  queueSearch(game);
}

function isOurTurn(game) {
  if (game.status !== "started" || !game.myColor || game.variant !== "standard") return false;
  const initialSide = game.initialFen === "startpos" ? "white" : game.initialFen.split(/\s+/)[1] === "b" ? "black" : "white";
  const sideToMove = game.moves.trim() ? ((game.moves.trim().split(/\s+/).length % 2 === 0) ? initialSide : (initialSide === "white" ? "black" : "white")) : initialSide;
  return sideToMove === game.myColor;
}

function queueSearch(game) {
  if (!running || !isOurTurn(game) || game.searching || game.searchKey === game.moves) return;
  if (activeSearch) return;
  const id = `${game.id}:${Date.now()}`;
  activeSearch = { id, gameId: game.id, moves: game.moves };
  game.searching = true;
  render();
  worker.postMessage({
    type: "analyze",
    id,
    fen: game.initialFen,
    moves: game.moves,
    depth: Number(ui.depth.value),
  });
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
  game.evalCp = result.evalCp;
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
    const moves = game.moves ? game.moves.split(/\s+/).slice(-9).join(" ") : "Waiting for game state…";
    cards.push(`<article class="game-card">
      <div class="game-top"><div class="opponent"><span class="avatar">${escapeHtml((game.opponent || "?").slice(0, 1).toUpperCase())}</span><div><strong>vs ${escapeHtml(game.opponent)}</strong><small>${escapeHtml(game.myColor || "connecting")} · ${escapeHtml(game.variant || "standard")}</small></div></div><span class="${runningState ? "playing" : "finished"} game-meta">${badge}</span></div>
      <div class="game-meta"><span>${escapeHtml(game.id.slice(0, 10))}</span><span>${escapeHtml(game.status)}</span></div>
      <div class="moves">${escapeHtml(moves)}</div>
      <div class="metrics"><div class="metric-row">
        <div class="metric"><span>NPS</span><strong>${formatNumber(game.nps)}</strong></div>
        <div class="metric"><span>Nodes</span><strong>${formatNumber(game.nodes)}</strong></div>
        <div class="metric"><span>Depth</span><strong>${game.depth || "—"}</strong></div>
        <div class="metric"><span>Eval</span><strong>${game.depth ? `${evaluation} cp` : "—"}</strong></div>
      </div><div class="pv">PV ${escapeHtml(game.pv.slice(0, 8).join(" ") || (game.error ? `Error: ${game.error}` : "Waiting for engine search"))}</div></div>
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

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}
