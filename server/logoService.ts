import crypto from "crypto";
import dns from "dns/promises";
import net from "net";
import sharp from "sharp";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import type {
  ColumnVerifyCheck,
  LogoCandidateItem,
  LogoOptimizationPreview,
} from "../src/types.ts";
import {
  createS3Client,
  resolveS3BucketConfig,
} from "./neonClient.ts";
import {
  isCleanLocationString,
  isRejectedLogoUrl,
  isSelfHostedLogoUrl,
  parseGeoObject,
  validateGeoAgainstInstitution,
} from "./geoLogoPipeline.ts";
import {
  isValidKenyaCoords,
  isValidMapsUrl,
  parseLockedFields,
} from "./pipelineEngine.ts";

const MAX_LOGO_DOWNLOAD_BYTES = 8 * 1024 * 1024; // 8 MB safety cap
const MAX_LOGO_DIMENSION = 512;

function isPrivateOrDisallowedIp(ip: string): boolean {
  if (!ip) return true;
  if (net.isIPv4(ip)) {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (
      lower === "::1" ||
      lower === "::" ||
      lower.startsWith("fe80:") ||
      lower.startsWith("fc") ||
      lower.startsWith("fd") ||
      lower.startsWith("::ffff:127.") ||
      lower.startsWith("::ffff:10.") ||
      lower.startsWith("::ffff:192.168.") ||
      lower.startsWith("::ffff:169.254.")
    ) {
      return true;
    }
    return false;
  }
  return true;
}

export async function assertSafePublicHttpUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Invalid URL syntax.");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Only http:// and https:// URLs are permitted.");
  }

  const host = parsed.hostname.toLowerCase();
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    throw new Error("Private or local network hostnames are blocked.");
  }

  if (net.isIP(host)) {
    if (isPrivateOrDisallowedIp(host)) {
      throw new Error("Private or reserved IP addresses are blocked.");
    }
    return parsed;
  }

  const resolved = await dns.lookup(host, { all: true }).catch(() => []);
  if (resolved.length === 0) {
    throw new Error(`Unable to resolve hostname: ${host}`);
  }
  for (const addr of resolved) {
    if (isPrivateOrDisallowedIp(addr.address)) {
      throw new Error(`Hostname resolves to a blocked private address (${host}).`);
    }
  }
  return parsed;
}

async function fetchPublicBufferWithCap(
  rawUrl: string,
  maxBytes = MAX_LOGO_DOWNLOAD_BYTES,
  timeoutMs = 12000
): Promise<{ buffer: Buffer; contentType: string; finalUrl: string }> {
  let currentUrl = rawUrl.trim();
  const maxRedirects = 4;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    await assertSafePublicHttpUrl(currentUrl);
    const resp = await fetch(currentUrl, {
      method: "GET",
      redirect: "manual",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (compatible; VeritasHE-LogoBot/1.0; +https://veritashe.local)",
        Accept: "image/svg+xml,image/webp,image/png,image/jpeg,image/*;q=0.9,*/*;q=0.1",
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get("location");
      await resp.body?.cancel().catch(() => {});
      if (!loc) {
        throw new Error(`Redirect (${resp.status}) missing Location header.`);
      }
      currentUrl = new URL(loc, currentUrl).toString();
      continue;
    }

    if (!resp.ok) {
      await resp.body?.cancel().catch(() => {});
      throw new Error(`Upstream image server returned HTTP ${resp.status}.`);
    }

    const clHeader = resp.headers.get("content-length");
    if (clHeader && Number(clHeader) > maxBytes) {
      await resp.body?.cancel().catch(() => {});
      throw new Error(
        `Remote file exceeds ${Math.round(maxBytes / (1024 * 1024))} MB size limit.`
      );
    }

    const chunks: Buffer[] = [];
    let total = 0;
    const reader = resp.body?.getReader();
    if (!reader) {
      throw new Error("Empty response body from upstream URL.");
    }
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          reader.cancel().catch(() => {});
          throw new Error(
            `Remote file exceeded ${Math.round(maxBytes / (1024 * 1024))} MB cap during download.`
          );
        }
        chunks.push(Buffer.from(value));
      }
    }

    return {
      buffer: Buffer.concat(chunks),
      contentType: (resp.headers.get("content-type") || "").toLowerCase(),
      finalUrl: currentUrl,
    };
  }

  throw new Error("Too many redirects while fetching remote logo.");
}

