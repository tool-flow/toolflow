import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";

import fastifyStatic from "@fastify/static";
import Fastify, { type FastifyInstance } from "fastify";
import {
  type ActionRequest,
  type AlertEvent,
  type StatusSnapshot,
  type ToolLog,
  PiiRedactor,
  PolicyEngine,
  ToolflowStore,
  createTraceId,
  sendAsyncAlert
} from "@toolflow/core";
import { z } from "zod";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const nativeBodySchema = z.object({
  toolName: z.string().min(1),
  args: z.record(z.unknown()).default({}),
  traceId: z.string().optional()
});

const mcpEnvelopeSchema = z.object({
  jsonrpc: z.string().optional(),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string(),
  params: z.unknown().optional()
});

export interface ToolflowServerOptions {
  policyPath?: string;
  webhookUrl?: string;
  mcpUpstreamUrl?: string;
  dbPath?: string;
  dashboardDist?: string;
  adminToken?: string;
  host?: string;
  port?: number;
}

function safeJsonParse<T = unknown>(input: string): T | string {
  try {
    return JSON.parse(input) as T;
  } catch {
    return input;
  }
}

function resolveDashboardDist(customPath?: string): string {
  if (customPath) {
    return customPath;
  }

  const fromWorkspaceRoot = resolve(process.cwd(), "packages/dashboard/dist");
  const fromServerPackage = resolve(__dirname, "../../dashboard/dist");

  return existsSync(fromWorkspaceRoot) ? fromWorkspaceRoot : fromServerPackage;
}

