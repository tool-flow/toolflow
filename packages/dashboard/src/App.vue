<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";

type PolicyAction = "ASYNC_ALERT" | "BLOCK";
type Source = "mcp" | "native";

interface LogEntry {
  id?: number;
  traceId: string;
  toolName: string;
  source: Source;
  action: PolicyAction;
  redactedParams: Record<string, unknown>;
  matchedRuleId?: string;
  timestamp: number;
}

interface AlertEntry {
  id?: number;
  traceId: string;
  toolName: string;
  source: Source;
  action: "ASYNC_ALERT";
  redactedParams: Record<string, unknown>;
  matchedRuleId?: string;
  timestamp: number;
}

interface StatusSnapshot {
  mcpClients: number;
  mcpServers: number;
  lastMcpEventAt: number;
  lastNativeEventAt: number;
  mcpSdkReady: boolean;
}

const logs = ref<LogEntry[]>([]);
const alerts = ref<AlertEntry[]>([]);
const status = ref<StatusSnapshot>({
  mcpClients: 0,
  mcpServers: 0,
  lastMcpEventAt: 0,
  lastNativeEventAt: 0,
  mcpSdkReady: false
});
const connected = ref(false);
const adminToken =
  typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("token") ?? undefined : undefined;

let eventSource: EventSource | null = null;
let statusPollHandle: number | null = null;

const topLogs = computed(() => logs.value.slice(0, 20));
const topAlerts = computed(() => alerts.value.slice(0, 20));

function formatTime(timestamp: number): string {
  if (!timestamp) {
    return "-";
  }

  return new Date(timestamp).toLocaleString();
}

function withToken(path: string): string {
  if (!adminToken) {
    return path;
  }

  const separator = path.includes("?") ? "&" : "?";
  return `${path}${separator}token=${encodeURIComponent(adminToken)}`;
}

async function loadInitialData(): Promise<void> {
  const [logRes, alertRes, statusRes] = await Promise.all([
    fetch(withToken("/api/logs?limit=50")),
    fetch(withToken("/api/alerts?limit=50")),
    fetch(withToken("/api/status"))
  ]);

  if (logRes.ok) {
    const payload = (await logRes.json()) as { logs: LogEntry[] };
    logs.value = payload.logs;
  }

  if (alertRes.ok) {
    const payload = (await alertRes.json()) as { alerts: AlertEntry[] };
    alerts.value = payload.alerts;
  }

  if (statusRes.ok) {
    status.value = (await statusRes.json()) as StatusSnapshot;
  }
}

function attachStream(): void {
  eventSource = new EventSource(withToken("/api/logs/stream"));

  eventSource.addEventListener("open", () => {
    connected.value = true;
  });

  eventSource.addEventListener("error", () => {
    connected.value = false;
  });

  eventSource.addEventListener("bootstrap", (event) => {
    const message = JSON.parse((event as MessageEvent).data) as {
      logs: LogEntry[];
      alerts: AlertEntry[];
      status: StatusSnapshot;
    };

    logs.value = message.logs;
    alerts.value = message.alerts;
    status.value = message.status;
  });

  eventSource.addEventListener("log", (event) => {
    const message = JSON.parse((event as MessageEvent).data) as LogEntry;
    logs.value = [message, ...logs.value].slice(0, 100);
  });

  eventSource.addEventListener("alert", (event) => {
    const message = JSON.parse((event as MessageEvent).data) as AlertEntry;
    alerts.value = [message, ...alerts.value].slice(0, 100);
  });
}

onMounted(async () => {
  await loadInitialData();
  attachStream();

  statusPollHandle = window.setInterval(async () => {
    const response = await fetch(withToken("/api/status"));
    if (response.ok) {
      status.value = (await response.json()) as StatusSnapshot;
    }
  }, 5000);
});

onUnmounted(() => {
  eventSource?.close();
  if (statusPollHandle) {
    window.clearInterval(statusPollHandle);
  }
});
</script>

