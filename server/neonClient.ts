import crypto from "crypto";
import { ListBucketsCommand, S3Client } from "@aws-sdk/client-s3";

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

interface NeonAuthSession {
  sessionToken: string;
  email: string;
  name?: string;
  neonJwt: string;
  jwtExpMs: number;
  cookies: string;
  createdAt: number;
}

const activeSessions = new Map<string, NeonAuthSession>();
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function pruneExpiredSessions() {
  const now = Date.now();
  for (const [k, s] of activeSessions.entries()) {
    if (now - s.createdAt > SESSION_TTL_MS) {
      activeSessions.delete(k);
    }
  }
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

export const LOCK_SCHEMA_MIGRATION_SQL = `ALTER TABLE public.institutions
  ADD COLUMN IF NOT EXISTS locked_fields text[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS column_state_jsonb jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_institutions_locked_fields_gin
  ON public.institutions USING gin (locked_fields);`;

export interface S3BucketConfig {
  configured: boolean;
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicBaseUrl: string;
  forcePathStyle: boolean;
  missingVars: string[];
  discoveryError?: string;
}

let cachedDiscoveredBucket: {
  cacheKey: string;
  bucket: string;
  error?: string;
} | null = null;

function shouldForcePathStyle(endpoint: string): boolean {
  const override = pickEnv(["AWS_S3_FORCE_PATH_STYLE", "S3_FORCE_PATH_STYLE"]).value.toLowerCase();
  if (override === "true" || override === "1") return true;
  if (override === "false" || override === "0") return false;
  return !/amazonaws\.com|storage\.tigris\.dev|storageapi\.dev/i.test(endpoint);
}

export function getS3BucketConfig(): S3BucketConfig {
  const rawEndpoint = pickEnv([
    "AWS_ENDPOINT_URL_S3",
    "S3_ENDPOINT",
    "R2_ENDPOINT",
    "TIGRIS_ENDPOINT",
    "BUCKET_ENDPOINT",
  ]).value;
  let endpoint = rawEndpoint.replace(/\/+$/, "");

  let bucket = pickEnv([
    "AWS_S3_BUCKET",
    "S3_BUCKET",
    "S3_BUCKET_NAME",
    "BUCKET_NAME",
    "R2_BUCKET",
    "TIGRIS_BUCKET",
  ]).value;

  // If AWS_ENDPOINT_URL_S3 includes a bucket path (e.g. https://host/my-bucket), extract it automatically
  if (endpoint && !bucket) {
    try {
      const parsed = new URL(endpoint);
      const pathSegments = parsed.pathname.split("/").filter(Boolean);
      if (pathSegments.length > 0) {
        bucket = pathSegments[0];
        endpoint = parsed.origin;
      }
    } catch {
      // Keep raw endpoint string if not parseable yet
    }
  }

  const region =
    pickEnv(["AWS_REGION", "S3_REGION", "R2_REGION", "TIGRIS_REGION"]).value ||
    "eu-central-1";
  const accessKeyId = pickEnv([
    "AWS_ACCESS_KEY_ID",
    "S3_ACCESS_KEY_ID",
    "R2_ACCESS_KEY_ID",
    "TIGRIS_ACCESS_KEY_ID",
  ]).value;
  const secretAccessKey = pickEnv([
    "AWS_SECRET_ACCESS_KEY",
    "S3_SECRET_ACCESS_KEY",
    "R2_SECRET_ACCESS_KEY",
    "TIGRIS_SECRET_ACCESS_KEY",
  ]).value;

  const cacheKey = `${endpoint}|${accessKeyId}|${region}`;
  let discoveryError: string | undefined;
  if (!bucket && cachedDiscoveredBucket && cachedDiscoveredBucket.cacheKey === cacheKey) {
    bucket = cachedDiscoveredBucket.bucket;
    discoveryError = cachedDiscoveredBucket.error;
  }

  const explicitPublicBaseUrl = pickEnv([
    "AWS_S3_PUBLIC_BASE_URL",
    "S3_PUBLIC_BASE_URL",
    "BUCKET_PUBLIC_URL",
    "R2_PUBLIC_URL",
    "R2_PUBLIC_BASE_URL",
    "LOGO_PUBLIC_BASE_URL",
  ]).value.replace(/\/+$/, "");

  const forcePathStyle = shouldForcePathStyle(endpoint);

  let publicBaseUrl = explicitPublicBaseUrl;
  if (!publicBaseUrl && endpoint && bucket) {
    try {
      const parsed = new URL(endpoint);
      if (!forcePathStyle && !parsed.hostname.startsWith(`${bucket}.`)) {
        publicBaseUrl = `${parsed.protocol}//${bucket}.${parsed.host}`;
      } else {
        publicBaseUrl = `${endpoint}/${bucket}`;
      }
    } catch {
      publicBaseUrl = `${endpoint}/${bucket}`;
    }
  }

  const missingVars: string[] = [];
  if (!endpoint) missingVars.push("AWS_ENDPOINT_URL_S3");
  if (!accessKeyId) missingVars.push("AWS_ACCESS_KEY_ID");
  if (!secretAccessKey) missingVars.push("AWS_SECRET_ACCESS_KEY");

  return {
    configured: missingVars.length === 0,
    endpoint,
    bucket,
    region,
    accessKeyId,
    secretAccessKey,
    publicBaseUrl,
    forcePathStyle,
    missingVars,
    ...(discoveryError ? { discoveryError } : {}),
  };
}

export function createS3Client(cfg: S3BucketConfig): S3Client {
  return new S3Client({
    region: cfg.region || "eu-central-1",
    endpoint: cfg.endpoint,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
    forcePathStyle: cfg.forcePathStyle,
  });
}

export async function resolveS3BucketConfig(): Promise<S3BucketConfig> {
  const cfg = getS3BucketConfig();
  if (!cfg.configured || cfg.bucket) {
    return cfg;
  }

  const cacheKey = `${cfg.endpoint}|${cfg.accessKeyId}|${cfg.region}`;
  if (cachedDiscoveredBucket && cachedDiscoveredBucket.cacheKey === cacheKey) {
    return cfg;
  }

  try {
    const client = createS3Client(cfg);
    const out = await client.send(new ListBucketsCommand({}));
    const firstBucket = out.Buckets?.find((b) => Boolean(b.Name?.trim()))?.Name?.trim() || "";
    if (firstBucket) {
      cachedDiscoveredBucket = { cacheKey, bucket: firstBucket };
    } else {
      cachedDiscoveredBucket = {
        cacheKey,
        bucket: "",
        error: "No buckets returned by ListBuckets. Set AWS_S3_BUCKET if needed.",
      };
    }
  } catch (err) {
    cachedDiscoveredBucket = {
      cacheKey,
      bucket: "",
      error:
        err instanceof Error
          ? `Bucket auto-discovery failed (${err.message}). Set AWS_S3_BUCKET or include /<bucket> in AWS_ENDPOINT_URL_S3.`
          : "Bucket auto-discovery failed. Set AWS_S3_BUCKET.",
    };
  }

  return getS3BucketConfig();
}

export function inspectPipelineEnvVars(): {
  neonUrlVar: string | null;
  neonAuthUrlVar: string | null;
  neonKeyVar: string | null;
  commandCodeKeyVar: string | null;
  firecrawlKeyVar: string | null;
  tavilyKeyVar: string | null;
  geminiKeyVar: string | null;
  s3Configured: boolean;
  s3Bucket: string | null;
  s3PublicBaseUrl: string | null;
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
  const neonAuthUrl = pickEnv([
    "NEON_AUTH_URL",
    "NEON_AUTH_BASE_URL",
    "neon_auth_url",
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
    "GOOGLE_API_KEY",
    "API_KEY",
  ]);
  const s3Cfg = getS3BucketConfig();

  const detectedKeyNames = Object.keys(process.env)
    .filter(
      (k) =>
        /(neon|data_api|firecrawl|tavily|command_?code|bucket|r2_|s3_|tigris|gemini|aws_)/i.test(
          k
        ) && Boolean(process.env[k]?.trim())
    )
    .sort();

  return {
    neonUrlVar: neonUrl.varName,
    neonAuthUrlVar: neonAuthUrl.varName,
    neonKeyVar: neonKey.varName,
    commandCodeKeyVar: ccKey.varName,
    firecrawlKeyVar: fcKey.varName,
    tavilyKeyVar: tavilyKey.varName,
    geminiKeyVar: geminiKey.varName,
    s3Configured: s3Cfg.configured,
    s3Bucket: s3Cfg.bucket || null,
    s3PublicBaseUrl: s3Cfg.publicBaseUrl || null,
    detectedKeyNames,
  };
}

function validateHttpsPublicUrl(rawUrl: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`${label} is not a valid URL.`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`${label} must use https://.`);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host.startsWith("127.") ||
    host.startsWith("10.") ||
    host.startsWith("192.168.") ||
    host === "169.254.169.254"
  ) {
    throw new Error(`${label} host is not permitted.`);
  }
  return parsed;
}