function resolvePolicyPath(customPath?: string): string {
  if (customPath) {
    return customPath;
  }

  if (process.env.TOOLFLOW_POLICY_PATH) {
    return process.env.TOOLFLOW_POLICY_PATH;
  }

  const candidates = [
    resolve(process.cwd(), "policy.yaml"),
    resolve(__dirname, "../../../policy.yaml")
  ];

  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

function readBearerToken(authorizationHeader: unknown): string | undefined {
  if (typeof authorizationHeader !== "string") {
    return undefined;
  }

  const match = authorizationHeader.match(/^Bearer\s+(.+)$/i);
  if (!match) {
    return undefined;
  }

  return match[1]?.trim();
}

function readQueryToken(query: unknown): string | undefined {
  if (!query || typeof query !== "object" || Array.isArray(query)) {
    return undefined;
  }

  const value = (query as Record<string, unknown>).token;
  if (typeof value !== "string") {
    return undefined;
  }

  return value.trim();
}

function isAuthorizedAdminRequest(
  headers: Record<string, unknown>,
  adminToken?: string,
  queryToken?: string
): boolean {
  if (!adminToken) {
    return true;
  }

  const headerToken =
    typeof headers["x-toolflow-admin-token"] === "string" ? headers["x-toolflow-admin-token"] : undefined;
  const bearerToken = readBearerToken(headers.authorization);

  return headerToken === adminToken || bearerToken === adminToken || queryToken === adminToken;
}

function detectMcpSdk(): boolean {
  const require = createRequire(import.meta.url);

  try {
    require("@modelcontextprotocol/sdk");
    return true;
  } catch {
    return false;
  }
}

function toMcpActionRequest(body: unknown): ActionRequest {
  const parsed = mcpEnvelopeSchema.parse(body);
  const paramsObject =
    parsed.params && typeof parsed.params === "object" && !Array.isArray(parsed.params)
      ? (parsed.params as Record<string, unknown>)
      : {};
  const toolName =
    parsed.method === "tools/call" && typeof paramsObject.name === "string"
      ? paramsObject.name
      : parsed.method;

  const params =
    parsed.method === "tools/call" && paramsObject.arguments && typeof paramsObject.arguments === "object"
      ? (paramsObject.arguments as Record<string, unknown>)
      : paramsObject;

  return {
    traceId: typeof paramsObject.traceId === "string" ? paramsObject.traceId : createTraceId(),
    toolName,
    params,
    source: "mcp",
    timestamp: Date.now()
  };
}

function toNativeActionRequest(body: unknown): ActionRequest {
  const parsed = nativeBodySchema.parse(body);
  return {
    traceId: parsed.traceId ?? createTraceId(),
    toolName: parsed.toolName,
    params: parsed.args,
    source: "native",
    timestamp: Date.now()
  };
}

function evaluateAndLog(
  request: ActionRequest,
  policyEngine: PolicyEngine,
  redactor: PiiRedactor,
  store: ToolflowStore
): { decision: ReturnType<PolicyEngine["evaluate"]>; log: ToolLog; alert?: AlertEvent } {
  const decision = policyEngine.evaluate(request);
  const redactedParams = redactor.redact(request.params);

  const log: ToolLog = {
    traceId: request.traceId,
    toolName: request.toolName,
    source: request.source,
    action: decision.action,
    params: redactedParams,
    redactedParams,
    matchedRuleId: decision.matchedRuleId,
    timestamp: request.timestamp
  };

  store.writeLog(log);

  const alert =
    decision.action === "ASYNC_ALERT"
      ? {
          traceId: request.traceId,
          toolName: request.toolName,
          source: request.source,
          action: "ASYNC_ALERT" as const,
          redactedParams,
          matchedRuleId: decision.matchedRuleId,
          timestamp: request.timestamp
        }
      : undefined;

  if (alert) {
    store.writeAlert(alert);
  }

  return { decision, log, alert };
}

export async function buildServer(options: ToolflowServerOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: process.env.LOG_LEVEL ?? "info"
    }
  });

  const policyPath = resolvePolicyPath(options.policyPath);
  const webhookUrl = options.webhookUrl ?? process.env.TOOLFLOW_ALERT_WEBHOOK;
  const mcpUpstreamUrl = options.mcpUpstreamUrl ?? process.env.TOOLFLOW_MCP_UPSTREAM_URL;
  const adminToken = options.adminToken ?? process.env.TOOLFLOW_ADMIN_TOKEN;
  const dashboardDist = resolveDashboardDist(options.dashboardDist);
  const store = new ToolflowStore(options.dbPath ?? process.env.TOOLFLOW_DB_PATH ?? resolve(process.cwd(), "toolflow.db"));
  const redactor = new PiiRedactor();
  const policyEngine = await PolicyEngine.fromFile(policyPath);

  const mcpClientIds = new Set<string>();
  const status: StatusSnapshot = {
    mcpClients: 0,
    mcpServers: mcpUpstreamUrl ? 1 : 0,
    lastMcpEventAt: 0,
    lastNativeEventAt: 0,
    mcpSdkReady: detectMcpSdk()
  };

  app.get("/health", async () => ({ ok: true }));

  app.get("/api/status", async (request, reply) => {
    const queryToken = readQueryToken(request.query);
    if (!isAuthorizedAdminRequest(request.headers as Record<string, unknown>, adminToken, queryToken)) {
      return reply.code(401).send({
        error: "Unauthorized",
        message: "Missing or invalid admin token"
      });
    }

    return status;
  });

  app.get("/api/alerts", async (request, reply) => {
    const queryToken = readQueryToken(request.query);
    if (!isAuthorizedAdminRequest(request.headers as Record<string, unknown>, adminToken, queryToken)) {
      return reply.code(401).send({
        error: "Unauthorized",
        message: "Missing or invalid admin token"
      });
    }

    const parsed = Number((request.query as { limit?: string }).limit ?? 100);
    const limit = Number.isFinite(parsed) ? Math.max(1, Math.min(parsed, 500)) : 100;
    return {
      alerts: store.listAlerts(limit)
    };
  });

  app.get("/api/logs", async (request, reply) => {
    const queryToken = readQueryToken(request.query);
    if (!isAuthorizedAdminRequest(request.headers as Record<string, unknown>, adminToken, queryToken)) {
      return reply.code(401).send({
        error: "Unauthorized",
        message: "Missing or invalid admin token"
      });
    }

    const parsed = Number((request.query as { limit?: string }).limit ?? 100);
    const limit = Number.isFinite(parsed) ? Math.max(1, Math.min(parsed, 500)) : 100;
    return {
      logs: store.listRecentLogs(limit)
    };
  });

  app.get("/api/logs/stream", async (request, reply) => {
    const queryToken = readQueryToken(request.query);
    if (!isAuthorizedAdminRequest(request.headers as Record<string, unknown>, adminToken, queryToken)) {
      return reply.code(401).send({
        error: "Unauthorized",
        message: "Missing or invalid admin token"
      });
    }

    reply.raw.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive"
    });

    const send = (event: string, data: unknown): void => {
      reply.raw.write(`event: ${event}\n`);
      reply.raw.write(`data: ${JSON.stringify(data)}\n\n`);
    };

    send("bootstrap", {
      logs: store.listRecentLogs(50),
      alerts: store.listAlerts(50),
      status
    });

    const unbindLog = store.onLog((entry) => send("log", entry));
    const unbindAlert = store.onAlert((entry) => send("alert", entry));
    const ping = setInterval(() => {
      reply.raw.write(": ping\n\n");
    }, 15_000);

    request.raw.on("close", () => {
      unbindLog();
      unbindAlert();
      clearInterval(ping);
      reply.raw.end();
    });

    return reply;
  });

  app.post("/api/native/monitor", async (request, reply) => {
    if (!isAuthorizedAdminRequest(request.headers as Record<string, unknown>, adminToken)) {
      return reply.code(401).send({
        error: "Unauthorized",
        message: "Missing or invalid admin token"
      });
    }

    const actionRequest = toNativeActionRequest(request.body);
    const { decision, alert } = evaluateAndLog(actionRequest, policyEngine, redactor, store);

    status.lastNativeEventAt = actionRequest.timestamp;

    if (alert) {
      void sendAsyncAlert(webhookUrl, alert, app.log);
    }

    if (decision.action === "BLOCK") {
      return reply.code(403).send({
        traceId: actionRequest.traceId,
        action: decision.action,
        blocked: true,
        reason: decision.reason,
        matchedRuleId: decision.matchedRuleId
      });
    }

    return {
      traceId: actionRequest.traceId,
      action: decision.action,
      blocked: false,
      matchedRuleId: decision.matchedRuleId
    };
  });

  app.post("/mcp/proxy", async (request, reply) => {
    if (!isAuthorizedAdminRequest(request.headers as Record<string, unknown>, adminToken)) {
      return reply.code(401).send({
        error: {
          code: -32000,
          message: "Missing or invalid admin token"
        }
      });
    }

    const actionRequest = toMcpActionRequest(request.body);
    const { decision, alert } = evaluateAndLog(actionRequest, policyEngine, redactor, store);

    const clientId = request.headers["x-mcp-client-id"];
    if (typeof clientId === "string") {
      mcpClientIds.add(clientId);
    }

    status.mcpClients = mcpClientIds.size;
    status.lastMcpEventAt = actionRequest.timestamp;

    if (alert) {
      void sendAsyncAlert(webhookUrl, alert, app.log);
    }

    if (decision.action === "BLOCK") {
      return reply.code(403).send({
        jsonrpc: "2.0",
        id: (request.body as { id?: string | number | null }).id ?? null,
        error: {
          code: -32001,
          message: `Blocked by Toolflow policy: ${decision.reason}`
        },
        traceId: actionRequest.traceId
      });
    }

    if (!mcpUpstreamUrl) {
      return {
        jsonrpc: "2.0",
        id: (request.body as { id?: string | number | null }).id ?? null,
        result: {
          ok: true,
          traceId: actionRequest.traceId,
          proxied: false,
          note: "No TOOLFLOW_MCP_UPSTREAM_URL configured"
        }
      };
    }

    const upstreamResponse = await fetch(mcpUpstreamUrl, {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify(request.body)
    });

    const responseText = await upstreamResponse.text();
    const parsedResponse = safeJsonParse(responseText);

    return reply.code(upstreamResponse.status).send(parsedResponse);
  });

  if (existsSync(dashboardDist)) {
    await app.register(fastifyStatic, {
      root: dashboardDist,
      prefix: "/",
      wildcard: false
    });

    app.setNotFoundHandler(async (request, reply) => {
      const pathname = request.url.split("?")[0];
      const isPageRequest = request.method === "GET" || request.method === "HEAD";
      const isApiRequest =
        pathname === "/health" || pathname.startsWith("/api/") || pathname.startsWith("/mcp/");
      const looksLikeAsset = pathname.includes(".");

      if (isPageRequest && !isApiRequest && !looksLikeAsset) {
        return reply.sendFile("index.html");
      }

      return reply.code(404).send({
        error: "Not Found",
        message: `Route ${request.method}:${pathname} not found`,
        statusCode: 404
      });
    });
  }

  app.addHook("onClose", async () => {
    store.close();
  });

  return app;
}
