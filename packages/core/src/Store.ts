import { EventEmitter } from "node:events";

import Database from "better-sqlite3";

import type { AlertEvent, ToolLog } from "./types.js";

type TableInfoRow = {
  name: string;
};

const CREATE_TOOL_LOGS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS tool_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trace_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    source TEXT NOT NULL,
    action TEXT NOT NULL,
    params_json TEXT NOT NULL,
    redacted_params_json TEXT NOT NULL,
    matched_rule_id TEXT,
    created_at INTEGER NOT NULL
  );
`;

const CREATE_ALERTS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS alerts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trace_id TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    source TEXT NOT NULL,
    action TEXT NOT NULL,
    redacted_params_json TEXT NOT NULL,
    matched_rule_id TEXT,
    created_at INTEGER NOT NULL
  );
`;

export interface StoreEvents {
  log: (entry: ToolLog) => void;
  alert: (entry: AlertEvent) => void;
}

export class ToolflowStore {
  private readonly events = new EventEmitter();

  private readonly insertLogStmt;

  private readonly insertAlertStmt;

  private readonly listLogsStmt;

  private readonly listAlertsStmt;

  constructor(dbPath = "./toolflow.db") {
    const db = new Database(dbPath);
    db.pragma("journal_mode = WAL");

    this.ensureSchema(db);

    this.insertLogStmt = db.prepare(`
      INSERT INTO tool_logs (
        trace_id,
        tool_name,
        source,
        action,
        params_json,
        redacted_params_json,
        matched_rule_id,
        created_at
      ) VALUES (
        @traceId,
        @toolName,
        @source,
        @action,
        @paramsJson,
        @redactedParamsJson,
        @matchedRuleId,
        @createdAt
      )
    `);

    this.insertAlertStmt = db.prepare(`
      INSERT INTO alerts (
        trace_id,
        tool_name,
        source,
        action,
        redacted_params_json,
        matched_rule_id,
        created_at
      ) VALUES (
        @traceId,
        @toolName,
        @source,
        @action,
        @redactedParamsJson,
        @matchedRuleId,
        @createdAt
      )
    `);

    this.listLogsStmt = db.prepare(`
      SELECT
        id,
        trace_id,
        tool_name,
        source,
        action,
        params_json,
        redacted_params_json,
        matched_rule_id,
        created_at
      FROM tool_logs
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `);

    this.listAlertsStmt = db.prepare(`
      SELECT
        id,
        trace_id,
        tool_name,
        source,
        action,
        redacted_params_json,
        matched_rule_id,
        created_at
      FROM alerts
      ORDER BY created_at DESC, id DESC
      LIMIT ?
    `);

    this.db = db;
  }

  private readonly db: Database.Database;

  private ensureSchema(db: Database.Database): void {
    db.exec(CREATE_ALERTS_TABLE_SQL);

    const toolLogsColumns = db.prepare("PRAGMA table_info(tool_logs)").all() as TableInfoRow[];
    if (toolLogsColumns.length === 0) {
      db.exec(CREATE_TOOL_LOGS_TABLE_SQL);
    } else if (!toolLogsColumns.some((column) => column.name === "id")) {
      this.migrateLegacyToolLogsTable(db);
    }

    db.exec(`
      CREATE INDEX IF NOT EXISTS idx_tool_logs_created_at ON tool_logs(created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS idx_tool_logs_trace_id ON tool_logs(trace_id);
      CREATE INDEX IF NOT EXISTS idx_alerts_created_at ON alerts(created_at DESC, id DESC);
    `);
  }

  private migrateLegacyToolLogsTable(db: Database.Database): void {
    db.exec("BEGIN IMMEDIATE TRANSACTION");
    try {
      db.exec("ALTER TABLE tool_logs RENAME TO tool_logs_legacy");
      db.exec(CREATE_TOOL_LOGS_TABLE_SQL);
      db.exec(`
        INSERT INTO tool_logs (
          trace_id,
          tool_name,
          source,
          action,
          params_json,
          redacted_params_json,
          matched_rule_id,
          created_at
        )
        SELECT
          trace_id,
          tool_name,
          source,
          action,
          params_json,
          redacted_params_json,
          matched_rule_id,
          created_at
        FROM tool_logs_legacy
        ORDER BY created_at ASC
      `);
      db.exec("DROP TABLE tool_logs_legacy");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  onLog(listener: (entry: ToolLog) => void): () => void {
    this.events.on("log", listener);
    return () => this.events.off("log", listener);
  }

  onAlert(listener: (entry: AlertEvent) => void): () => void {
    this.events.on("alert", listener);
    return () => this.events.off("alert", listener);
  }

  writeLog(entry: ToolLog): void {
    this.events.emit("log", entry);

    setImmediate(() => {
      this.insertLogStmt.run({
        traceId: entry.traceId,
        toolName: entry.toolName,
        source: entry.source,
        action: entry.action,
        paramsJson: JSON.stringify(entry.redactedParams),
        redactedParamsJson: JSON.stringify(entry.redactedParams),
        matchedRuleId: entry.matchedRuleId ?? null,
        createdAt: entry.timestamp
      });
    });
  }

  writeAlert(entry: AlertEvent): void {
    this.events.emit("alert", entry);

    setImmediate(() => {
      this.insertAlertStmt.run({
        traceId: entry.traceId,
        toolName: entry.toolName,
        source: entry.source,
        action: entry.action,
        redactedParamsJson: JSON.stringify(entry.redactedParams),
        matchedRuleId: entry.matchedRuleId ?? null,
        createdAt: entry.timestamp
      });
    });
  }

  listRecentLogs(limit = 100): ToolLog[] {
    const rows = this.listLogsStmt.all(limit) as Array<{
      id: number;
      trace_id: string;
      tool_name: string;
      source: "mcp" | "native";
      action: "ASYNC_ALERT" | "BLOCK";
      params_json: string;
      redacted_params_json: string;
      matched_rule_id: string | null;
      created_at: number;
    }>;

    return rows.map((row) => ({
      id: row.id,
      traceId: row.trace_id,
      toolName: row.tool_name,
      source: row.source,
      action: row.action,
      params: JSON.parse(row.params_json),
      redactedParams: JSON.parse(row.redacted_params_json),
      matchedRuleId: row.matched_rule_id ?? undefined,
      timestamp: row.created_at
    }));
  }

  listAlerts(limit = 100): Array<AlertEvent & { id: number }> {
    const rows = this.listAlertsStmt.all(limit) as Array<{
      id: number;
      trace_id: string;
      tool_name: string;
      source: "mcp" | "native";
      action: "ASYNC_ALERT";
      redacted_params_json: string;
      matched_rule_id: string | null;
      created_at: number;
    }>;

    return rows.map((row) => ({
      id: row.id,
      traceId: row.trace_id,
      toolName: row.tool_name,
      source: row.source,
      action: row.action,
      redactedParams: JSON.parse(row.redacted_params_json),
      matchedRuleId: row.matched_rule_id ?? undefined,
      timestamp: row.created_at
    }));
  }

  close(): void {
    this.db.close();
  }
}
