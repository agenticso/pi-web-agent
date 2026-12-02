# pi-web-agent

A web agent built on `@earendil-works/pi-durable` (durable agent harness from
https://github.com/earendil-works/pi).

- **Model**: local Kimi gateway (`KIMI_BASE_URL`, OpenAI-compatible
  `/v1/chat/completions`) with model `k3.1-pro`, wired as a custom pi-ai
  provider (`createProvider` + `openai-completions` API).
- **Durability**: SQLite storage (`data/agent.db`). Conversations, turns, tool
  calls, and state are committed before being shown; `harness.resume()`
  continues interrupted runs after a restart.
- **Tools**: built-in `CodingTools` (read / write / edit / bash) running under
  `NodeExecutionEnv` with cwd = `./workspace`.
- **Web layer**: plain Node HTTP server — chat UI (`public/index.html`),
  `POST /api/chat`, `GET /api/history`, `GET /api/stream` (SSE; live partial
  text via the conversation's `LiveDoc`, committed entries polled every 700ms).
- **Access**: bearer token in `data/access-token` (also accepted as
  `?token=`). `.env` (mode 600) holds KIMI_BASE_URL / KIMI_API_KEY.

Run: `node server.js` (port 4173). Logs: `logs/server.log`.