function getValidatedNeonConfig(): {
  baseUrl: string;
  staticKey: string;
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

  const parsed = validateHttpsPublicUrl(urlSlot.value, "NEON_DATA_API_URL");
  return {
    baseUrl: urlSlot.value.replace(/\/+$/, ""),
    staticKey: keySlot.value,
    host: parsed.hostname,
  };
}

function getValidatedNeonAuthUrl(): string {
  const authSlot = pickEnv([
    "NEON_AUTH_URL",
    "NEON_AUTH_BASE_URL",
    "neon_auth_url",
  ]);
  if (!authSlot.value) {
    throw new Error("NEON_AUTH_URL is not configured in environment variables.");
  }
  let clean = authSlot.value.trim().replace(/\/+$/, "");
  clean = clean.replace(/\/\.well-known\/jwks\.json$/i, "");
  validateHttpsPublicUrl(clean, "NEON_AUTH_URL");
  return clean;
}

function parseJwtExpMs(jwt: string): number {
  try {
    const parts = jwt.split(".");
    if (parts.length !== 3) return Date.now() + 10 * 60 * 1000;
    const payloadJson = Buffer.from(parts[1], "base64url").toString("utf8");
    const payload = JSON.parse(payloadJson) as { exp?: number };
    if (typeof payload.exp === "number" && Number.isFinite(payload.exp)) {
      return payload.exp * 1000;
    }
  } catch {
    // Fallback
  }
  return Date.now() + 10 * 60 * 1000;
}

