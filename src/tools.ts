import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { ouraGet } from "./oura.js";
import { resolveDate, toDateTime } from "./dates.js";

const readOnly = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
} as const;

// Shared date-range input for the daily_* endpoints.
const DateRange = {
  start_date: z
    .string()
    .optional()
    .describe("Start date: 'today', 'yesterday', or YYYY-MM-DD. Defaults to 7 days ago."),
  end_date: z
    .string()
    .optional()
    .describe("End date: 'today', 'yesterday', or YYYY-MM-DD. Defaults to today."),
};

function ok(data: unknown) {
  const output = { count: Array.isArray((data as any)?.data) ? (data as any).data.length : undefined, ...((data as any) ?? {}) };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(output, null, 2) }],
    structuredContent: output as Record<string, unknown>,
  };
}

function fail(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: "text" as const, text: `Error: ${message}` }], isError: true };
}

// Generic daily_* endpoint registration to avoid duplication.
function registerDaily(
  server: McpServer,
  name: string,
  path: string,
  title: string,
  description: string
) {
  server.registerTool(
    name,
    { title, description, inputSchema: DateRange, annotations: readOnly },
    async ({ start_date, end_date }) => {
      try {
        const start = resolveDate(start_date, 7);
        const end = resolveDate(end_date, 0);
        return ok(await ouraGet(path, { start_date: start, end_date: end }));
      } catch (e) {
        return fail(e);
      }
    }
  );
}

