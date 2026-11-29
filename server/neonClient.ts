export type PipelineQueueName =
  | "research"
  | "re_research"
  | "sync"
  | "verification"
  | "flagged"
  | "conflict"
  | "verified"
  | "pending_review"
  | "all";

interface EnvSlotResult {
  varName: string | null;
  value: string;
}

function pickEnv(candidates: string[]): EnvSlotResult {
  for (const name of candidates) {
    const raw = process.env[name];
    if (typeof raw === "string" && raw.trim() !== "") {
      return { varName: name, value: raw.trim() };
    }
  }
  return { varName: null, value: "" };
}

export function inspectPipelineEnvVars(): {
  neonUrlVar: string | null;
  neonKeyVar: string | null;
  commandCodeKeyVar: string | null;
  firecrawlKeyVar: string | null;
  tavilyKeyVar: string | null;
  geminiKeyVar: string | null;
  detectedKeyNames: string[];
} {
  const neonUrl = pickEnv([
    "NEON_DATA_API_URL",
    "NEON_DATA_API",
    "NEON_REST_URL",
    "NEON_DATA_URL",
    "neon_data_api_url",
    "neon_data_api",
  ]);
  const neonKey = pickEnv([
    "NEON_DATA_API_KEY",
    "NEON_API_KEY",
    "NEON_AUTH_TOKEN",
    "NEON_DATA_API_TOKEN",
    "NEON_TOKEN",
    "neon_data_api_key",
    "neon_api_key",
  ]);
  const ccKey = pickEnv([
    "COMMANDCODE_API_KEY",
    "COMMAND_CODE_API_KEY",
    "COMMANDCODE_KEY",
    "commandcode_api_key",
    "command_code_api_key",
  ]);
  const fcKey = pickEnv(["FIRECRAWL_API_KEY", "firecrawl_api_key"]);
  const tavilyKey = pickEnv(["TAVILY_API_KEY", "tavily_api_key"]);
  const geminiKey = pickEnv([
    "gemini_api_key2",
    "GEMINI_API_KEY2",
    "GEMINI_API_KEY",
    "gemini_api_key",
  ]);

  const detectedKeyNames = Object.keys(process.env)
    .filter(
      (k) =>
        /(neon|data_api|firecrawl|tavily|command_?code|bucket|r2_|gemini)/i.test(
          k
        ) && Boolean(process.env[k]?.trim())
    )
    .sort();

  return {
    neonUrlVar: neonUrl.varName,
    neonKeyVar: neonKey.varName,
    commandCodeKeyVar: ccKey.varName,
    firecrawlKeyVar: fcKey.varName,
    tavilyKeyVar: tavilyKey.varName,
    geminiKeyVar: geminiKey.varName,
    detectedKeyNames,
  };
}

function getValidatedNeonConfig(): {
  baseUrl: string;
  apiKey: string;
  host: string;
} {
  const urlSlot = pickEnv([
    "NEON_DATA_API_URL",
    "NEON_DATA_API",
    "NEON_REST_URL",
    "NEON_DATA_URL",
    "neon_data_api_url",
    "neon_data_api",
  ]);
  const keySlot = pickEnv([
    "NEON_DATA_API_KEY",
    "NEON_API_KEY",
    "NEON_AUTH_TOKEN",
    "NEON_DATA_API_TOKEN",
    "NEON_TOKEN",
    "neon_data_api_key",
    "neon_api_key",
  ]);

  if (!urlSlot.value) {
    throw new Error(
      "NEON_DATA_API_URL is not configured in environment variables."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(urlSlot.value);
  } catch {
    throw new Error("NEON_DATA_API_URL is not a valid URL.");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("NEON_DATA_API_URL must use https://.");
  }

  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.startsWith("127.") ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    host === "169.254.169.254"
  ) {
    throw new Error("NEON_DATA_API_URL host is not permitted.");
  }

  return {
    baseUrl: urlSlot.value.replace(/\/+$/, ""),
    apiKey: keySlot.value,
    host: parsed.hostname,
  };
}