function looksLikeJwt(val: string | null | undefined): boolean {
  if (!val) return false;
  const parts = val.trim().split(".");
  return parts.length === 3 && parts.every((p) => p.length > 0);
}

function extractSetCookieHeader(resp: Response): string {
  const anyHeaders = resp.headers as unknown as {
    getSetCookie?: () => string[];
  };
  let rawCookies: string[] = [];
  if (typeof anyHeaders.getSetCookie === "function") {
    rawCookies = anyHeaders.getSetCookie();
  } else {
    const single = resp.headers.get("set-cookie");
    if (single) rawCookies = [single];
  }
  const pairs: string[] = [];
  for (const c of rawCookies) {
    const firstPart = c.split(";")[0]?.trim();
    if (firstPart && firstPart.includes("=")) {
      pairs.push(firstPart);
    }
  }
  return pairs.join("; ");
}

async function fetchJwtFromAuthTokenEndpoint(
  authUrl: string,
  cookies: string,
  sessionBearer?: string
): Promise<string | null> {
  if (!cookies && !sessionBearer) return null;
  const authOrigin = new URL(authUrl).origin;
  const buildHeaders = (): Record<string, string> => {
    const h: Record<string, string> = {
      Accept: "application/json",
      Origin: authOrigin,
      Referer: `${authOrigin}/`,
    };
    if (cookies) h.Cookie = cookies;
    if (sessionBearer) h.Authorization = `Bearer ${sessionBearer}`;
    return h;
  };

  for (const pathSuffix of ["/token", "/get-session"]) {
    try {
      const resp = await fetch(`${authUrl}${pathSuffix}`, {
        method: "GET",
        headers: buildHeaders(),
        signal: AbortSignal.timeout(10000),
      });
      const headerJwt = resp.headers.get("set-auth-jwt");
      if (looksLikeJwt(headerJwt)) return headerJwt!.trim();
      if (!resp.ok) continue;
      try {
        const data = (await resp.json()) as {
          token?: string;
          access_token?: string;
          jwt?: string;
        };
        if (looksLikeJwt(data?.token)) return data.token!.trim();
        if (looksLikeJwt(data?.access_token)) return data.access_token!.trim();
        if (looksLikeJwt(data?.jwt)) return data.jwt!.trim();
      } catch {
        // Ignore non-JSON body
      }
    } catch {
      // Try next endpoint
    }
  }
  return null;
}