<template>
  <main class="mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-6 px-4 py-8 md:px-8">
    <header class="rounded-box border border-cyan-400/30 bg-slate-900/70 p-6 shadow-neon backdrop-blur">
      <div class="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p class="text-xs uppercase tracking-[0.25em] text-cyan-300">Security & Observability Middleware</p>
          <h1 class="mt-2 text-3xl font-semibold text-cyan-100">Toolflow Control Surface</h1>
        </div>
        <div class="badge badge-lg" :class="connected ? 'badge-success' : 'badge-error'">
          {{ connected ? "SSE Connected" : "SSE Disconnected" }}
        </div>
      </div>
      <div class="mt-5 grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div class="rounded-lg border border-cyan-400/20 bg-slate-950/40 p-3">
          <p class="text-xs text-slate-400">MCP Clients</p>
          <p class="text-2xl font-semibold text-cyan-200">{{ status.mcpClients }}</p>
        </div>
        <div class="rounded-lg border border-emerald-400/20 bg-slate-950/40 p-3">
          <p class="text-xs text-slate-400">MCP Servers</p>
          <p class="text-2xl font-semibold text-emerald-200">{{ status.mcpServers }}</p>
        </div>
        <div class="rounded-lg border border-violet-400/20 bg-slate-950/40 p-3">
          <p class="text-xs text-slate-400">MCP SDK</p>
          <p class="text-2xl font-semibold" :class="status.mcpSdkReady ? 'text-violet-200' : 'text-slate-500'">
            {{ status.mcpSdkReady ? "Ready" : "Missing" }}
          </p>
        </div>
      </div>
    </header>

    <section class="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <article class="rounded-box border border-slate-700/70 bg-slate-900/70 p-5">
        <div class="mb-4 flex items-center justify-between">
          <h2 class="text-lg font-medium text-cyan-100">Live Log Stream</h2>
          <span class="badge badge-outline">{{ topLogs.length }} entries</span>
        </div>
        <div class="max-h-[32rem] overflow-auto">
          <table class="table table-sm">
            <thead>
              <tr>
                <th>Time</th>
                <th>Tool</th>
                <th>Source</th>
                <th>Action</th>
                <th>Trace</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(entry, idx) in topLogs"
                :key="entry.id ?? `${entry.traceId}:${entry.timestamp}:${idx}`"
                class="hover"
              >
                <td class="text-xs text-slate-400">{{ formatTime(entry.timestamp) }}</td>
                <td class="text-cyan-200">{{ entry.toolName }}</td>
                <td>
                  <span class="badge badge-ghost badge-xs">{{ entry.source }}</span>
                </td>
                <td>
                  <span class="badge badge-xs" :class="entry.action === 'BLOCK' ? 'badge-error' : 'badge-warning'">
                    {{ entry.action }}
                  </span>
                </td>
                <td class="font-mono text-xs text-slate-300">{{ entry.traceId.slice(0, 8) }}...</td>
              </tr>
            </tbody>
          </table>
        </div>
      </article>

      <article class="rounded-box border border-slate-700/70 bg-slate-900/70 p-5">
        <div class="mb-4 flex items-center justify-between">
          <h2 class="text-lg font-medium text-amber-100">Alert History</h2>
          <span class="badge badge-outline">{{ topAlerts.length }} alerts</span>
        </div>
        <div class="max-h-[32rem] overflow-auto">
          <table class="table table-sm">
            <thead>
              <tr>
                <th>Time</th>
                <th>Tool</th>
                <th>Rule</th>
                <th>Trace</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="(entry, idx) in topAlerts"
                :key="entry.id ?? `${entry.traceId}:${entry.timestamp}:${idx}`"
                class="hover"
              >
                <td class="text-xs text-slate-400">{{ formatTime(entry.timestamp) }}</td>
                <td class="text-amber-200">{{ entry.toolName }}</td>
                <td class="text-xs text-slate-300">{{ entry.matchedRuleId ?? "default" }}</td>
                <td class="font-mono text-xs text-slate-300">{{ entry.traceId.slice(0, 8) }}...</td>
              </tr>
            </tbody>
          </table>
        </div>
      </article>
    </section>

    <footer class="text-xs text-slate-400">
      Last MCP Event: {{ formatTime(status.lastMcpEventAt) }} | Last Native Event:
      {{ formatTime(status.lastNativeEventAt) }}
    </footer>
  </main>
</template>
