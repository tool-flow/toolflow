export type ActionSource = "mcp" | "native";

export type PolicyAction = "ASYNC_ALERT" | "BLOCK";

export interface ActionRequest {
  traceId: string;
  toolName: string;
  params: Record<string, unknown>;
  source: ActionSource;
  timestamp: number;
}

export interface PolicyRule {
  id: string;
  source?: ActionSource | "*";
  toolPattern: string;
  paramPattern?: string;
  action: PolicyAction;
}

export interface PolicyConfig {
  defaultAction: PolicyAction;
  rules: PolicyRule[];
}

export interface PolicyDecision {
  action: PolicyAction;
  matchedRuleId?: string;
  reason: string;
}

export interface ToolLog {
  id?: number;
  traceId: string;
  toolName: string;
  source: ActionSource;
  action: PolicyAction;
  params: Record<string, unknown>;
  redactedParams: Record<string, unknown>;
  matchedRuleId?: string;
  timestamp: number;
}

export interface AlertEvent {
  traceId: string;
  toolName: string;
  source: ActionSource;
  action: Extract<PolicyAction, "ASYNC_ALERT">;
  redactedParams: Record<string, unknown>;
  matchedRuleId?: string;
  timestamp: number;
}

export interface StatusSnapshot {
  mcpClients: number;
  mcpServers: number;
  lastMcpEventAt: number;
  lastNativeEventAt: number;
  mcpSdkReady: boolean;
}