export async function probeNeonAuthCapabilities(): Promise<{
  authConfigured: boolean;
  dataApiConfigured: boolean;
  okStatus: number | null;
  jwksStatus: number | null;
  jwksKeyCount: number;
  tokenEndpointStatus: number | null;
  dataApiRootStatus: number | null;
  dataApiWwwAuth: string | null;
}> {
  let authUrl = "";
  let dataApiUrl = "";
  try {
    authUrl = getValidatedNeonAuthUrl();
  } catch {
    authUrl = "";
  }
  try {
    dataApiUrl = getValidatedNeonConfig().baseUrl;
  } catch {
    dataApiUrl = "";
  }

  let okStatus: number | null = null;
  let jwksStatus: number | null = null;
  let jwksKeyCount = 0;
  let tokenEndpointStatus: number | null = null;
  let dataApiRootStatus: number | null = null;
  let dataApiWwwAuth: string | null = null;

  if (authUrl) {
    try {
      const r = await fetch(`${authUrl}/ok`, { signal: AbortSignal.timeout(6000) });
      okStatus = r.status;
    } catch {
      okStatus = 0;
    }
    try {
      const r = await fetch(`${authUrl}/.well-known/jwks.json`, {
        signal: AbortSignal.timeout(6000),
      });
      jwksStatus = r.status;
      if (r.ok) {
        const j = (await r.json()) as { keys?: unknown[] };
        jwksKeyCount = Array.isArray(j?.keys) ? j.keys.length : 0;
      }
    } catch {
      jwksStatus = 0;
    }
    try {
      const r = await fetch(`${authUrl}/token`, { signal: AbortSignal.timeout(6000) });
      tokenEndpointStatus = r.status;
    } catch {
      tokenEndpointStatus = 0;
    }
  }

  if (dataApiUrl) {
    try {
      const r = await fetch(`${dataApiUrl}/`, { signal: AbortSignal.timeout(6000) });
      dataApiRootStatus = r.status;
      dataApiWwwAuth = r.headers.get("www-authenticate");
    } catch {
      dataApiRootStatus = 0;
    }
  }

  return {
    authConfigured: Boolean(authUrl),
    dataApiConfigured: Boolean(dataApiUrl),
    okStatus,
    jwksStatus,
    jwksKeyCount,
    tokenEndpointStatus,
    dataApiRootStatus,
    dataApiWwwAuth,
  };
}