export function registerTools(server: McpServer): void {
  registerDaily(
    server,
    "oura_get_daily_sleep",
    "daily_sleep",
    "Oura Daily Sleep Scores",
    "Daily sleep score (0-100) and its contributors: total sleep, REM, deep sleep, latency, efficiency, restfulness, timing. One record per night. Use for sleep-quality trends. Args: start_date, end_date ('today'|'yesterday'|YYYY-MM-DD). Returns { count, data: [...] }."
  );

  registerDaily(
    server,
    "oura_get_daily_readiness",
    "daily_readiness",
    "Oura Daily Readiness Scores",
    "Daily readiness score (0-100) with contributors: resting heart rate, HRV balance, body temperature deviation, recovery index, sleep balance, activity balance. Best single indicator of recovery. Args: start_date, end_date. Returns { count, data: [...] }."
  );

  registerDaily(
    server,
    "oura_get_daily_activity",
    "daily_activity",
    "Oura Daily Activity Scores",
    "Daily activity score (0-100) with steps, active/total calories, MET minutes, sedentary and active time, and target met. Args: start_date, end_date. Returns { count, data: [...] }."
  );

  registerDaily(
    server,
    "oura_get_daily_spo2",
    "daily_spo2",
    "Oura Daily SpO2 (Blood Oxygen)",
    "Daily average blood-oxygen percentage and breathing-disturbance index measured during sleep. Args: start_date, end_date. Returns { count, data: [...] }."
  );

  registerDaily(
    server,
    "oura_get_daily_stress",
    "daily_stress",
    "Oura Daily Stress",
    "Daily stress and recovery summary: high-stress and recovery time in seconds, plus a daytime stress qualifier. Args: start_date, end_date. Returns { count, data: [...] }."
  );

  // Detailed sleep sessions (not the daily summary): phases, HR, HRV, breathing.
  server.registerTool(
    "oura_get_sleep_periods",
    {
      title: "Oura Sleep Periods (Detailed Sessions)",
      description:
        "Detailed sleep sessions (naps included): bedtime start/end, time in each stage (deep/light/REM/awake), average heart rate, lowest heart rate, average HRV, respiratory rate, and per-session 5-minute hypnogram. More granular than oura_get_daily_sleep. Args: start_date, end_date. Returns { count, data: [...] }.",
      inputSchema: DateRange,
      annotations: readOnly,
    },
    async ({ start_date, end_date }) => {
      try {
        const start = resolveDate(start_date, 7);
        const end = resolveDate(end_date, 0);
        return ok(await ouraGet("sleep", { start_date: start, end_date: end }));
      } catch (e) {
        return fail(e);
      }
    }
  );

  // Heart rate uses ISO datetime params, not plain dates.
  server.registerTool(
    "oura_get_heart_rate",
    {
      title: "Oura Heart Rate (Time Series)",
      description:
        "Time-series heart-rate samples (bpm) with timestamp and source (awake/rest/sleep/workout). Can be high-volume; keep ranges short (1-3 days). Args: start_date, end_date ('today'|'yesterday'|YYYY-MM-DD); the full day is covered automatically. Returns { count, data: [...] }.",
      inputSchema: DateRange,
      annotations: readOnly,
    },
    async ({ start_date, end_date }) => {
      try {
        const start = resolveDate(start_date, 1);
        const end = resolveDate(end_date, 0);
        return ok(
          await ouraGet("heartrate", {
            start_datetime: toDateTime(start, false),
            end_datetime: toDateTime(end, true),
          })
        );
      } catch (e) {
        return fail(e);
      }
    }
  );

  // Personal info — no params.
  server.registerTool(
    "oura_get_personal_info",
    {
      title: "Oura Personal Info",
      description:
        "Account profile: age, biological sex, height (m), weight (kg), email. No arguments. Returns a single object.",
      inputSchema: {},
      annotations: readOnly,
    },
    async () => {
      try {
        return ok(await ouraGet("personal_info", {}));
      } catch (e) {
        return fail(e);
      }
    }
  );

  // Workflow tool: everything for one or more days in a single call — ideal for a daily check-in.
  server.registerTool(
    "oura_get_daily_summary",
    {
      title: "Oura Daily Summary (All Metrics)",
      description:
        "Convenience tool that returns sleep, readiness, activity, SpO2, and stress for a date range in ONE call — the fastest way to answer 'how am I doing today/this week'. Args: start_date, end_date ('today'|'yesterday'|YYYY-MM-DD); defaults to the last 7 days. Returns { range, sleep, readiness, activity, spo2, stress } each as an array of daily records.",
      inputSchema: DateRange,
      annotations: readOnly,
    },
    async ({ start_date, end_date }) => {
      try {
        const start = resolveDate(start_date, 7);
        const end = resolveDate(end_date, 0);
        const params = { start_date: start, end_date: end };
        const [sleep, readiness, activity, spo2, stress] = await Promise.all([
          ouraGet("daily_sleep", params),
          ouraGet("daily_readiness", params),
          ouraGet("daily_activity", params),
          ouraGet("daily_spo2", params),
          ouraGet("daily_stress", params),
        ]);
        const output = {
          range: { start_date: start, end_date: end },
          sleep: sleep.data,
          readiness: readiness.data,
          activity: activity.data,
          spo2: spo2.data,
          stress: stress.data,
        };
        return {
          content: [{ type: "text" as const, text: JSON.stringify(output, null, 2) }],
          structuredContent: output as unknown as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    }
  );

  // --- Daily health check-in logging ---
  // Appends one row to the "Steve Health Daily Log" Google Sheet via a bound
  // Apps Script web app. Column order is fixed here so it always matches the
  // sheet header, regardless of the order fields are supplied in.
  const LOG_COLUMNS = [
    "date",
    "sleep_duration_h",
    "sleep_quality",
    "sleep_score",
    "readiness_score",
    "resting_hr",
    "hrv",
    "body_temp_deviation",
    "respiratory_rate",
    "spo2",
    "exercise",
    "active_calories",
    "step_count",
    "hr_recovery",
    "prednisone_mg",
    "morning_stiffness",
    "min_until_normal",
    "brain_clarity",
    "head_pressure",
    "right_ear_pressure",
    "hand_symptoms",
    "back_pain",
    "psoriasis",
    "flexibility",
    "energy",
    "allergy_severity",
    "ear_drainage",
    "supplements_changed",
    "anything_unusual",
    "overall_vs_yesterday",
    "notes",
  ] as const;

  const logInput: Record<string, z.ZodOptional<z.ZodString>> = {};
  for (const col of LOG_COLUMNS) {
    logInput[col] = z.string().optional().describe(`Value for the '${col}' column (blank if unknown).`);
  }

  server.registerTool(
    "log_health_checkin",
    {
      title: "Log Daily Health Check-in to Sheet",
      description:
        "Append ONE row to the 'Steve Health Daily Log' Google Sheet. Pass any of the 31 named fields (date plus the 30 check-in metrics); omitted fields are written blank. Column order is enforced server-side to match the sheet header. Call this once, at the end of the daily check-in, after the user has answered the manual questions. Requires HEALTH_LOG_URL + HEALTH_LOG_SECRET to be configured.",
      inputSchema: logInput,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    async (args: Record<string, string | undefined>) => {
      try {
        const url = process.env.HEALTH_LOG_URL;
        const secret = process.env.HEALTH_LOG_SECRET;
        if (!url || !secret) {
          throw new Error(
            "Logging is not configured. Set HEALTH_LOG_URL (the Apps Script /exec URL) and HEALTH_LOG_SECRET on the server."
          );
        }
        const row = LOG_COLUMNS.map((col) => {
          const v = args[col];
          return v === undefined || v === null ? "" : String(v);
        });

        const res = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ secret, row }),
          redirect: "follow",
        });
        const text = await res.text();
        if (!res.ok) {
          throw new Error(`Sheet logging failed (HTTP ${res.status}): ${text}`);
        }
        try {
          const j = JSON.parse(text);
          if (j && j.ok === false) {
            throw new Error(`Sheet rejected the row: ${j.error ?? "unknown error"}`);
          }
        } catch (parseErr) {
          if (parseErr instanceof Error && parseErr.message.startsWith("Sheet rejected")) {
            throw parseErr;
          }
          // Non-JSON 200 from Apps Script is tolerated as success.
        }

        const output = {
          ok: true,
          logged_date: args.date ?? "",
          columns_written: row.length,
        };
        return {
          content: [
            {
              type: "text" as const,
              text: `Logged check-in row for ${args.date || "(no date provided)"} to the sheet.`,
            },
          ],
          structuredContent: output as Record<string, unknown>,
        };
      } catch (e) {
        return fail(e);
      }
    }
  );
}
