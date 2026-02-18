import { readFile } from "node:fs/promises";

import yaml from "js-yaml";
import { z } from "zod";

import type {
  ActionRequest,
  PolicyAction,
  PolicyConfig,
  PolicyDecision,
  PolicyRule
} from "./types.js";

const ruleSchema = z.object({
  id: z.string().min(1),
  source: z.enum(["mcp", "native", "*"]).optional(),
  toolPattern: z.string().min(1),
  paramPattern: z.string().optional(),
  action: z.enum(["ASYNC_ALERT", "BLOCK"])
});

const policySchema = z.object({
  defaultAction: z.enum(["ASYNC_ALERT", "BLOCK"]).default("ASYNC_ALERT"),
  rules: z.array(ruleSchema).default([])
});

function regexMatches(pattern: string, input: string): boolean {
  try {
    return new RegExp(pattern, "i").test(input);
  } catch {
    return pattern.toLowerCase() === input.toLowerCase();
  }
}

function ruleMatches(rule: PolicyRule, request: ActionRequest): boolean {
  if (rule.source && rule.source !== "*" && rule.source !== request.source) {
    return false;
  }

  if (!regexMatches(rule.toolPattern, request.toolName)) {
    return false;
  }

  if (!rule.paramPattern) {
    return true;
  }

  return regexMatches(rule.paramPattern, JSON.stringify(request.params));
}

export class PolicyEngine {
  constructor(private readonly policy: PolicyConfig) {}

  static async fromFile(filePath: string): Promise<PolicyEngine> {
    const source = await readFile(filePath, "utf8");
    const raw = yaml.load(source);
    const parsed = policySchema.parse(raw);

    return new PolicyEngine(parsed);
  }

  evaluate(request: ActionRequest): PolicyDecision {
    const matchedRule = this.policy.rules.find((rule) => ruleMatches(rule, request));

    if (!matchedRule) {
      return {
        action: this.policy.defaultAction,
        reason: `No rules matched. Applied default action ${this.policy.defaultAction}`
      };
    }

    return {
      action: matchedRule.action,
      matchedRuleId: matchedRule.id,
      reason: `Matched rule ${matchedRule.id}`
    };
  }

  getDefaultAction(): PolicyAction {
    return this.policy.defaultAction;
  }

  getPolicy(): PolicyConfig {
    return this.policy;
  }
}
