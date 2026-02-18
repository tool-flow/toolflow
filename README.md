# Toolflow

Toolflow is an Open Core **Security & Observability Middleware** for AI tools.
Inspired by elite operator playbooks, this project treats every AI tool invocation as a high-value action that must be traceable, policy-evaluated, and privacy-aware.

## Core Philosophy

- Toolflow is **not** an LLM.
- Toolflow sits in the execution path for AI tool calls.
- Toolflow enforces a unified policy and captures telemetry with end-to-end trace IDs.
- Toolflow prioritizes user experience with **non-blocking** `ASYNC_ALERT` by default.

## Monorepo Structure

- `packages/core`: policy engine, PII redactor, event/log store, alert dispatcher.
- `packages/server`: Fastify monolith serving API + MCP proxy endpoints + static dashboard.
- `packages/dashboard`: Vue 3 + Vite + Tailwind + DaisyUI dashboard.
- `packages/native-sdk`: TypeScript wrapper for OpenAI/LangChain-style tool calls.

## Policy Configuration

Edit `policy.yaml`:

- `defaultAction`: `ASYNC_ALERT` or `BLOCK`
- `rules[]`:
- `id`: unique identifier
- `source`: `mcp`, `native`, or `*`
- `toolPattern`: regex applied to tool name
- `paramPattern` (optional): regex applied to serialized params
- `action`: `ASYNC_ALERT` or `BLOCK`

## Run

```bash
npm install
npm run build
npm start
```

Default server URL: `http://localhost:6001`

`.env` is optional. By default, server runs on `127.0.0.1:6001` with log level `info`.

Local-first default:

- If you run Toolflow on `127.0.0.1` for yourself, `TOOLFLOW_ADMIN_TOKEN` is optional.

Remote/shared deployment:

- If you expose Toolflow beyond localhost (server, container, team network, internet), set `TOOLFLOW_ADMIN_TOKEN`.
- When this token is set, admin endpoints require either:

- `Authorization: Bearer <token>`
- `x-toolflow-admin-token: <token>`

Protected endpoints: `/api/status`, `/api/alerts`, `/api/logs`, `/api/logs/stream`, `/api/native/monitor`, `/mcp/proxy`

## Native SDK Integration Example

```ts
import OpenAI from "openai";
import { createToolflowClient } from "@toolflow/native-sdk";

const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
const toolflow = createToolflowClient({
  serverUrl: "http://localhost:6001",
  policyPath: "./policy.yaml",
  adminToken: process.env.TOOLFLOW_ADMIN_TOKEN
});

const wrapped = await toolflow.monitor(
  "openai.responses.create",
  { model: "gpt-4.1-mini", input: "Summarize this document" },
  async (args) => {
    return openai.responses.create(args);
  }
);

console.log(wrapped.traceId, wrapped.action, wrapped.result?.id);
```

## Dashboard

Build dashboard first, then start server:

```bash
npm run build --workspace @toolflow/dashboard
npm start
```

The server serves dashboard static assets from `packages/dashboard/dist`.
If `TOOLFLOW_ADMIN_TOKEN` is enabled, open dashboard with `/?token=<token>`.

## Project Docs

- License: `LICENSE`
- Security policy: `SECURITY.md`
- Contribution guide: `CONTRIBUTING.md`

## Notes

- MVP keeps write-path overhead low via asynchronous alert dispatch and deferred persistence writes.
- PII redaction masks email, phone, and credit-card-like values before storage and alerting.
