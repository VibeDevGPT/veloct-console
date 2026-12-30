# VeloCT Console

A GitHub Pages dashboard that runs VeloCT's Rust search engine as WASM in a browser worker and connects to the Lichess Bot API. The WASM package is checked in under `engine/`; no server is required.

Live site: <https://vibedevgpt.github.io/veloct-console/>

## What it does

- Runs clock-aware VeloCT search for standard-chess Lichess games while this tab is open; move time is allocated automatically from the live clock and increment.
- Shows live game boards, clocks, moves, nodes, NPS, depth/seldepth, score, evaluation, search time, and principal variation.
- Includes a token/engine smoke test and an interactive analysis board with UCI move history, undo, best-move playback, and depth or time limits.
- Can accept incoming challenges and send engine moves with a Lichess bot token.

The browser must remain open and connected for play. Closing the tab stops the bot controller; it does not resign or abort games on Lichess. Bot play supports standard chess only. Search runs with one WASM thread in a web worker so it does not block the page.

## Publish on GitHub Pages

1. In repository **Settings → Pages**, choose **GitHub Actions** as the build and deployment source.
2. Push to `main`; `.github/workflows/pages.yml` publishes the static site.
3. To use a custom domain, enter it in **Settings → Pages → Custom domain** and configure the DNS records GitHub shows for that domain. GitHub will create/update the `CNAME` file. HTTPS can be enabled in the same settings page after DNS is verified.

The custom domain itself was not supplied, so it is intentionally not hard-coded here.

## Connect your Lichess bot

1. Use a Lichess account converted to a bot account and create a dedicated API token with the `bot:play` scope.
2. Open the published site and paste the token into the connection field. **Remember on this device** saves it in this browser's local storage; unchecking the option removes the saved copy.
3. Click **Connect**, then **Test bot** to check the Lichess token and local engine. Click **Start bot** to play; search depth is chosen automatically from the game clock. Incoming challenges are accepted by default; turn that off to review them.
4. Open **Analysis board** to play through UCI moves, undo, analyze at a chosen depth or time limit, and apply the engine's best move.
5. Click **Stop bot** to stop this tab's game/event streams. Click **Disconnect** to clear the in-memory token and displayed game data.

Only provide a bot token to a site you trust. A remembered token is stored as plaintext in this browser profile and is accessible to scripts running on the site; use a dedicated bot token and uncheck the option on shared devices. The token is sent only to `lichess.org`, never committed to this repository.

## Engine package

`engine/` is built from [VibeDevGPT/VeloCT](https://github.com/VibeDevGPT/VeloCT), not a placeholder WASM package:

```sh
git clone https://github.com/VibeDevGPT/VeloCT.git
cd VeloCT
wasm-pack build --target web --release --out-dir ../veloct-console/engine
```

The console uses `analyze(fen, moves, limit_type, limit_value)` for searches and `position_fen(fen, moves)` to validate move history and render boards. Bot play uses automatic clock-aware time limits; analysis supports fixed depth or time. Engine modifications and the package are licensed under GPL-3.0; see `LICENSE`.
