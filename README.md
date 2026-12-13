# Kite MCP Chat (Investment Chatbot)

A mobile-first Android WebView app and Node.js PWA server that connects **Zerodha Kite MCP** (`https://mcp.kite.trade/mcp`) with the **Gemini API** for portfolio tracking, risk analysis, market research, and order execution.

## Capabilities

- **Zerodha Kite OAuth 2.0 (PKCE + Dynamic Client Registration):** 1-tap **Login with Kite** that persists your session locally in `.oauth_session.json`.
- **Portfolio Dashboard:**
  - KPI cards for **Total Value**, **Total P&L**, **Mutual Funds**, and **Available Cash**.
  - **Allocation & Risk Bars** synced with both Dashboard refreshes and Chat responses.
  - **Profit & Risk Actions** (clickable recommendations such as GTT targets, tax-loss harvesting, and MF rebalancing).
  - **Top Holdings** list sorted by value.
- **Market Analyzer & Stock Graph:** Search any stock or index (e.g., `RELIANCE`, `INFY`, `NIFTY 50`) to view an inline **SVG price sparkline**, **Support / Resistance**, and **Prediction**.
- **Trade Tab & CUD Operations:**
  - **BUY / SELL** order form (`NSE`/`BSE`, `CNC`/`MIS`, `MARKET`/`LIMIT`) with confirmation before execution.
  - Direct **Create / Update / Delete** actions for **Price Alerts**, **GTT Orders**, and **Orders**.
  - **Proposal Notifications:** Browser/WebView notifications when new top proposals are detected.
- **Multi-Session Chat:**
  - Parallel Kite MCP tool execution with clean Markdown, tables, and visual `[BAR: ...]` progress bars.
  - **🕒 History** drawer, **`+ New`** chat, **🗑** delete session, **■ Stop** in-flight requests, and **↻ Resend**.
  - Dynamic **Model** selector populated from your Gemini API key (with a **Get Free Key ↗** link to Google AI Studio).

## Project Structure

- `app/` — Kotlin Android `WebView` wrapper (`http://127.0.0.1:3000`)
- `server/` — Zero-dependency Node.js server (`server.js`), frontend (`public/`), and tests (`test.js`)
- `.github/workflows/build-apk.yml` — GitHub Actions workflow to build `app-debug.apk`

## Running Locally

```bash
cd server
node server.js
```

Open `http://127.0.0.1:3000` in Chrome (or launch the installed Android APK), tap **⚙ → Login with Kite**, and enter your Gemini API key.

## Running Tests

```bash
cd server
node --test test.js
```