export async function authenticateWithNeonAuth(params: {
  mode: "sign-in" | "sign-up";
  email: string;
  password: string;
  name?: string;
}): Promise<{
  sessionToken: string;
  user: { email: string; name?: string };
  expiresAt: string;
}> {
  pruneExpiredSessions();
  const authUrl = getValidatedNeonAuthUrl();
  const authOrigin = new URL(authUrl).origin;
  const email = String(params.email || "").trim();
  const password = String(params.password || "");
  if (!email || !password) {
    throw new Error("Email and password are required.");
  }

  const endpoint =
    params.mode === "sign-up"
      ? `${authUrl}/sign-up/email`
      : `${authUrl}/sign-in/email`;

  const payload =
    params.mode === "sign-up"
      ? {
          email,
          password,
          name: (params.name || email.split("@")[0] || "Researcher").trim(),
        }
      : { email, password };

  const resp = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
      Origin: authOrigin,
      Referer: `${authOrigin}/`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });

  const rawText = await resp.text();
  let bodyJson: Record<string, unknown> = {};
  try {
    if (rawText.trim()) bodyJson = JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    bodyJson = {};
  }

  if (!resp.ok) {
    const rawMsg =
      (typeof bodyJson.message === "string" && bodyJson.message) ||
      (typeof bodyJson.error === "string" && bodyJson.error) ||
      `Neon Auth HTTP ${resp.status}${rawText ? `: ${rawText.slice(0, 140)}` : ""}`;
    if (
      params.mode === "sign-in" &&
      /invalid email or password/i.test(rawMsg)
    ) {
      throw new Error(
        "Invalid email or password in Neon Auth. (Note: Neon Auth database users are separate from your Neon Console login — switch to 'Create Account' if you have not registered in this project's Neon Auth yet.)"
      );
    }
    throw new Error(rawMsg);
  }

  const cookies = extractSetCookieHeader(resp);
  let jwt = resp.headers.get("set-auth-jwt")?.trim() || "";
  const bodyToken =
    typeof bodyJson.token === "string" ? bodyJson.token.trim() : "";
  const sessionObj = bodyJson.session as Record<string, unknown> | undefined;
  const sessionAccessToken =
    typeof sessionObj?.access_token === "string"
      ? sessionObj.access_token.trim()
      : "";
  const sessionObjToken =
    typeof sessionObj?.token === "string" ? sessionObj.token.trim() : "";

  if (!looksLikeJwt(jwt)) {
    if (looksLikeJwt(bodyToken)) {
      jwt = bodyToken;
    } else if (looksLikeJwt(sessionAccessToken)) {
      jwt = sessionAccessToken;
    } else {
      const exchanged = await fetchJwtFromAuthTokenEndpoint(
        authUrl,
        cookies,
        bodyToken || sessionObjToken || undefined
      );
      if (exchanged) jwt = exchanged;
    }
  }

  if (!looksLikeJwt(jwt)) {
    throw new Error(
      `Signed in to Neon Auth (${resp.status}), but no Data API JWT was returned (hasCookies=${Boolean(
        cookies
      )}, hasSessionToken=${Boolean(bodyToken || sessionObjToken)}). Ensure JWT / Data API Auth is enabled in Neon Console.`
    );
  }

  const userObj = bodyJson.user as Record<string, unknown> | undefined;
  const resolvedEmail =
    typeof userObj?.email === "string" ? userObj.email : email;
  const resolvedName =
    typeof userObj?.name === "string" ? userObj.name : undefined;

  const sessionToken = crypto.randomBytes(32).toString("hex");
  const jwtExpMs = parseJwtExpMs(jwt);

  activeSessions.set(sessionToken, {
    sessionToken,
    email: resolvedEmail,
    name: resolvedName,
    neonJwt: jwt,
    jwtExpMs,
    cookies,
    createdAt: Date.now(),
  });

  return {
    sessionToken,
    user: { email: resolvedEmail, name: resolvedName },
    expiresAt: new Date(jwtExpMs).toISOString(),
  };
}

export function revokeNeonSession(sessionToken: string | null | undefined): void {
  if (sessionToken) {
    activeSessions.delete(sessionToken);
  }
}

export function extractBearerSessionToken(
  authHeader: string | undefined
): string | null {
  if (!authHeader) return null;
  const match = authHeader.match(/^Bearer\s+([A-Za-z0-9._-]+)$/i);
  return match ? match[1] : null;
}

export function getSessionUserInfo(
  sessionToken: string | null
): { authenticated: boolean; user?: { email: string; name?: string } } {
  pruneExpiredSessions();
  if (!sessionToken) return { authenticated: false };
  const sess = activeSessions.get(sessionToken);
  if (!sess) return { authenticated: false };
  return {
    authenticated: true,
    user: { email: sess.email, name: sess.name },
  };
}

