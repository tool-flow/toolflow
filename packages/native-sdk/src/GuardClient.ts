import { resolve } from "node:path";

import {
  type AlertEvent,
  type PolicyAction,
  PiiRedactor,
  PolicyEngine,
  createTraceId,
  sendAsyncAlert
} from "@toolflow/core";

export interface ToolflowClientOptions {
  policyPath?: string;
  webhookUrl?: string;
  serverUrl?: string;
  adminToken?: string;
}

export interface MonitorResult<TResult> {
  traceId: string;
  action: PolicyAction;
  result?: TResult;
  matchedRuleId?: string;
}

export class ToolflowGuardClient {
  private readonly redactor = new PiiRedactor();

  private policyEnginePromise?: Promise<PolicyEngine>;

  constructor(private readonly options: ToolflowClientOptions = {}) {}

  private getPolicyEngine(): Promise<PolicyEngine> {
    if (!this.policyEnginePromise) {
      const policyPath = this.options.policyPath ?? resolve(process.cwd(), "policy.yaml");
      this.policyEnginePromise = PolicyEngine.fromFile(policyPath);
    }

    return this.policyEnginePromise;
  }

  async monitor<TArgs extends Record<string, unknown>, TResult>(
    toolName: string,
    args: TArgs,
    invoke?: (args: TArgs) => Promise<TResult> | TResult
  ): Promise<MonitorResult<TResult>> {
    const traceId = createTraceId();

    if (this.options.serverUrl) {
      const headers: Record<string, string> = {
        "content-type": "application/json"
      };
      if (this.options.adminToken) {
        headers["x-toolflow-admin-token"] = this.options.adminToken;
      }

      const response = await fetch(`${this.options.serverUrl.replace(/\/$/, "")}/api/native/monitor`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          traceId,
          toolName,
          args
        })
      });

      const payload = (await response.json()) as {
        traceId: string;
        action: PolicyAction;
        blocked: boolean;
        reason?: string;
        message?: string;
        matchedRuleId?: string;
      };

      if (!response.ok || payload.blocked) {
        const errorTraceId = payload.traceId ?? traceId;
        const reason = payload.reason ?? payload.message ?? `http_${response.status}`;
        throw new Error(`Toolflow blocked tool call ${errorTraceId}: ${reason}`);
      }

      const result = invoke ? await invoke(args) : undefined;
      return {
        traceId: payload.traceId,
        action: payload.action,
        result,
        matchedRuleId: payload.matchedRuleId
      };
    }

    const policyEngine = await this.getPolicyEngine();
    const decision = policyEngine.evaluate({
      traceId,
      toolName,
      params: args,
      source: "native",
      timestamp: Date.now()
    });

    if (decision.action === "BLOCK") {
      throw new Error(`Toolflow blocked tool call ${traceId}: ${decision.reason}`);
    }

    if (decision.action === "ASYNC_ALERT") {
      const alert: AlertEvent = {
        traceId,
        toolName,
        source: "native",
        action: "ASYNC_ALERT",
        redactedParams: this.redactor.redact(args),
        matchedRuleId: decision.matchedRuleId,
        timestamp: Date.now()
      };

      void sendAsyncAlert(this.options.webhookUrl, alert);
    }

    const result = invoke ? await invoke(args) : undefined;

    return {
      traceId,
      action: decision.action,
      result,
      matchedRuleId: decision.matchedRuleId
    };
  }
}

export function createToolflowClient(options: ToolflowClientOptions = {}): ToolflowGuardClient {
  return new ToolflowGuardClient(options);
}