export async function neonRequest<T = unknown>(
  tableOrPath: string,
  options: {
    method?: "GET" | "POST" | "PATCH" | "DELETE" | "HEAD";
    query?: Record<string, string | undefined>;
    body?: unknown;
    prefer?: string[];
    signal?: AbortSignal;
  } = {}
): Promise<{
  ok: boolean;
  status: number;
  data: T | null;
  totalCount: number | null;
  error?: string;
}> {
  const cfg = getValidatedNeonConfig();
  const cleanPath = tableOrPath.replace(/^\/+/, "");
  const url = new URL(`${cfg.baseUrl}/${cleanPath}`);

  if (options.query) {
    for (const [k, v] of Object.entries(options.query)) {
      if (v !== undefined && v !== "") {
        url.searchParams.append(k, v);
      }
    }
  }

  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (cfg.apiKey) {
    headers["Authorization"] = `Bearer ${cfg.apiKey}`;
    headers["apikey"] = cfg.apiKey;
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (options.prefer && options.prefer.length > 0) {
    headers["Prefer"] = options.prefer.join(", ");
  }

  const resp = await fetch(url.toString(), {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: options.signal ?? AbortSignal.timeout(15000),
  });

  const contentRange = resp.headers.get("content-range");
  let totalCount: number | null = null;
  if (contentRange) {
    const slashIdx = contentRange.lastIndexOf("/");
    if (slashIdx !== -1) {
      const countStr = contentRange.slice(slashIdx + 1).trim();
      const parsedCount = Number(countStr);
      if (Number.isFinite(parsedCount)) {
        totalCount = parsedCount;
      }
    }
  }

  const rawText = await resp.text();
  if (!resp.ok) {
    let errMsg = `Neon Data API HTTP ${resp.status}`;
    try {
      const parsedErr = JSON.parse(rawText);
      if (parsedErr?.message) errMsg += `: ${parsedErr.message}`;
      else if (parsedErr?.error) errMsg += `: ${parsedErr.error}`;
      else if (rawText) errMsg += `: ${rawText.slice(0, 240)}`;
    } catch {
      if (rawText) errMsg += `: ${rawText.slice(0, 240)}`;
    }
    return { ok: false, status: resp.status, data: null, totalCount, error: errMsg };
  }

  if (!rawText.trim()) {
    return { ok: true, status: resp.status, data: null, totalCount };
  }

  try {
    return {
      ok: true,
      status: resp.status,
      data: JSON.parse(rawText) as T,
      totalCount,
    };
  } catch {
    return {
      ok: false,
      status: resp.status,
      data: null,
      totalCount,
      error: "Neon Data API returned non-JSON response.",
    };
  }
}

const QUEUE_FILTERS: Record<PipelineQueueName, Record<string, string>> = {
  research: {
    duplicate_of: "is.null",
    research_status: "eq.not_researched",
  },
  re_research: {
    duplicate_of: "is.null",
    research_origin: "eq.re_research",
    research_status: "neq.pending_review",
  },
  sync: {
    duplicate_of: "is.null",
    sync_status: "in.(pending,held,conflict,applied_with_gaps)",
  },
  verification: {
    duplicate_of: "is.null",
    sync_status: "eq.applied",
    verification_status: "eq.unverified",
  },
  flagged: {
    duplicate_of: "is.null",
    verification_status: "eq.flagged",
  },
  conflict: {
    duplicate_of: "is.null",
    or: "(sync_status.eq.conflict,research_origin.eq.conflict)",
  },
  verified: {
    duplicate_of: "is.null",
    verification_status: "eq.verified",
  },
  pending_review: {
    duplicate_of: "is.null",
    research_status: "eq.pending_review",
  },
  all: {
    duplicate_of: "is.null",
  },
};

export async function getNeonQueueCounts(): Promise<{
  connected: boolean;
  host?: string;
  counts: Record<string, number | null>;
  tablesAccessible: Record<string, boolean>;
  error?: string;
}> {
  let cfgHost = "";
  try {
    cfgHost = getValidatedNeonConfig().host;
  } catch (err) {
    return {
      connected: false,
      counts: {},
      tablesAccessible: {},
      error: err instanceof Error ? err.message : "Neon Data API not configured.",
    };
  }

  const counts: Record<string, number | null> = {};
  const queueNames: PipelineQueueName[] = [
    "all",
    "research",
    "re_research",
    "sync",
    "verification",
    "flagged",
    "conflict",
    "verified",
    "pending_review",
  ];

  let firstError: string | undefined;

  await Promise.all(
    queueNames.map(async (q) => {
      const r = await neonRequest<unknown[]>("institutions", {
        method: "GET",
        query: {
          select: "id",
          limit: "1",
          ...QUEUE_FILTERS[q],
        },
        prefer: ["count=exact"],
      });
      if (!r.ok && !firstError) {
        firstError = r.error;
      }
      counts[q] = r.ok ? r.totalCount : null;
    })
  );

  const tablesAccessible: Record<string, boolean> = {
    institutions: counts.all !== null,
  };

  for (const tbl of [
    "institution_research_staging",
    "source_evidence",
    "research_runs",
  ]) {
    const probe = await neonRequest<unknown[]>(tbl, {
      method: "GET",
      query: { select: "*", limit: "1" },
    });
    tablesAccessible[tbl] = probe.ok;
  }

  return {
    connected: tablesAccessible.institutions,
    host: cfgHost,
    counts,
    tablesAccessible,
    ...(firstError && !tablesAccessible.institutions ? { error: firstError } : {}),
  };
}

export async function fetchQueueInstitutions(params: {
  queue: PipelineQueueName;
  limit: number;
  offset?: number;
  search?: string;
}): Promise<{
  rows: Array<Record<string, unknown>>;
  stagingById: Record<string, Record<string, unknown>>;
  totalCount: number | null;
}> {
  const safeQueue: PipelineQueueName =
    params.queue in QUEUE_FILTERS ? params.queue : "all";
  const safeLimit = Math.max(1, Math.min(200, Math.floor(params.limit || 20)));
  const safeOffset = Math.max(0, Math.floor(params.offset || 0));

  const query: Record<string, string> = {
    select: "*",
    order: "updated_at.asc,id.asc",
    limit: String(safeLimit),
    offset: String(safeOffset),
    ...QUEUE_FILTERS[safeQueue],
  };

  const trimmedSearch = params.search?.trim();
  if (trimmedSearch) {
    const escaped = trimmedSearch.replace(/[(),*]/g, " ").trim();
    if (escaped) {
      query.name = `ilike.*${escaped}*`;
    }
  }

  const res = await neonRequest<Array<Record<string, unknown>>>("institutions", {
    method: "GET",
    query,
    prefer: ["count=exact"],
  });

  if (!res.ok) {
    throw new Error(res.error || "Failed to fetch institutions from Neon.");
  }

  const rows = Array.isArray(res.data) ? res.data : [];
  const ids = rows
    .map((r) => String(r.id || "").trim())
    .filter((id) => /^[A-Za-z0-9._-]+$/.test(id));

  const stagingById: Record<string, Record<string, unknown>> = {};
  if (ids.length > 0) {
    const stgRes = await neonRequest<Array<Record<string, unknown>>>(
      "institution_research_staging",
      {
        method: "GET",
        query: {
          select: "*",
          institution_id: `in.(${ids.join(",")})`,
        },
      }
    );
    if (stgRes.ok && Array.isArray(stgRes.data)) {
      for (const s of stgRes.data) {
        const iid = String(s.institution_id || "").trim();
        if (iid) stagingById[iid] = s;
      }
    }
  }

  return {
    rows,
    stagingById,
    totalCount: res.totalCount,
  };
}

export async function fetchInstitutionBundle(institutionId: string): Promise<{
  institution: Record<string, unknown> | null;
  staging: Record<string, unknown> | null;
  sourceEvidence: Array<Record<string, unknown>>;
  researchRuns: Array<Record<string, unknown>>;
}> {
  const cleanId = String(institutionId || "").trim();
  if (!/^[A-Za-z0-9._-]{2,120}$/.test(cleanId)) {
    throw new Error("Invalid institution ID format.");
  }

  const [instRes, stgRes, evRes, runsRes] = await Promise.all([
    neonRequest<Array<Record<string, unknown>>>("institutions", {
      query: { select: "*", id: `eq.${cleanId}`, limit: "1" },
    }),
    neonRequest<Array<Record<string, unknown>>>(
      "institution_research_staging",
      {
        query: { select: "*", institution_id: `eq.${cleanId}`, limit: "1" },
      }
    ),
    neonRequest<Array<Record<string, unknown>>>("source_evidence", {
      query: {
        select: "*",
        institution_id: `eq.${cleanId}`,
        order: "fetched_at.desc",
        limit: "50",
      },
    }),
    neonRequest<Array<Record<string, unknown>>>("research_runs", {
      query: {
        select: "*",
        institution_id: `eq.${cleanId}`,
        order: "started_at.desc",
        limit: "10",
      },
    }),
  ]);

  if (!instRes.ok) {
    throw new Error(instRes.error || "Failed to load institution from Neon.");
  }

  return {
    institution: instRes.data?.[0] ?? null,
    staging: stgRes.ok ? stgRes.data?.[0] ?? null : null,
    sourceEvidence: evRes.ok && Array.isArray(evRes.data) ? evRes.data : [],
    researchRuns: runsRes.ok && Array.isArray(runsRes.data) ? runsRes.data : [],
  };
}