export async function resolveNeonJwtForSession(
  sessionToken: string | null
): Promise<string> {
  pruneExpiredSessions();
  if (sessionToken) {
    const sess = activeSessions.get(sessionToken);
    if (sess) {
      if (Date.now() > sess.jwtExpMs - 60_000 && sess.cookies) {
        try {
          const authUrl = getValidatedNeonAuthUrl();
          const refreshed = await fetchJwtFromAuthTokenEndpoint(
            authUrl,
            sess.cookies
          );
          if (refreshed && looksLikeJwt(refreshed)) {
            sess.neonJwt = refreshed;
            sess.jwtExpMs = parseJwtExpMs(refreshed);
          }
        } catch {
          // Keep existing JWT until natural expiry
        }
      }
      return sess.neonJwt;
    }
  }
  const cfg = getValidatedNeonConfig();
  return cfg.staticKey;
}

export async function neonRequest<T = unknown>(
  tableOrPath: string,
  options: {
    method?: "GET" | "POST" | "PATCH" | "DELETE" | "HEAD";
    query?: Record<string, string | undefined>;
    body?: unknown;
    prefer?: string[];
    signal?: AbortSignal;
    sessionToken?: string | null;
  } = {}
): Promise<{
  ok: boolean;
  status: number;
  data: T | null;
  totalCount: number | null;
  error?: string;
}> {
  const cfg = getValidatedNeonConfig();
  const bearerJwt = await resolveNeonJwtForSession(options.sessionToken ?? null);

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
  if (bearerJwt) {
    headers["Authorization"] = `Bearer ${bearerJwt}`;
    headers["apikey"] = bearerJwt;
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
    return {
      ok: false,
      status: resp.status,
      data: null,
      totalCount,
      error: errMsg,
    };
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

export async function probeLockSchemaReady(
  sessionToken?: string | null
): Promise<{ ready: boolean; error?: string }> {
  try {
    const res = await neonRequest<unknown[]>("institutions", {
      method: "GET",
      query: {
        select: "id,locked_fields,column_state_jsonb",
        limit: "1",
      },
      sessionToken,
    });
    if (res.ok) {
      return { ready: true };
    }
    return {
      ready: false,
      error: res.error || "Lock columns locked_fields / column_state_jsonb not found.",
    };
  } catch (err) {
    return {
      ready: false,
      error: err instanceof Error ? err.message : "Unable to probe lock schema.",
    };
  }
}

export async function getNeonQueueCounts(
  sessionToken?: string | null
): Promise<{
  connected: boolean;
  host?: string;
  authMode: "neon_auth_session" | "static_jwt" | "unauthenticated";
  counts: Record<string, number | null>;
  tablesAccessible: Record<string, boolean>;
  lockSchemaReady: boolean;
  lockSchemaError?: string;
  error?: string;
}> {
  let cfgHost = "";
  let hasStaticKey = false;
  try {
    const cfg = getValidatedNeonConfig();
    cfgHost = cfg.host;
    hasStaticKey = Boolean(cfg.staticKey);
  } catch (err) {
    return {
      connected: false,
      authMode: "unauthenticated",
      counts: {},
      tablesAccessible: {},
      lockSchemaReady: false,
      error: err instanceof Error ? err.message : "Neon Data API not configured.",
    };
  }

  const sessInfo = getSessionUserInfo(sessionToken ?? null);
  const authMode = sessInfo.authenticated
    ? "neon_auth_session"
    : hasStaticKey
    ? "static_jwt"
    : "unauthenticated";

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
        sessionToken,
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

  const [lockProbe] = await Promise.all([
    tablesAccessible.institutions
      ? probeLockSchemaReady(sessionToken)
      : Promise.resolve({ ready: false, error: undefined }),
    ...["institution_research_staging", "source_evidence", "research_runs"].map(
      async (tbl) => {
        const probe = await neonRequest<unknown[]>(tbl, {
          method: "GET",
          query: { select: "*", limit: "1" },
          sessionToken,
        });
        tablesAccessible[tbl] = probe.ok;
      }
    ),
  ]);

  return {
    connected: tablesAccessible.institutions,
    host: cfgHost,
    authMode,
    counts,
    tablesAccessible,
    lockSchemaReady: lockProbe.ready,
    ...(lockProbe.error ? { lockSchemaError: lockProbe.error } : {}),
    ...(firstError && !tablesAccessible.institutions
      ? { error: firstError }
      : {}),
  };
}

export async function fetchQueueInstitutions(params: {
  queue: PipelineQueueName;
  limit: number;
  offset?: number;
  search?: string;
  sessionToken?: string | null;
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
    sessionToken: params.sessionToken,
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
        sessionToken: params.sessionToken,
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

export async function fetchInstitutionBundle(
  institutionId: string,
  sessionToken?: string | null
): Promise<{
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
      sessionToken,
    }),
    neonRequest<Array<Record<string, unknown>>>(
      "institution_research_staging",
      {
        query: { select: "*", institution_id: `eq.${cleanId}`, limit: "1" },
        sessionToken,
      }
    ),
    neonRequest<Array<Record<string, unknown>>>("source_evidence", {
      query: {
        select: "*",
        institution_id: `eq.${cleanId}`,
        order: "fetched_at.desc",
        limit: "50",
      },
      sessionToken,
    }),
    neonRequest<Array<Record<string, unknown>>>("research_runs", {
      query: {
        select: "*",
        institution_id: `eq.${cleanId}`,
        order: "started_at.desc",
        limit: "10",
      },
      sessionToken,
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

export async function fetchInstitutionRow(
  institutionId: string,
  sessionToken?: string | null
): Promise<Record<string, unknown> | null> {
  const cleanId = String(institutionId || "").trim();
  if (!/^[A-Za-z0-9._-]{2,120}$/.test(cleanId)) {
    throw new Error("Invalid institution ID format.");
  }

  const instRes = await neonRequest<Array<Record<string, unknown>>>(
    "institutions",
    {
      query: { select: "*", id: `eq.${cleanId}`, limit: "1" },
      sessionToken,
    }
  );

  if (!instRes.ok) {
    throw new Error(instRes.error || "Failed to load institution from Neon.");
  }
  return instRes.data?.[0] ?? null;
}

export function isNeonSchemaCacheLockColumnError(message: string): boolean {
  const lower = String(message || "").toLowerCase();
  return (
    (lower.includes("schema cache") || lower.includes("pgrst204")) &&
    (lower.includes("column_state_jsonb") || lower.includes("locked_fields"))
  );
}

export async function patchInstitutionInNeon(
  institutionId: string,
  patch: Record<string, unknown>,
  sessionToken?: string | null
): Promise<Record<string, unknown>> {
  const cleanId = String(institutionId || "").trim();
  if (!/^[A-Za-z0-9._-]{2,120}$/.test(cleanId)) {
    throw new Error("Invalid institution ID format.");
  }

  const res = await neonRequest<Array<Record<string, unknown>>>("institutions", {
    method: "PATCH",
    query: { id: `eq.${cleanId}` },
    body: {
      ...patch,
      updated_at: new Date().toISOString(),
    },
    prefer: ["return=representation"],
    sessionToken,
  });

  if (!res.ok) {
    throw new Error(res.error || "Failed to update institution in Neon.");
  }
  return res.data?.[0] ?? {};
}

export async function patchInstitutionResilient(
  institutionId: string,
  patch: Record<string, unknown>,
  sessionToken?: string | null,
  options?: { allowDropColumnState?: boolean }
): Promise<{
  institution: Record<string, unknown>;
  droppedColumnState: boolean;
}> {
  try {
    const institution = await patchInstitutionInNeon(
      institutionId,
      patch,
      sessionToken
    );
    return { institution, droppedColumnState: false };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isNeonSchemaCacheLockColumnError(msg)) {
      if (options?.allowDropColumnState && "column_state_jsonb" in patch) {
        const retryPatch = { ...patch };
        delete retryPatch.column_state_jsonb;
        const institution = await patchInstitutionInNeon(
          institutionId,
          retryPatch,
          sessionToken
        );
        return { institution, droppedColumnState: true };
      }
      throw new Error(
        `Neon Data API schema cache does not yet allow updating locked_fields / column_state_jsonb (${msg}). Run "NOTIFY pgrst, 'reload schema';" (and if needed "GRANT SELECT, UPDATE ON public.institutions TO authenticated;") in the Neon SQL Editor, then retry.`
      );
    }
    throw err;
  }
}

export async function upsertStagingInNeon(
  institutionId: string,
  stagingPayload: Record<string, unknown>,
  sessionToken?: string | null
): Promise<Record<string, unknown>> {
  const cleanId = String(institutionId || "").trim();
  if (!/^[A-Za-z0-9._-]{2,120}$/.test(cleanId)) {
    throw new Error("Invalid institution ID format.");
  }

  const nowIso = new Date().toISOString();
  const res = await neonRequest<Array<Record<string, unknown>>>(
    "institution_research_staging",
    {
      method: "POST",
      query: { on_conflict: "institution_id" },
      body: {
        ...stagingPayload,
        institution_id: cleanId,
        updated_at: nowIso,
      },
      prefer: ["resolution=merge-duplicates", "return=representation"],
      sessionToken,
    }
  );

  if (!res.ok) {
    throw new Error(
      res.error || "Failed to save staging research in Neon."
    );
  }
  return res.data?.[0] ?? {};
}

export async function fetchAllInstitutionsWithStaging(
  sessionToken?: string | null,
  maxRows = 5000
): Promise<{
  rows: Array<Record<string, unknown>>;
  stagingById: Record<string, Record<string, unknown>>;
  lockSchemaReady: boolean;
  lockSchemaError?: string;
}> {
  const lockProbe = await probeLockSchemaReady(sessionToken);
  const selectCols = lockProbe.ready
    ? "id,name,county,town,region,website,location,geo,logo_url,locked_fields,column_state_jsonb,verified_fields_jsonb,target_fields,verification_status,sync_status,sources,updated_at"
    : "id,name,county,town,region,website,location,geo,logo_url,verified_fields_jsonb,target_fields,verification_status,sync_status,sources,updated_at";

  const rows: Array<Record<string, unknown>> = [];
  const pageSize = 250;
  let offset = 0;

  while (rows.length < maxRows) {
    const res = await neonRequest<Array<Record<string, unknown>>>("institutions", {
      method: "GET",
      query: {
        select: selectCols,
        duplicate_of: "is.null",
        order: "name.asc,id.asc",
        limit: String(Math.min(pageSize, maxRows - rows.length)),
        offset: String(offset),
      },
      sessionToken,
    });
    if (!res.ok) {
      throw new Error(res.error || "Failed to fetch institutions from Neon.");
    }
    const batch = Array.isArray(res.data) ? res.data : [];
    rows.push(...batch);
    if (batch.length < pageSize) break;
    offset += batch.length;
  }

  const stagingById: Record<string, Record<string, unknown>> = {};
  let stgOffset = 0;
  while (stgOffset < maxRows) {
    const stgRes = await neonRequest<Array<Record<string, unknown>>>(
      "institution_research_staging",
      {
        method: "GET",
        query: {
          select: "*",
          order: "institution_id.asc",
          limit: String(pageSize),
          offset: String(stgOffset),
        },
        sessionToken,
      }
    );
    if (!stgRes.ok || !Array.isArray(stgRes.data)) break;
    for (const s of stgRes.data) {
      const iid = String(s.institution_id || "").trim();
      if (iid) stagingById[iid] = s;
    }
    if (stgRes.data.length < pageSize) break;
    stgOffset += stgRes.data.length;
  }

  return {
    rows,
    stagingById,
    lockSchemaReady: lockProbe.ready,
    lockSchemaError: lockProbe.error,
  };
}

export async function insertResearchRunInNeon(
  runPayload: Record<string, unknown>,
  sessionToken?: string | null
): Promise<void> {
  await neonRequest("research_runs", {
    method: "POST",
    body: runPayload,
    prefer: ["return=minimal"],
    sessionToken,
  });
}
