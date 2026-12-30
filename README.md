# VeloCT Console

A GitHub Pages dashboard that runs VeloCT's Rust search engine as WASM in a browser worker and connects to the Lichess Bot API. The WASM package is checked in under `engine/`; no server is required.

## What it does

- Runs VeloCT search for standard-chess Lichess games while this tab is open.
- Shows active games, recent moves, engine nodes, NPS, completed depth, evaluation, and principal variation.
- Can accept incoming challenges and send engine moves with a Lichess bot token.
- Keeps the token in browser memory only. It is not stored in local storage, sent to this repository, or embedded in the site.

The browser must remain open and connected for play. Closing the tab stops the bot controller; it does not resign or abort games on Lichess. This first version plays standard chess only. Search runs with one WASM thread in a web worker so it does not block the page.

## Publish on GitHub Pages

1. In repository **Settings → Pages**, choose **GitHub Actions** as the build and deployment source.
2. Push to `main`; `.github/workflows/pages.yml` publishes the static site.
3. To use a custom domain, enter it in **Settings → Pages → Custom domain** and configure the DNS records GitHub shows for that domain. GitHub will create/update the `CNAME` file. HTTPS can be enabled in the same settings page after DNS is verified.

The custom domain itself was not supplied, so it is intentionally not hard-coded here.

## Connect your Lichess bot

1. Use a Lichess account converted to a bot account and create a dedicated API token with the `bot:play` scope.
2. Open the published site and paste the token into the connection field. The page checks it with Lichess, then clears the field.
3. Select a search depth and click **Start bot**. Incoming challenges are accepted automatically by default; turn that off to review them in the dashboard.
4. Click **Stop bot** to stop this tab's game/event streams. Click **Disconnect** to also clear the in-memory token and displayed game data.

Only provide a bot token to a site you trust. The token exists in this page's JavaScript memory while connected and is sent only to `lichess.org`. Do not paste it into source files, issues, or chat.

## Engine package

`engine/` is built from [VibeDevGPT/VeloCT](https://github.com/VibeDevGPT/VeloCT), not a placeholder WASM package:

```sh
git clone https://github.com/VibeDevGPT/VeloCT.git
cd VeloCT
wasm-pack build --target web --release --out-dir ../veloct-console/engine
```

The console uses the `analyze(fen, moves, depth)` WASM export to return the best move and search telemetry. Engine modifications and the package are licensed under GPL-3.0; see `LICENSE`.