/**
 * Strictly sanitize SVG markup before storing or serving:
 * strips scripts, event handlers, foreignObjects, embedded frames, and external links.
 */
export function sanitizeSvgXml(rawSvg: string): string {
  let clean = rawSvg.trim();
  const svgStart = clean.search(/<svg[\s>]/i);
  if (svgStart === -1) {
    throw new Error("Input does not contain a valid <svg> root element.");
  }
  clean = clean.slice(svgStart);

  // Strip dangerous elements completely
  const dangerousTags = [
    "script",
    "foreignObject",
    "iframe",
    "object",
    "embed",
    "audio",
    "video",
    "applet",
    "meta",
    "link",
  ];
  for (const tag of dangerousTags) {
    const pairRe = new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi");
    const selfRe = new RegExp(`<${tag}\\b[^>]*\\/?>`, "gi");
    clean = clean.replace(pairRe, "").replace(selfRe, "");
  }

  // Strip inline JS event handlers (onload, onclick, onerror, etc.)
  clean = clean.replace(/\s+on[a-z0-9_-]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "");

  // Strip javascript:, vbscript:, data:text/html URIs in href/xlink:href/src/style
  clean = clean.replace(
    /\s+(?:xlink:)?href\s*=\s*["']\s*(?:javascript:|vbscript:|data:text\/html|https?:\/\/)[^"']*["']/gi,
    ""
  );
  clean = clean.replace(/url\(\s*["']?\s*https?:\/\/[^)]+\)/gi, "none");
  clean = clean.replace(/expression\s*\([^)]*\)/gi, "");

  if (!/<svg\b[^>]*>[\s\S]*<\/svg>/i.test(clean)) {
    throw new Error("Sanitized SVG is incomplete or malformed.");
  }

  return clean;
}

function looksLikeSvgBuffer(buf: Buffer, contentType: string): boolean {
  if (contentType.includes("image/svg")) return true;
  const head = buf.subarray(0, 600).toString("utf8").trim().toLowerCase();
  return head.includes("<svg") && !head.includes("<html");
}

async function buildTargetLogoKeyAndUrl(
  institutionId: string,
  shortHash: string,
  ext: "webp" | "svg"
): Promise<{ key: string; publicUrl: string }> {
  const safeId = institutionId.replace(/[^A-Za-z0-9._-]/g, "_");
  const key = `institutions/${safeId}/logo-${shortHash}.${ext}`;
  const s3 = await resolveS3BucketConfig();
  const base = s3.publicBaseUrl || "https://bucket-not-configured.local";
  return {
    key,
    publicUrl: `${base}/${key}`,
  };
}

export async function optimizeLogoBuffer(params: {
  institutionId: string;
  sourceUrl: string;
  rawBuffer: Buffer;
  contentType: string;
}): Promise<{
  preview: LogoOptimizationPreview;
  optimizedBuffer: Buffer;
}> {
  const { institutionId, sourceUrl, rawBuffer, contentType } = params;
  if (rawBuffer.byteLength < 24) {
    throw new Error("Image payload is empty or too small.");
  }

  // Preserve & sanitize SVG vectors
  if (looksLikeSvgBuffer(rawBuffer, contentType)) {
    const sanitized = sanitizeSvgXml(rawBuffer.toString("utf8"));
    const optimizedBuffer = Buffer.from(sanitized, "utf8");
    const shortHash = crypto
      .createHash("sha256")
      .update(optimizedBuffer)
      .digest("hex")
      .slice(0, 10);
    const { key, publicUrl } = await buildTargetLogoKeyAndUrl(
      institutionId,
      shortHash,
      "svg"
    );

    return {
      optimizedBuffer,
      preview: {
        institutionId,
        sourceUrl,
        format: "svg",
        mimeType: "image/svg+xml",
        originalBytes: rawBuffer.byteLength,
        optimizedBytes: optimizedBuffer.byteLength,
        width: null,
        height: null,
        hasAlpha: true,
        contentHash: shortHash,
        targetKey: key,
        targetPublicUrl: publicUrl,
        previewDataUrl: `data:image/svg+xml;base64,${optimizedBuffer.toString("base64")}`,
      },
    };
  }

  // Convert raster image to WebP <= 512px preserving aspect ratio & alpha transparency
  const image = sharp(rawBuffer, { failOn: "error", animated: false });
  const meta = await image.metadata();
  if (!meta.width || !meta.height) {
    throw new Error("Could not decode raster image dimensions.");
  }

  const resized = image.resize({
    width: MAX_LOGO_DIMENSION,
    height: MAX_LOGO_DIMENSION,
    fit: "inside",
    withoutEnlargement: true,
  });

  const { data: optimizedBuffer, info } = await resized
    .webp({
      quality: 88,
      alphaQuality: 100,
      effort: 5,
    })
    .toBuffer({ resolveWithObject: true });

  const shortHash = crypto
    .createHash("sha256")
    .update(optimizedBuffer)
    .digest("hex")
    .slice(0, 10);
  const { key, publicUrl } = await buildTargetLogoKeyAndUrl(
    institutionId,
    shortHash,
    "webp"
  );

  return {
    optimizedBuffer,
    preview: {
      institutionId,
      sourceUrl,
      format: "webp",
      mimeType: "image/webp",
      originalBytes: rawBuffer.byteLength,
      optimizedBytes: optimizedBuffer.byteLength,
      width: info.width ?? meta.width,
      height: info.height ?? meta.height,
      hasAlpha: Boolean(meta.hasAlpha || info.channels === 4),
      contentHash: shortHash,
      targetKey: key,
      targetPublicUrl: publicUrl,
      previewDataUrl: `data:image/webp;base64,${optimizedBuffer.toString("base64")}`,
    },
  };
}

export async function fetchAndOptimizeRemoteLogo(params: {
  institutionId: string;
  sourceUrl: string;
}): Promise<{
  preview: LogoOptimizationPreview;
  optimizedBuffer: Buffer;
}> {
  const { buffer, contentType, finalUrl } = await fetchPublicBufferWithCap(
    params.sourceUrl
  );
  return optimizeLogoBuffer({
    institutionId: params.institutionId,
    sourceUrl: finalUrl,
    rawBuffer: buffer,
    contentType,
  });
}

export async function discoverLogosFromWebsite(
  websiteUrl: string
): Promise<LogoCandidateItem[]> {
  const raw = websiteUrl.trim();
  if (!raw) return [];
  const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
  const out: LogoCandidateItem[] = [];
  const seen = new Set<string>();

  try {
    await assertSafePublicHttpUrl(normalized);
    const resp = await fetch(normalized, {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (compatible; VeritasHE-LogoBot/1.0; +https://veritashe.local)",
        Accept: "text/html,application/xhtml+xml",
      },
      signal: AbortSignal.timeout(9000),
    });
    if (!resp.ok) return [];
    const baseUrl = resp.url || normalized;
    const html = (await resp.text()).slice(0, 180_000);

    const pushCandidate = (relOrAbs: string) => {
      if (!relOrAbs || relOrAbs.startsWith("data:")) return;
      try {
        const resolved = new URL(relOrAbs.trim(), baseUrl).toString();
        if (seen.has(resolved)) return;
        seen.add(resolved);
        const rej = isRejectedLogoUrl(resolved);
        out.push({
          url: resolved,
          source: "website_scrape",
          ...(rej ? { rejectedReason: rej } : {}),
        });
      } catch {
        // Ignore malformed src
      }
    };

    // 1. <img> tags whose attributes mention logo / brand / crest / emblem
    for (const m of html.matchAll(/<img\b([^>]+)>/gi)) {
      const attrs = m[1] || "";
      if (/(?:logo|brand|crest|emblem|seal|navbar-brand)/i.test(attrs)) {
        const src = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
        if (src) pushCandidate(src);
      }
    }

    // 2. Apple touch icon / large PNG/SVG link icons
    for (const m of html.matchAll(/<link\b([^>]+)>/gi)) {
      const attrs = m[1] || "";
      if (/\brel\s*=\s*["'][^"']*(?:apple-touch-icon|icon)[^"']*["']/i.test(attrs)) {
        const href = attrs.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
        if (href) pushCandidate(href);
      }
    }

    // 3. og:image meta tag
    for (const m of html.matchAll(/<meta\b([^>]+)>/gi)) {
      const attrs = m[1] || "";
      if (/(?:og:image|twitter:image)/i.test(attrs)) {
        const content = attrs.match(/\bcontent\s*=\s*["']([^"']+)["']/i)?.[1];
        if (content) pushCandidate(content);
      }
    }
  } catch {
    return [];
  }

  return out.slice(0, 8);
}

export async function uploadOptimizedLogoToBucket(params: {
  key: string;
  buffer: Buffer;
  mimeType: string;
}): Promise<{ publicUrl: string; key: string; bucket: string }> {
  const cfg = await resolveS3BucketConfig();
  if (!cfg.configured) {
    throw new Error(
      `S3-compatible bucket is not configured. Missing environment variables: ${cfg.missingVars.join(", ")}.`
    );
  }
  if (!cfg.bucket) {
    throw new Error(
      cfg.discoveryError ||
        "Could not determine S3 bucket name. Set AWS_S3_BUCKET (or include /<bucket> in AWS_ENDPOINT_URL_S3)."
    );
  }

  await assertSafePublicHttpUrl(cfg.endpoint);

  const client = createS3Client(cfg);

  await client.send(
    new PutObjectCommand({
      Bucket: cfg.bucket,
      Key: params.key,
      Body: params.buffer,
      ContentType: params.mimeType,
      CacheControl: "public, max-age=31536000, immutable",
    })
  );

  return {
    key: params.key,
    bucket: cfg.bucket,
    publicUrl: `${cfg.publicBaseUrl}/${params.key}`,
  };
}

export async function verifyTargetColumnsLive(params: {
  institution: Record<string, unknown>;
  columns: Array<"geo" | "location" | "logo_url">;
}): Promise<ColumnVerifyCheck[]> {
  const { institution, columns } = params;
  const lockedSet = new Set(parseLockedFields(institution));
  const county = String(institution.county ?? "").trim();
  const town = String(institution.town ?? "").trim();
  const name = String(institution.name ?? "").trim();
  const s3Cfg = await resolveS3BucketConfig();

  const checks: ColumnVerifyCheck[] = [];

  for (const col of columns) {
    if (lockedSet.has(col)) {
      checks.push({
        column: col,
        passed: true,
        alreadyLocked: true,
        status: "confirmed",
        rationale: "Already permanently locked; skipped verification.",
      });
      continue;
    }

    if (col === "geo") {
      const geo = parseGeoObject(institution.geo);
      const mapsUrl = String(geo.maps_url ?? "").trim();
      const lat = geo.lat ?? geo.latitude;
      const lng = geo.lng ?? geo.longitude;
      const valRes = validateGeoAgainstInstitution({
        geo,
        county,
        town,
        institutionName: name,
      });

      const hasValidUrl = isValidMapsUrl(mapsUrl);
      const hasValidCoords = isValidKenyaCoords(lat, lng);
      const passed =
        valRes.status === "pass" && hasValidUrl && hasValidCoords;

      const failNotes = [...valRes.notes];
      if (hasValidUrl && !hasValidCoords) {
        failNotes.push(
          "Incomplete geo: geo.maps_url is present, but decimal lat/lng coordinates are missing (both are required to plot pins on Schologic's interactive map)."
        );
      } else if (!hasValidUrl && hasValidCoords) {
        failNotes.push(
          "Incomplete geo: coordinates are present, but geo.maps_url is missing — sync or save to attach the Google Maps link."
        );
      }

      checks.push({
        column: "geo",
        passed,
        alreadyLocked: false,
        status: passed
          ? "confirmed"
          : valRes.status === "county_mismatch" || valRes.status === "invalid_coords"
          ? "contradicted"
          : "unverified",
        rationale: passed
          ? `Complete geo verified: Google Maps URL + Kenya coordinates (${lat}, ${lng}) within ${county || "Kenya"} bounds (map-ready).`
          : failNotes.join(" ") ||
            "Missing valid Google Maps URL and Kenya-bounded coordinates.",
        evidenceUrl: hasValidUrl ? mapsUrl : undefined,
      });
      continue;
    }

    if (col === "location") {
      const loc = String(institution.location ?? "").trim();
      const clean = isCleanLocationString(loc, county);
      checks.push({
        column: "location",
        passed: clean,
        alreadyLocked: false,
        status: clean ? "confirmed" : loc ? "contradicted" : "unverified",
        rationale: clean
          ? `Verified clean street/campus locality "${loc}" (distinct from county "${county}").`
          : loc
          ? `Location "${loc}" violates schema rules (Plus Code or duplicates county "${county}").`
          : "Location column is empty.",
      });
      continue;
    }

    if (col === "logo_url") {
      const logoUrl = String(institution.logo_url ?? "").trim();
      if (!logoUrl) {
        checks.push({
          column: "logo_url",
          passed: false,
          alreadyLocked: false,
          status: "unverified",
          rationale: "logo_url is empty.",
        });
        continue;
      }

      if (s3Cfg.configured && !isSelfHostedLogoUrl(logoUrl, s3Cfg.publicBaseUrl)) {
        checks.push({
          column: "logo_url",
          passed: false,
          alreadyLocked: false,
          status: "unverified",
          rationale: `Logo is not yet hosted on your bucket (${s3Cfg.publicBaseUrl}). Run self-hosting upload first.`,
          evidenceUrl: logoUrl,
        });
        continue;
      }

      // Live HTTP 200 + valid image MIME verification
      try {
        await assertSafePublicHttpUrl(logoUrl);
        let resp = await fetch(logoUrl, {
          method: "HEAD",
          redirect: "follow",
          signal: AbortSignal.timeout(8000),
        });
        if (resp.status === 405 || resp.status === 403 || resp.status === 501) {
          resp = await fetch(logoUrl, {
            method: "GET",
            redirect: "follow",
            signal: AbortSignal.timeout(8000),
          });
          await resp.body?.cancel().catch(() => {});
        }
        const ct = (resp.headers.get("content-type") || "").toLowerCase();
        const isImg =
          ct.startsWith("image/") ||
          logoUrl.endsWith(".webp") ||
          logoUrl.endsWith(".svg");
        const passed = resp.ok && isImg;
        checks.push({
          column: "logo_url",
          passed,
          alreadyLocked: false,
          status: passed ? "confirmed" : "contradicted",
          rationale: passed
            ? `Verified live HTTP ${resp.status} (${ct || "image"}) on self-hosted URL.`
            : resp.status === 403
            ? `Self-hosted logo returned HTTP 403 — check that your Neon bucket access level is set to public_read.`
            : `Self-hosted logo check failed (HTTP ${resp.status}, Content-Type: ${ct || "unknown"}).`,
          evidenceUrl: logoUrl,
        });
      } catch (err) {
        checks.push({
          column: "logo_url",
          passed: false,
          alreadyLocked: false,
          status: "contradicted",
          rationale: `Failed to verify logo URL: ${
            err instanceof Error ? err.message : "network error"
          }`,
          evidenceUrl: logoUrl,
        });
      }
    }
  }

  return checks;
}
