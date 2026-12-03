import fs from "fs";
import path from "path";
import { GoogleGenAI, Type } from "@google/genai";
import type {
  CandidateResolutionStatus,
  ColumnStateEntry,
  GeoCandidateOption,
  GeoGroundingLink,
  GeoLogoCohort,
  GeoLogoOverviewPayload,
  GeoLogoRowItem,
  GeoLogoTargetField,
  GeoObject,
  GeoResearchCandidate,
  GeoSyncCandidate,
  GeoValidationStatus,
  LogoCandidateItem,
} from "../src/types.ts";
import { getEvidenceRoot, readInstitutionDossier } from "./evidenceStore.ts";
import {
  fetchAllInstitutionsWithStaging,
  LOCK_SCHEMA_MIGRATION_SQL,
  resolveS3BucketConfig,
} from "./neonClient.ts";
import {
  isValidKenyaCoords,
  isValidMapsUrl,
  parseColumnState,
  parseLockedFields,
} from "./pipelineEngine.ts";

const PLUS_CODE_RE =
  /\b[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,4}\b/i;

// Centroids for all 47 Kenyan counties for county-sanity checks and Maps grounding retrieval bias
export const KENYA_COUNTY_CENTROIDS: Record<
  string,
  { lat: number; lng: number; maxRadiusKm: number }
> = {
  mombasa: { lat: -4.0435, lng: 39.6682, maxRadiusKm: 45 },
  kwale: { lat: -4.1816, lng: 39.4606, maxRadiusKm: 110 },
  kilifi: { lat: -3.5107, lng: 39.9093, maxRadiusKm: 130 },
  "tana river": { lat: -1.5247, lng: 39.4176, maxRadiusKm: 240 },
  lamu: { lat: -2.2686, lng: 40.902, maxRadiusKm: 130 },
  "taita taveta": { lat: -3.3161, lng: 38.485, maxRadiusKm: 120 },
  garissa: { lat: -0.4532, lng: 39.6461, maxRadiusKm: 250 },
  wajir: { lat: 1.7471, lng: 40.0573, maxRadiusKm: 260 },
  mandera: { lat: 3.9373, lng: 41.8569, maxRadiusKm: 240 },
  marsabit: { lat: 2.3369, lng: 37.9904, maxRadiusKm: 280 },
  isiolo: { lat: 0.3546, lng: 37.5822, maxRadiusKm: 200 },
  meru: { lat: 0.047, lng: 37.6559, maxRadiusKm: 110 },
  "tharaka nithi": { lat: -0.2965, lng: 37.7238, maxRadiusKm: 90 },
  embu: { lat: -0.5388, lng: 37.4596, maxRadiusKm: 95 },
  kitui: { lat: -1.367, lng: 38.0106, maxRadiusKm: 190 },
  machakos: { lat: -1.5177, lng: 37.2634, maxRadiusKm: 110 },
  makueni: { lat: -1.8039, lng: 37.6203, maxRadiusKm: 140 },
  nyandarua: { lat: -0.1804, lng: 36.5229, maxRadiusKm: 95 },
  nyeri: { lat: -0.4197, lng: 36.9553, maxRadiusKm: 85 },
  kirinyaga: { lat: -0.5588, lng: 37.3263, maxRadiusKm: 75 },
  "murang'a": { lat: -0.7839, lng: 37.04, maxRadiusKm: 85 },
  muranga: { lat: -0.7839, lng: 37.04, maxRadiusKm: 85 },
  kiambu: { lat: -1.1714, lng: 36.8356, maxRadiusKm: 85 },
  turkana: { lat: 3.1166, lng: 35.5966, maxRadiusKm: 300 },
  "west pokot": { lat: 1.621, lng: 35.3905, maxRadiusKm: 130 },
  samburu: { lat: 1.2155, lng: 36.9541, maxRadiusKm: 180 },
  "trans nzoia": { lat: 1.0567, lng: 34.9507, maxRadiusKm: 85 },
  "uasin gishu": { lat: 0.5143, lng: 35.2698, maxRadiusKm: 85 },
  "elgeyo marakwet": { lat: 0.8025, lng: 35.5122, maxRadiusKm: 105 },
  nandi: { lat: 0.1836, lng: 35.1269, maxRadiusKm: 85 },
  baringo: { lat: 0.4695, lng: 35.9665, maxRadiusKm: 140 },
  laikipia: { lat: 0.3606, lng: 36.7819, maxRadiusKm: 130 },
  nakuru: { lat: -0.3031, lng: 36.08, maxRadiusKm: 120 },
  narok: { lat: -1.0783, lng: 35.8601, maxRadiusKm: 165 },
  kajiado: { lat: -2.0981, lng: 36.782, maxRadiusKm: 185 },
  kericho: { lat: -0.3689, lng: 35.2863, maxRadiusKm: 85 },
  bomet: { lat: -0.7813, lng: 35.3416, maxRadiusKm: 85 },
  kakamega: { lat: 0.2827, lng: 34.7519, maxRadiusKm: 85 },
  vihiga: { lat: 0.0825, lng: 34.7229, maxRadiusKm: 60 },
  bungoma: { lat: 0.5635, lng: 34.5606, maxRadiusKm: 85 },
  busia: { lat: 0.4608, lng: 34.1115, maxRadiusKm: 85 },
  siaya: { lat: 0.0612, lng: 34.2881, maxRadiusKm: 85 },
  kisumu: { lat: -0.0917, lng: 34.768, maxRadiusKm: 85 },
  "homa bay": { lat: -0.5273, lng: 34.4571, maxRadiusKm: 95 },
  migori: { lat: -1.0634, lng: 34.4731, maxRadiusKm: 95 },
  kisii: { lat: -0.6817, lng: 34.7667, maxRadiusKm: 70 },
  nyamira: { lat: -0.5633, lng: 34.9358, maxRadiusKm: 65 },
  nairobi: { lat: -1.2921, lng: 36.8219, maxRadiusKm: 55 },
};

const REJECTED_LOGO_HOSTS = new Set([
  "distancefromto.net",
  "distancesfrom.com",
  "distance.to",
  "distancecalculator.net",
  "mapcarta.com",
  "openstreetmap.org",
  "rome2rio.com",
  "tripadvisor.com",
  "kenyaplex.com",
  "tvetnearme.com",
  "yibuka.com",
  "yellowpageskenya.com",
  "cybo.com",
  "schoolandcollegelistings.com",
  "educationnewshub.co.ke",
  "elimunews.co.ke",
  "newsblaze.co.ke",
  "angazetu.com",
  "teacher.co.ke",
  "institutiontoday.com",
  "gravatar.com",
  "w3.org",
  "schema.org",
  "googleusercontent.com",
  "gstatic.com",
  "googleapis.com",
  "google.com",
  "bing.com",
  "facebook.com",
  "fbcdn.net",
  "twitter.com",
  "twimg.com",
  "instagram.com",
  "cdninstagram.com",
  "linkedin.com",
  "licdn.com",
  "youtube.com",
  "ytimg.com",
  "tiktok.com",
  "pinterest.com",
  "shutterstock.com",
  "istockphoto.com",
  "freepik.com",
  "vecteezy.com",
]);

const COUNTY_KEY_ALIASES: Record<string, string> = {
  homabay: "homa bay",
  elgeyomarakwet: "elgeyo marakwet",
  tharakanithi: "tharaka nithi",
  taitataveta: "taita taveta",
  tanariver: "tana river",
  transnzoia: "trans nzoia",
  uasingishu: "uasin gishu",
  westpokot: "west pokot",
  muranga: "murang'a",
};

export function normalizeCountyKey(county: unknown): string {
  const cleaned = String(county ?? "")
    .toLowerCase()
    .replace(/\bcounty\b/g, "")
    .replace(/[-_]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const compact = cleaned.replace(/[^a-z]/g, "");
  return COUNTY_KEY_ALIASES[compact] ?? cleaned;
}

export function haversineKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
}

export function isCleanLocationString(
  val: unknown,
  countyVal: unknown
): boolean {
  const s = String(val ?? "").trim();
  if (!s || s.length < 3) return false;
  if (/^(null|none|n\/a|unknown|-|--)$/i.test(s)) return false;
  if (PLUS_CODE_RE.test(s)) return false;
  const normCounty = normalizeCountyKey(countyVal);
  const normLoc = normalizeCountyKey(s);
  if (normCounty && normLoc === normCounty) return false;
  if (normLoc === "kenya") return false;
  return true;
}

export function parseGeoObject(val: unknown): GeoObject {
  if (!val) return {};
  if (typeof val === "object" && !Array.isArray(val)) {
    return { ...(val as GeoObject) };
  }
  if (typeof val === "string" && val.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(val);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as GeoObject;
      }
    } catch {
      return {};
    }
  }
  return {};
}

function extractCoordsFromMapsUrl(
  urlStr: string
): { lat: number; lng: number } | null {
  if (!urlStr) return null;
  const patterns = [
    /@(-?\d+\.\d+),(-?\d+\.\d+)/,
    /[?&](?:q|query|ll)=(-?\d+\.\d+),(-?\d+\.\d+)/,
    /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,
  ];
  for (const re of patterns) {
    const m = urlStr.match(re);
    if (m) {
      const lat = Number(m[1]);
      const lng = Number(m[2]);
      if (isValidKenyaCoords(lat, lng)) {
        return { lat, lng };
      }
    }
  }
  return null;
}

function normalizeBusinessStatus(val: unknown): string | null {
  const s = String(val ?? "").trim().toLowerCase();
  if (!s) return null;
  if (s === "operational" || s === "active" || s === "open") return "operational";
  if (s.includes("temporar")) return "closed_temporarily";
  if (s.includes("permanent")) return "closed_permanently";
  return "unknown";
}

function normalizeSchemaGeoLane(
  rawLane: unknown,
  fallback?: string
): "research" | "verification" | "sync" | "system" {
  const s = String(rawLane ?? fallback ?? "").trim().toLowerCase();
  if (s === "research" || s.includes("gemini") || s.includes("maps") || s.includes("search")) {
    return "research";
  }
  if (s === "verification" || s.includes("verify")) return "verification";
  if (s === "sync" || s.includes("staged") || s.includes("dossier") || s.includes("upgrade")) {
    return "sync";
  }
  return "system";
}

export function normalizeGeoPayload(
  raw: Record<string, unknown>,
  fallbackLane?: string
): GeoObject {
  const mapsUrlRaw = String(raw.maps_url ?? raw.google_maps_url ?? raw.uri ?? "").trim();
  const latRaw = raw.lat ?? raw.latitude;
  const lngRaw = raw.lng ?? raw.longitude ?? raw.lon;
  let lat =
    latRaw !== undefined && latRaw !== null && latRaw !== ""
      ? Number(latRaw)
      : null;
  let lng =
    lngRaw !== undefined && lngRaw !== null && lngRaw !== ""
      ? Number(lngRaw)
      : null;

  if (!isValidKenyaCoords(lat, lng) && mapsUrlRaw) {
    const parsedFromUrl = extractCoordsFromMapsUrl(mapsUrlRaw);
    if (parsedFromUrl) {
      lat = parsedFromUrl.lat;
      lng = parsedFromUrl.lng;
    }
  }

  const validCoords = isValidKenyaCoords(lat, lng);
  let mapsUrl = mapsUrlRaw || null;
  if (!mapsUrl && validCoords) {
    mapsUrl = `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
  }

  const out: GeoObject = {};
  if (mapsUrl) out.maps_url = mapsUrl;
  if (typeof raw.place_id === "string" && raw.place_id.trim()) {
    out.place_id = raw.place_id.trim();
  }
  if (typeof raw.plus_code === "string" && raw.plus_code.trim()) {
    out.plus_code = raw.plus_code.trim();
  }
  if (validCoords && lat !== null && lng !== null) {
    out.lat = Number(lat.toFixed(6));
    out.lng = Number(lng.toFixed(6));
  }
  const formatted = String(
    raw.formatted_address ?? raw.display_name ?? raw.address ?? ""
  ).trim();
  if (formatted) out.formatted_address = formatted;
  const normStatus = normalizeBusinessStatus(raw.business_status);
  if (normStatus) {
    out.business_status = normStatus;
  }
  if (typeof raw.source_url === "string" && raw.source_url.trim()) {
    out.source_url = raw.source_url.trim();
  }
  out.observed_at =
    typeof raw.observed_at === "string" && raw.observed_at.trim()
      ? raw.observed_at.trim()
      : new Date().toISOString();

  // Preserve granular provider (e.g. openstreetmap_nominatim, gemini_maps) while keeping geo.lane strictly schema-compliant
  const providerVal =
    typeof raw.provider === "string" && raw.provider.trim()
      ? raw.provider.trim()
      : typeof raw.source === "string" && raw.source.trim()
      ? raw.source.trim()
      : typeof raw.lane === "string" &&
        raw.lane.trim() &&
        !["research", "verification", "sync", "system"].includes(
          raw.lane.trim().toLowerCase()
        )
      ? raw.lane.trim()
      : fallbackLane ?? undefined;
  if (providerVal) {
    out.provider = providerVal;
  }
  out.lane = normalizeSchemaGeoLane(raw.lane, fallbackLane);

  return out;
}

export function extractCleanLocationFromGeo(
  geo: GeoObject,
  county: string,
  town: string
): string | null {
  const rawAddr = String(geo.formatted_address ?? "").trim();
  if (!rawAddr) return null;

  // Strip raw Plus Codes and trailing ", Kenya"
  let cleaned = rawAddr
    .replace(PLUS_CODE_RE, "")
    .replace(/,\s*Kenya\s*$/i, "")
    .replace(/\s*,\s*,+/g, ",")
    .replace(/^[\s,]+|[\s,]+$/g, "")
    .trim();

  if (!cleaned) return null;

  // Avoid copying generic single-token county or town-only strings from Nominatim
  const parts = cleaned
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 1) {
    const pNorm = normalizeCountyKey(parts[0]);
    if (pNorm === normalizeCountyKey(county) || pNorm === normalizeCountyKey(town)) {
      return null;
    }
  }

  if (!isCleanLocationString(cleaned, county)) return null;
  if (cleaned.length > 220) cleaned = cleaned.slice(0, 220).trim();
  return cleaned;
}

export function validateGeoAgainstInstitution(params: {
  geo: GeoObject;
  county: string;
  town: string;
  institutionName: string;
  reportedCounty?: string;
}): {
  status: GeoValidationStatus;
  notes: string[];
  distanceFromCountyKm: number | null;
} {
  const { geo, county, town, reportedCounty } = params;
  const notes: string[] = [];
  const lat = geo.lat ?? geo.latitude;
  const lng = geo.lng ?? geo.longitude;
  const mapsUrl = String(geo.maps_url ?? "").trim();
  const hasCoords = isValidKenyaCoords(lat, lng);
  const hasMapsUrl = isValidMapsUrl(mapsUrl);

  if (!hasCoords && !hasMapsUrl) {
    return {
      status: "missing",
      notes: ["No valid Google Maps URL or Kenya-bounded coordinates."],
      distanceFromCountyKm: null,
    };
  }

  if ((lat !== undefined && lat !== null) || (lng !== undefined && lng !== null)) {
    if (!hasCoords) {
      return {
        status: "invalid_coords",
        notes: [`Coordinates (${String(lat)}, ${String(lng)}) fall outside Kenya bounds.`],
        distanceFromCountyKm: null,
      };
    }
  }

  const countyKey = normalizeCountyKey(county);
  const centroid = countyKey ? KENYA_COUNTY_CENTROIDS[countyKey] : undefined;
  let distanceKm: number | null = null;

  if (hasCoords && centroid) {
    distanceKm = haversineKm(Number(lat), Number(lng), centroid.lat, centroid.lng);
    if (distanceKm > centroid.maxRadiusKm) {
      notes.push(
        `Coordinates are ${distanceKm} km from ${county} County center (threshold ${centroid.maxRadiusKm} km) — likely wrong county match.`
      );
      return {
        status: "county_mismatch",
        notes,
        distanceFromCountyKm: distanceKm,
      };
    }
  }

  // Catch neighbouring-county mismatches where the geocoder explicitly placed the pin in another Kenyan county (> 25 km from canonical county center so genuine border campuses aren't flagged)
  const reportedKey = normalizeCountyKey(reportedCounty);
  if (
    countyKey &&
    reportedKey &&
    reportedKey !== countyKey &&
    KENYA_COUNTY_CENTROIDS[reportedKey] &&
    (distanceKm === null || distanceKm > 25)
  ) {
    notes.push(
      `Geocoder placed this pin in "${reportedCounty}" instead of canonical "${county}"${
        distanceKm !== null ? ` (${distanceKm} km from ${county} center)` : ""
      }.`
    );
    return {
      status: "county_mismatch",
      notes,
      distanceFromCountyKm: distanceKm,
    };
  }

  const addrLower = String(geo.formatted_address ?? "").toLowerCase();
  if (countyKey && addrLower) {
    for (const otherCounty of Object.keys(KENYA_COUNTY_CENTROIDS)) {
      if (otherCounty === countyKey || otherCounty === "muranga") continue;
      if (
        addrLower.includes(`${otherCounty} county`) &&
        !addrLower.includes(countyKey) &&
        (distanceKm === null || distanceKm > 25)
      ) {
        notes.push(
          `Formatted address mentions "${otherCounty} county" instead of canonical "${county}".`
        );
        return {
          status: "county_mismatch",
          notes,
          distanceFromCountyKm: distanceKm,
        };
      }
    }
  }

  const providerLower = `${String(geo.provider ?? "")} ${String(geo.lane ?? "")}`.toLowerCase();
  const isNominatim =
    providerLower.includes("nominatim") || providerLower.includes("osm");
  if (isNominatim && !geo.place_id) {
    notes.push("OpenStreetMap/Nominatim fallback without Google place_id.");
  }

  // Detect town-only / generic geocoder hits (e.g., formatted_address just "Town, County, Kenya")
  const normAddr = addrLower
    .replace(/\bcounty\b/g, "")
    .replace(/\bkenya\b/g, "")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const townNorm = normalizeCountyKey(town);
  const isGenericTownOnly =
    isNominatim &&
    Boolean(normAddr) &&
    (normAddr === countyKey ||
      normAddr === townNorm ||
      normAddr === `${townNorm} ${countyKey}`.trim());

  if (isGenericTownOnly) {
    notes.push(
      "Geocoder matched generic town/county centroid rather than a specific campus pin."
    );
    return {
      status: "town_only",
      notes,
      distanceFromCountyKm: distanceKm,
    };
  }

  if (!hasMapsUrl) {
    notes.push("Valid coordinates found; synthesized Google Maps query URL.");
  } else {
    notes.push("Google Maps URL and county coordinates passed validation.");
  }

  return {
    status: "pass",
    notes,
    distanceFromCountyKm: distanceKm,
  };
}

export function isRejectedLogoUrl(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") {
      return "Unsupported URL protocol";
    }
    const host = u.hostname.replace(/^www\./i, "").toLowerCase();
    for (const bad of REJECTED_LOGO_HOSTS) {
      if (host === bad || host.endsWith("." + bad)) {
        return `Third-party directory/aggregator host (${bad})`;
      }
    }
    if (/\/favicon\.ico$/i.test(u.pathname) && u.search === "") {
      return "Tiny favicon.ico fallback (low resolution)";
    }
    return null;
  } catch {
    return "Malformed URL";
  }
}

export function isSelfHostedLogoUrl(
  logoUrl: string,
  publicBaseUrl: string
): boolean {
  const trimmed = logoUrl.trim();
  if (!trimmed) return false;
  if (!publicBaseUrl) return false;
  return trimmed.toLowerCase().startsWith(publicBaseUrl.toLowerCase() + "/");
}

interface DossierIndexEntry {
  id: string;
  name: string;
  county: string;
  town: string;
  website: string;
  placesGeo: Record<string, unknown> | null;
  logoCandidates: string[];
}

let cachedDossierIndex: {
  loadedAt: number;
  byId: Map<string, DossierIndexEntry>;
} | null = null;

export function loadLocalDossierIndex(
  forceRefresh = false
): Map<string, DossierIndexEntry> {
  if (
    !forceRefresh &&
    cachedDossierIndex &&
    Date.now() - cachedDossierIndex.loadedAt < 60_000
  ) {
    return cachedDossierIndex.byId;
  }

  const byId = new Map<string, DossierIndexEntry>();
  const instDir = path.join(getEvidenceRoot(), "institutions");
  if (!fs.existsSync(instDir)) {
    cachedDossierIndex = { loadedAt: Date.now(), byId };
    return byId;
  }

  try {
    const dirs = fs.readdirSync(instDir, { withFileTypes: true });
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const dossierPath = path.join(instDir, d.name, "dossier.json");
      if (!fs.existsSync(dossierPath)) continue;
      try {
        const raw = JSON.parse(
          fs.readFileSync(dossierPath, "utf8")
        ) as Record<string, unknown>;
        const facts = (raw.extracted_facts ?? {}) as Record<string, unknown>;
        const placesGeo =
          facts.places_geo &&
          typeof facts.places_geo === "object" &&
          !Array.isArray(facts.places_geo)
            ? (facts.places_geo as Record<string, unknown>)
            : null;
        const rawLogos = Array.isArray(facts.logo_candidates)
          ? (facts.logo_candidates as unknown[])
          : [];
        const logoCandidates = rawLogos
          .map((item) => {
            if (typeof item === "string") return item.trim();
            if (item && typeof item === "object") {
              const obj = item as Record<string, unknown>;
              return String(obj.url ?? obj.src ?? obj.logo_url ?? "").trim();
            }
            return "";
          })
          .filter((u) => /^https?:\/\//i.test(u));

        const id = String(raw.institution_id ?? d.name).trim();
        byId.set(id, {
          id,
          name: String(raw.name ?? raw.institution_name ?? id).trim(),
          county: String(raw.county ?? "").trim(),
          town: String(raw.town ?? "").trim(),
          website: String(raw.website ?? "").trim(),
          placesGeo,
          logoCandidates,
        });
      } catch {
        // Ignore malformed dossier file
      }
    }
  } catch {
    // Ignore directory read error
  }

  cachedDossierIndex = { loadedAt: Date.now(), byId };
  return byId;
}

export const GEO_RESEARCH_ALLOWED_MODELS = new Set([
  "deepseek/deepseek-v4.1-flash",
  "deepseek-v4.1-flash",
  "stealth/glyph-cluster:free",
  "gemini-4-hydrogen",
]);

export const DEFAULT_GEO_RESEARCH_MODEL = "deepseek/deepseek-v4.1-flash";

export function normalizeCommandCodeModelId(model: string): string {
  const trimmed = model.trim();
  if (trimmed === "deepseek-v4.1-flash") {
    return "deepseek/deepseek-v4.1-flash";
  }
  return trimmed;
}

/**
 * Resolves any COMMANDCODE_BASE_URL (or default) cleanly to the `/chat/completions` endpoint.
 * Prevents duplicate `/chat/completions`, fixes `/responses` or `/messages` overrides,
 * and ensures `api.commandcode.ai` always routes through `/provider/v1/chat/completions`.
 */
export function resolveCommandCodeChatCompletionsUrl(rawBaseUrl?: string): string {
  const fallback = "https://api.commandcode.ai/provider/v1/chat/completions";
  const raw = (rawBaseUrl ?? process.env.COMMANDCODE_BASE_URL ?? "").trim();
  if (!raw) return fallback;

  let parsed: URL;
  try {
    parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return fallback;
    }
  } catch {
    return fallback;
  }

  const host = parsed.hostname.toLowerCase();
  let pathname = parsed.pathname.replace(/\/+$/, "");

  if (host === "api.commandcode.ai") {
    if (
      !pathname ||
      pathname === "/provider" ||
      pathname === "/v1" ||
      pathname === "/chat/completions" ||
      pathname === "/v1/chat/completions"
    ) {
      parsed.pathname = "/provider/v1/chat/completions";
      return parsed.toString();
    }
  }

  if (pathname.endsWith("/chat/completions")) {
    parsed.pathname = pathname;
    return parsed.toString();
  }

  if (/\/(responses|messages|models)$/i.test(pathname)) {
    pathname = pathname.replace(/\/(responses|messages|models)$/i, "");
  }

  parsed.pathname = `${pathname}/chat/completions`;
  return parsed.toString();
}

export function getCommandCodeApiKey(): string {
  for (const name of [
    "COMMANDCODE_API_KEY",
    "COMMAND_CODE_API_KEY",
    "COMMANDCODE_KEY",
    "commandcode_api_key",
  ]) {
    const val = process.env[name]?.trim();
    if (val) return val;
  }
  return "";
}

export function getAvailableSearchProvider(): "firecrawl" | "tavily" | "none" {
  if (process.env.FIRECRAWL_API_KEY?.trim()) return "firecrawl";
  if (process.env.TAVILY_API_KEY?.trim()) return "tavily";
  return "none";
}

function isSafeExternalUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" || u.protocol === "http:";
  } catch {
    return false;
  }
}

/**
 * Strictly executes AT MOST ONE external search call per institution.
 * Uses Firecrawl when configured, falling back to Tavily only if Firecrawl is absent or fails.
 */
async function runSingleExternalSearch(query: string): Promise<{
  provider: "firecrawl" | "tavily" | "none";
  query: string;
  hits: Array<{ title: string; url: string; snippet: string }>;
}> {
  const cleanQuery = query.replace(/\s+/g, " ").trim().slice(0, 260);
  if (!cleanQuery) {
    return { provider: "none", query: "", hits: [] };
  }

  const fcKey = process.env.FIRECRAWL_API_KEY?.trim();
  if (fcKey) {
    try {
      const resp = await fetch("https://api.firecrawl.dev/v1/search", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${fcKey}`,
        },
        body: JSON.stringify({ query: cleanQuery, limit: 6 }),
        signal: AbortSignal.timeout(15000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          data?: Array<{
            title?: string;
            url?: string;
            description?: string;
            markdown?: string;
          }>;
        };
        const hits = (data.data ?? [])
          .filter((r) => isSafeExternalUrl(r.url))
          .slice(0, 6)
          .map((r) => ({
            title: String(r.title ?? "").trim() || String(r.url),
            url: String(r.url).trim(),
            snippet: String(r.description ?? r.markdown ?? "").slice(0, 650),
          }));
        return { provider: "firecrawl", query: cleanQuery, hits };
      }
    } catch {
      // Fall through to Tavily only if Firecrawl request failed
    }
  }

  const tavilyKey = process.env.TAVILY_API_KEY?.trim();
  if (tavilyKey) {
    try {
      const resp = await fetch("https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          api_key: tavilyKey,
          query: cleanQuery,
          max_results: 6,
          include_answer: false,
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (resp.ok) {
        const data = (await resp.json()) as {
          results?: Array<{ title?: string; url?: string; content?: string }>;
        };
        const hits = (data.results ?? [])
          .filter((r) => isSafeExternalUrl(r.url))
          .slice(0, 6)
          .map((r) => ({
            title: String(r.title ?? "").trim() || String(r.url),
            url: String(r.url).trim(),
            snippet: String(r.content ?? "").slice(0, 650),
          }));
        return { provider: "tavily", query: cleanQuery, hits };
      }
    } catch {
      // Return empty hits on search timeout/error
    }
  }

  return { provider: "none", query: cleanQuery, hits: [] };
}

function buildLocationProposal(params: {
  canonicalLoc: string;
  county: string;
  town: string;
  geo: GeoObject;
  explicitLocation?: string | null;
}): {
  proposedLocation: string | null;
  locationAction: GeoCandidateOption["locationAction"];
} {
  const { canonicalLoc, county, town, geo, explicitLocation } = params;
  const geoDerivedLoc = extractCleanLocationFromGeo(geo, county, town);
  const candidateLoc =
    explicitLocation && isCleanLocationString(explicitLocation, county)
      ? explicitLocation.trim()
      : geoDerivedLoc;

  if (!canonicalLoc.trim()) {
    if (candidateLoc) {
      return { proposedLocation: candidateLoc, locationAction: "backfill_empty" };
    }
    return { proposedLocation: null, locationAction: "none" };
  }
  if (!isCleanLocationString(canonicalLoc, county)) {
    if (candidateLoc) {
      return { proposedLocation: candidateLoc, locationAction: "replace_dirty" };
    }
    return { proposedLocation: null, locationAction: "none" };
  }
  return { proposedLocation: null, locationAction: "keep_canonical" };
}

function isGeoObjectComplete(geo: GeoObject): boolean {
  return (
    isValidMapsUrl(geo.maps_url) &&
    isValidKenyaCoords(geo.lat ?? geo.latitude, geo.lng ?? geo.longitude)
  );
}

function candidateRichnessScore(c: GeoCandidateOption): number {
  let score = 0;
  if (c.validationStatus === "pass") score += 100;
  else if (c.validationStatus === "town_only") score += 30;
  else if (c.validationStatus === "county_mismatch") score += 10;
  if (isGeoObjectComplete(c.geo)) score += 40;
  if (c.geo.place_id) score += 15;
  if (c.geo.formatted_address) score += 10;
  if (c.proposedLocation) score += 5;
  if (c.source === "research_primary" || c.source === "both") score += 8;
  return score;
}

function areGeoCandidatesSamePin(a: GeoCandidateOption, b: GeoCandidateOption): boolean {
  if (a.geo.place_id && b.geo.place_id && a.geo.place_id === b.geo.place_id) {
    return true;
  }
  const urlA = String(a.geo.maps_url ?? "").trim().toLowerCase();
  const urlB = String(b.geo.maps_url ?? "").trim().toLowerCase();
  if (urlA && urlB && urlA === urlB) {
    return true;
  }
  const latA = a.geo.lat ?? a.geo.latitude;
  const lngA = a.geo.lng ?? a.geo.longitude;
  const latB = b.geo.lat ?? b.geo.latitude;
  const lngB = b.geo.lng ?? b.geo.longitude;
  if (isValidKenyaCoords(latA, lngA) && isValidKenyaCoords(latB, lngB)) {
    const dist = haversineKm(Number(latA), Number(lngA), Number(latB), Number(lngB));
    if (dist <= 0.15) return true;
  }
  return false;
}

export function deduplicateAndRankCandidates(
  rawCandidates: GeoCandidateOption[]
): GeoCandidateOption[] {
  const deduped: GeoCandidateOption[] = [];

  for (const cand of rawCandidates) {
    const existingIdx = deduped.findIndex((ex) =>
      areGeoCandidatesSamePin(ex, cand)
    );
    if (existingIdx === -1) {
      deduped.push(cand);
    } else {
      const existing = deduped[existingIdx];
      const existingScore = candidateRichnessScore(existing);
      const candScore = candidateRichnessScore(cand);
      const preferred = candScore > existingScore ? cand : existing;
      const secondary = candScore > existingScore ? existing : cand;

      const combinedSource =
        (existing.source === "neon_staging" && cand.source === "local_dossier") ||
        (existing.source === "local_dossier" && cand.source === "neon_staging")
          ? "both"
          : preferred.source;
      const combinedLabel =
        combinedSource === "both"
          ? "Neon Staging + Local Dossier"
          : preferred.label;

      deduped[existingIdx] = {
        ...preferred,
        source: combinedSource,
        label: combinedLabel,
        geo: {
          ...secondary.geo,
          ...preferred.geo,
        },
        proposedLocation:
          preferred.proposedLocation ?? secondary.proposedLocation,
        locationAction:
          preferred.proposedLocation
            ? preferred.locationAction
            : secondary.locationAction,
      };
    }
  }

  return deduped.sort((a, b) => {
    const scoreDiff = candidateRichnessScore(b) - candidateRichnessScore(a);
    if (scoreDiff !== 0) return scoreDiff;
    const distA = a.distanceFromCountyKm ?? 9999;
    const distB = b.distanceFromCountyKm ?? 9999;
    return distA - distB;
  });
}

export function resolveCandidateSelection(params: {
  candidates: GeoCandidateOption[];
  manualSelectedCandidateId?: string | null;
}): {
  selectedCandidateId: string | null;
  candidateResolution: CandidateResolutionStatus;
  hasMultipleCandidates: boolean;
  chosen: GeoCandidateOption | null;
} {
  const { candidates, manualSelectedCandidateId } = params;
  if (candidates.length === 0) {
    return {
      selectedCandidateId: null,
      candidateResolution: "none",
      hasMultipleCandidates: false,
      chosen: null,
    };
  }

  if (manualSelectedCandidateId) {
    const manualMatch = candidates.find(
      (c) => c.id === manualSelectedCandidateId
    );
    if (manualMatch) {
      return {
        selectedCandidateId: manualMatch.id,
        candidateResolution: "resolved_manual",
        hasMultipleCandidates: false,
        chosen: manualMatch,
      };
    }
  }

  if (candidates.length === 1) {
    return {
      selectedCandidateId: candidates[0].id,
      candidateResolution: "single_clear",
      hasMultipleCandidates: false,
      chosen: candidates[0],
    };
  }

  const passingComplete = candidates.filter(
    (c) => c.validationStatus === "pass" && isGeoObjectComplete(c.geo)
  );

  // If exactly ONE candidate cleanly passes with full maps_url + coords while alternates fail/partial, auto-pick it
  if (passingComplete.length === 1) {
    return {
      selectedCandidateId: passingComplete[0].id,
      candidateResolution: "single_clear",
      hasMultipleCandidates: false,
      chosen: passingComplete[0],
    };
  }

  // Otherwise 2+ valid candidates OR 2+ ambiguous candidates require explicit manual selection
  const fallbackFocus = passingComplete[0] ?? candidates[0];
  return {
    selectedCandidateId: fallbackFocus.id,
    candidateResolution: "needs_selection",
    hasMultipleCandidates: true,
    chosen: fallbackFocus,
  };
}

function extractSavedGeoResearch(stagingRow: Record<string, unknown> | null): {
  savedCandidates: Array<Record<string, unknown>>;
  selectedCandidateId: string | null;
  groundingLinks: GeoGroundingLink[];
  meta: GeoLogoRowItem["stagedResearchMeta"];
} {
  if (!stagingRow || typeof stagingRow.research_data !== "object" || !stagingRow.research_data) {
    return {
      savedCandidates: [],
      selectedCandidateId: null,
      groundingLinks: [],
      meta: null,
    };
  }
  const rd = stagingRow.research_data as Record<string, unknown>;
  const gr =
    rd.geo_research && typeof rd.geo_research === "object" && !Array.isArray(rd.geo_research)
      ? (rd.geo_research as Record<string, unknown>)
      : null;
  if (!gr) {
    return {
      savedCandidates: [],
      selectedCandidateId: null,
      groundingLinks: [],
      meta: null,
    };
  }

  const savedCandidates = Array.isArray(gr.candidates)
    ? (gr.candidates.filter(
        (c) => c && typeof c === "object" && !Array.isArray(c)
      ) as Array<Record<string, unknown>>)
    : [];
  const selectedCandidateId =
    typeof gr.selected_candidate_id === "string" && gr.selected_candidate_id.trim()
      ? gr.selected_candidate_id.trim()
      : null;

  const groundingLinks: GeoGroundingLink[] = Array.isArray(gr.grounding_links)
    ? (gr.grounding_links as Array<Record<string, unknown>>)
        .filter((l) => isSafeExternalUrl(l?.uri))
        .map((l) => ({
          uri: String(l.uri).trim(),
          title: String(l.title ?? l.uri).trim(),
          kind: l.kind === "maps" ? "maps" : "web",
        }))
    : [];

  const meta: GeoLogoRowItem["stagedResearchMeta"] = {
    modelUsed: typeof gr.model_used === "string" ? gr.model_used : undefined,
    providerUsed:
      typeof gr.provider_used === "string" ? gr.provider_used : undefined,
    searchProviderUsed:
      typeof gr.search_provider_used === "string"
        ? gr.search_provider_used
        : undefined,
    researchedAt:
      typeof gr.researched_at === "string" ? gr.researched_at : undefined,
    targetedFields: Array.isArray(gr.targeted_fields)
      ? (gr.targeted_fields.filter(
          (f): f is GeoLogoTargetField =>
            f === "geo" || f === "location" || f === "logo_url"
        ) as GeoLogoTargetField[])
      : undefined,
    rawSummary: typeof gr.raw_summary === "string" ? gr.raw_summary : undefined,
  };

  return { savedCandidates, selectedCandidateId, groundingLinks, meta };
}

export function buildGeoCandidateCollection(params: {
  canonicalRow: Record<string, unknown>;
  stagingRow: Record<string, unknown> | null;
  dossierGeo: Record<string, unknown> | null;
}): {
  geoCandidates: GeoCandidateOption[];
  selectedCandidateId: string | null;
  candidateResolution: CandidateResolutionStatus;
  hasMultipleCandidates: boolean;
  stagedCandidate: GeoSyncCandidate | null;
  stagedGroundingLinks: GeoGroundingLink[];
  stagedResearchMeta: GeoLogoRowItem["stagedResearchMeta"];
} {
  const { canonicalRow, stagingRow, dossierGeo } = params;
  const county = String(canonicalRow.county ?? "").trim();
  const town = String(canonicalRow.town ?? "").trim();
  const instName = String(canonicalRow.name ?? "").trim();
  const canonicalLoc = String(canonicalRow.location ?? "").trim();
  const stagedLocRaw = String(stagingRow?.location ?? "").trim();
  const dossierLocRaw = String(dossierGeo?.location ?? "").trim();

  const savedResearch = extractSavedGeoResearch(stagingRow);
  const rawOptions: GeoCandidateOption[] = [];

  // 1. Saved live-researched candidates persisted inside staging.research_data.geo_research.candidates
  savedResearch.savedCandidates.slice(0, 4).forEach((sc, idx) => {
    const rawGeo = parseGeoObject(sc.geo ?? sc);
    if (Object.keys(rawGeo).length === 0) return;
    const normGeo = normalizeGeoPayload(
      rawGeo,
      String(sc.provider ?? savedResearch.meta?.providerUsed ?? "research")
    );
    const val = validateGeoAgainstInstitution({
      geo: normGeo,
      county,
      town,
      institutionName: instName,
      reportedCounty:
        typeof sc.reported_county === "string" ? sc.reported_county : undefined,
    });
    const locProp = buildLocationProposal({
      canonicalLoc,
      county,
      town,
      geo: normGeo,
      explicitLocation:
        typeof sc.proposedLocation === "string"
          ? sc.proposedLocation
          : stagedLocRaw || null,
    });
    rawOptions.push({
      id:
        typeof sc.id === "string" && sc.id.trim()
          ? sc.id.trim()
          : `research_${idx + 1}`,
      source: idx === 0 ? "research_primary" : "research_alt",
      label:
        typeof sc.label === "string" && sc.label.trim()
          ? sc.label.trim()
          : `Researched Candidate #${idx + 1}`,
      geo: normGeo,
      proposedLocation: locProp.proposedLocation,
      locationAction: locProp.locationAction,
      validationStatus: val.status,
      validationNotes: val.notes,
      distanceFromCountyKm: val.distanceFromCountyKm,
      confidence:
        sc.confidence === "high" ||
        sc.confidence === "medium" ||
        sc.confidence === "low"
          ? sc.confidence
          : undefined,
      notes: typeof sc.notes === "string" ? sc.notes : undefined,
    });
  });

  // 2. Top-level Neon staging geo (if present and not already captured verbatim)
  let stagingGeoRaw: Record<string, unknown> | null = null;
  if (stagingRow) {
    const direct = parseGeoObject(stagingRow.geo);
    if (Object.keys(direct).length > 0) {
      stagingGeoRaw = direct;
    } else if (
      stagingRow.research_data &&
      typeof stagingRow.research_data === "object"
    ) {
      const rd = stagingRow.research_data as Record<string, unknown>;
      const bi = (rd.basic_info ?? {}) as Record<string, unknown>;
      const nested = parseGeoObject(bi.geo ?? rd.geo);
      if (Object.keys(nested).length > 0) stagingGeoRaw = nested;
    }
  }

  if (stagingGeoRaw && Object.keys(stagingGeoRaw).length > 0) {
    const normGeo = normalizeGeoPayload(stagingGeoRaw, "neon_staging");
    const val = validateGeoAgainstInstitution({
      geo: normGeo,
      county,
      town,
      institutionName: instName,
      reportedCounty:
        typeof stagingGeoRaw.county === "string"
          ? stagingGeoRaw.county
          : undefined,
    });
    const locProp = buildLocationProposal({
      canonicalLoc,
      county,
      town,
      geo: normGeo,
      explicitLocation: stagedLocRaw || null,
    });
    rawOptions.push({
      id: "neon_staging",
      source: "neon_staging",
      label: "Neon Staging",
      geo: normGeo,
      proposedLocation: locProp.proposedLocation,
      locationAction: locProp.locationAction,
      validationStatus: val.status,
      validationNotes: val.notes,
      distanceFromCountyKm: val.distanceFromCountyKm,
    });
  }

  // 3. Local dossier places_geo candidate (kept independent — never silently merged over conflicting staging!)
  if (dossierGeo && Object.keys(dossierGeo).length > 0) {
    const normGeo = normalizeGeoPayload(dossierGeo, "local_dossier");
    const val = validateGeoAgainstInstitution({
      geo: normGeo,
      county,
      town,
      institutionName: instName,
      reportedCounty:
        typeof dossierGeo.county === "string" ? dossierGeo.county : undefined,
    });
    const locProp = buildLocationProposal({
      canonicalLoc,
      county,
      town,
      geo: normGeo,
      explicitLocation: dossierLocRaw || null,
    });
    rawOptions.push({
      id: "local_dossier",
      source: "local_dossier",
      label: "Local Dossier",
      geo: normGeo,
      proposedLocation: locProp.proposedLocation,
      locationAction: locProp.locationAction,
      validationStatus: val.status,
      validationNotes: val.notes,
      distanceFromCountyKm: val.distanceFromCountyKm,
    });
  }

  // 4. Canonical coordinates missing maps_url upgrade candidate
  const canonicalGeo = parseGeoObject(canonicalRow.geo);
  const canonicalHasCoords = isValidKenyaCoords(
    canonicalGeo.lat ?? canonicalGeo.latitude,
    canonicalGeo.lng ?? canonicalGeo.longitude
  );
  const canonicalHasMaps = isValidMapsUrl(canonicalGeo.maps_url);
  if (rawOptions.length === 0 && canonicalHasCoords && !canonicalHasMaps) {
    const upgradedGeo = normalizeGeoPayload(canonicalGeo, "sync");
    const val = validateGeoAgainstInstitution({
      geo: upgradedGeo,
      county,
      town,
      institutionName: instName,
    });
    rawOptions.push({
      id: "canonical_upgrade",
      source: "canonical_upgrade",
      label: "Canonical Coords Upgrade",
      geo: upgradedGeo,
      proposedLocation: null,
      locationAction: "keep_canonical",
      validationStatus: val.status,
      validationNotes: [
        "Canonical geo has coordinates without maps_url — ready to attach Google Maps link.",
        ...val.notes,
      ],
      distanceFromCountyKm: val.distanceFromCountyKm,
    });
  }

  const geoCandidates = deduplicateAndRankCandidates(rawOptions);
  const resolution = resolveCandidateSelection({
    candidates: geoCandidates,
    manualSelectedCandidateId: savedResearch.selectedCandidateId,
  });

  let stagedCandidate: GeoSyncCandidate | null = null;
  if (resolution.chosen) {
    const chosen = resolution.chosen;
    const syncSource: GeoSyncCandidate["source"] =
      chosen.source === "local_dossier"
        ? "local_dossier"
        : chosen.source === "both"
        ? "both"
        : "neon_staging";
    stagedCandidate = {
      source: syncSource,
      geo: chosen.geo,
      proposedLocation: chosen.proposedLocation,
      locationAction: chosen.locationAction,
      validationStatus: chosen.validationStatus,
      validationNotes: chosen.validationNotes,
      distanceFromCountyKm: chosen.distanceFromCountyKm,
      selectedCandidateId: chosen.id,
    };
  } else if (stagedLocRaw && !isCleanLocationString(canonicalLoc, county) && isCleanLocationString(stagedLocRaw, county)) {
    // Location-only staged backfill (no geo candidate yet)
    stagedCandidate = {
      source: "neon_staging",
      geo: {},
      proposedLocation: stagedLocRaw,
      locationAction: canonicalLoc ? "replace_dirty" : "backfill_empty",
      validationStatus: "missing",
      validationNotes: ["Staged location available; geo coordinates still missing."],
      distanceFromCountyKm: null,
    };
  }

  return {
    geoCandidates,
    selectedCandidateId: resolution.selectedCandidateId,
    candidateResolution: resolution.candidateResolution,
    hasMultipleCandidates: resolution.hasMultipleCandidates,
    stagedCandidate,
    stagedGroundingLinks: savedResearch.groundingLinks,
    stagedResearchMeta: savedResearch.meta,
  };
}

export function computeGeoLogoResearchTargets(params: {
  geoLocked: boolean;
  locationLocked: boolean;
  logoLocked: boolean;
  isGeoComplete: boolean;
  hasCleanLocation: boolean;
  isLogoSelfHosted: boolean;
  stagedCandidate: GeoSyncCandidate | null;
  candidateResolution: CandidateResolutionStatus;
  logoCandidates: LogoCandidateItem[];
}): {
  targets: GeoLogoTargetField[];
  reasons: string[];
} {
  const targets: GeoLogoTargetField[] = [];
  const reasons: string[] = [];

  const stagedGeoComplete = Boolean(
    params.stagedCandidate && isGeoObjectComplete(params.stagedCandidate.geo)
  );
  const stagedGeoPass =
    stagedGeoComplete &&
    params.stagedCandidate?.validationStatus === "pass" &&
    params.candidateResolution !== "needs_selection";

  if (!params.geoLocked && !params.isGeoComplete && !stagedGeoPass) {
    targets.push("geo");
    if (!params.stagedCandidate || params.stagedCandidate.validationStatus === "missing") {
      reasons.push("geo: missing pin/coords");
    } else if (params.stagedCandidate.validationStatus === "county_mismatch") {
      reasons.push("geo: county mismatch");
    } else if (params.stagedCandidate.validationStatus === "town_only") {
      reasons.push("geo: town-only pin");
    } else if (params.stagedCandidate.validationStatus === "invalid_coords") {
      reasons.push("geo: invalid coords");
    } else if (params.candidateResolution === "needs_selection") {
      reasons.push("geo: unresolved multi-candidate");
    } else {
      reasons.push("geo: incomplete (missing maps_url or coords)");
    }
  }

  const hasTrustedStagedLoc = Boolean(
    params.stagedCandidate?.proposedLocation &&
      params.stagedCandidate.validationStatus !== "county_mismatch"
  );
  if (!params.locationLocked && !params.hasCleanLocation && !hasTrustedStagedLoc) {
    targets.push("location");
    reasons.push("location: missing or dirty");
  }

  const hasCleanLogoCand = params.logoCandidates.some((c) => !c.rejectedReason);
  if (!params.logoLocked && !params.isLogoSelfHosted && !hasCleanLogoCand) {
    targets.push("logo_url");
    reasons.push("logo_url: no clean logo candidate");
  }

  return { targets, reasons };
}

export function collectLogoCandidatesForRow(params: {
  canonicalRow: Record<string, unknown>;
  stagingRow: Record<string, unknown> | null;
  dossierLogos: string[];
}): LogoCandidateItem[] {
  const seen = new Set<string>();
  const out: LogoCandidateItem[] = [];

  const pushUrl = (
    rawUrl: unknown,
    source: LogoCandidateItem["source"]
  ) => {
    const u = String(rawUrl ?? "").trim();
    if (!u || !/^https?:\/\//i.test(u)) return;
    if (seen.has(u)) return;
    seen.add(u);
    const rejected = isRejectedLogoUrl(u);
    out.push({
      url: u,
      source,
      ...(rejected ? { rejectedReason: rejected } : {}),
    });
  };

  pushUrl(params.canonicalRow.logo_url, "canonical");
  if (params.stagingRow) {
    pushUrl(params.stagingRow.logo_url, "neon_staging");
    const rd = params.stagingRow.research_data as Record<string, unknown> | undefined;
    const gr = rd?.geo_research as Record<string, unknown> | undefined;
    if (gr?.proposed_logo_url) {
      pushUrl(gr.proposed_logo_url, "neon_staging");
    }
  }
  for (const dl of params.dossierLogos) {
    pushUrl(dl, "local_dossier");
  }
  return out;
}

export async function buildGeoLogoOverview(params: {
  sessionToken?: string | null;
  geminiConfigured: boolean;
  commandCodeConfigured?: boolean;
}): Promise<GeoLogoOverviewPayload> {
  const s3Cfg = await resolveS3BucketConfig();
  const dossierIndex = loadLocalDossierIndex();
  const commandCodeConfigured =
    params.commandCodeConfigured ?? Boolean(getCommandCodeApiKey());
  const searchProvider = getAvailableSearchProvider();

  let neonConnected = false;
  let lockSchemaReady = false;
  let lockSchemaError: string | undefined;
  let rawRows: Array<Record<string, unknown>> = [];
  let stagingById: Record<string, Record<string, unknown>> = {};
  let sourceMode: "neon" | "local_dossiers_only" = "local_dossiers_only";

  try {
    const neonData = await fetchAllInstitutionsWithStaging(params.sessionToken);
    neonConnected = true;
    lockSchemaReady = neonData.lockSchemaReady;
    lockSchemaError = neonData.lockSchemaError;
    rawRows = neonData.rows;
    stagingById = neonData.stagingById;
    sourceMode = "neon";
  } catch (err) {
    neonConnected = false;
    lockSchemaReady = false;
    lockSchemaError =
      err instanceof Error ? err.message : "Neon Data API not connected.";
    rawRows = Array.from(dossierIndex.values()).map((d) => ({
      id: d.id,
      name: d.name,
      county: d.county,
      town: d.town,
      website: d.website,
      location: "",
      geo: {},
      logo_url: "",
      locked_fields: [],
      column_state_jsonb: {},
      verified_fields_jsonb: {},
    }));
  }

  const rows: GeoLogoRowItem[] = [];
  const cohortCounts: Record<GeoLogoCohort, number> = {
    staged_sync: 0,
    needs_research: 0,
    logos: 0,
    verify_lock: 0,
    locked_archive: 0,
  };

  let geoCompleteCount = 0;
  let geoPartialCount = 0;
  let geoSyncedCount = 0;
  let mapsUrlCount = 0;
  let geoCoordsCount = 0;
  let missingGeoCount = 0;
  let stagedReadyCount = 0;
  let multipleCandidatesCount = 0;
  let locationFilledCount = 0;
  let locationCleanCount = 0;
  let logoPresentCount = 0;
  let logosSelfHostedCount = 0;
  let geoLockedCount = 0;
  let locationLockedCount = 0;
  let logoLockedCount = 0;
  let allThreeLockedCount = 0;

  for (const row of rawRows) {
    const id = String(row.id ?? "").trim();
    if (!id) continue;
    const name = String(row.name ?? id).trim();
    const county = String(row.county ?? "").trim();
    const town = String(row.town ?? "").trim();
    const website = String(row.website ?? "").trim();
    const location = String(row.location ?? "").trim();
    const geo = parseGeoObject(row.geo);
    const logoUrl = String(row.logo_url ?? "").trim();

    const lockedFields = parseLockedFields(row);
    const lockedSet = new Set(lockedFields);
    const geoLocked = lockedSet.has("geo");
    const locationLocked = lockedSet.has("location");
    const logoLocked = lockedSet.has("logo_url");

    const columnState = parseColumnState(row) as unknown as Record<
      string,
      ColumnStateEntry
    >;
    const verifiedFields =
      row.verified_fields_jsonb &&
      typeof row.verified_fields_jsonb === "object" &&
      !Array.isArray(row.verified_fields_jsonb)
        ? (row.verified_fields_jsonb as Record<string, unknown>)
        : {};

    const hasMapsUrl = isValidMapsUrl(geo.maps_url);
    const hasGeoCoords = isValidKenyaCoords(
      geo.lat ?? geo.latitude,
      geo.lng ?? geo.longitude
    );
    const isGeoComplete = hasMapsUrl && hasGeoCoords;
    const geoCompleteness: GeoLogoRowItem["geoCompleteness"] = isGeoComplete
      ? "complete"
      : hasMapsUrl
      ? "partial_no_coords"
      : hasGeoCoords
      ? "partial_no_maps_url"
      : "missing";
    const hasCanonicalGeo = hasMapsUrl || hasGeoCoords;
    const hasCleanLocation = isCleanLocationString(location, county);
    const isLogoSelfHosted = isSelfHostedLogoUrl(logoUrl, s3Cfg.publicBaseUrl);

    const dossierEntry = dossierIndex.get(id);
    const stagingRow = stagingById[id] ?? null;

    const candidateCollection = buildGeoCandidateCollection({
      canonicalRow: row,
      stagingRow,
      dossierGeo: dossierEntry?.placesGeo ?? null,
    });

    const {
      geoCandidates,
      selectedCandidateId,
      candidateResolution,
      hasMultipleCandidates,
      stagedCandidate,
      stagedGroundingLinks,
      stagedResearchMeta,
    } = candidateCollection;

    const logoCandidates = collectLogoCandidatesForRow({
      canonicalRow: row,
      stagingRow,
      dossierLogos: dossierEntry?.logoCandidates ?? [],
    });

    const { targets: researchTargets, reasons: researchTargetReasons } =
      computeGeoLogoResearchTargets({
        geoLocked,
        locationLocked,
        logoLocked,
        isGeoComplete,
        hasCleanLocation,
        isLogoSelfHosted,
        stagedCandidate,
        candidateResolution,
        logoCandidates,
      });

    const cohorts: GeoLogoCohort[] = [];

    // Cohort 1: Staged & Dossier Sync — includes pre-existing staged/dossier candidates AND any institution researched into staging
    const hasStagedLogoToReview = Boolean(
      !logoLocked &&
        !isLogoSelfHosted &&
        stagedResearchMeta?.researchedAt &&
        stagingRow?.logo_url
    );
    const hasResearchedStagingRecord = Boolean(
      stagedResearchMeta?.researchedAt &&
        ((!geoLocked && !isGeoComplete) ||
          (!locationLocked && !hasCleanLocation) ||
          hasStagedLogoToReview)
    );
    if (
      (!geoLocked && !isGeoComplete && stagedCandidate !== null) ||
      (!locationLocked &&
        !hasCleanLocation &&
        Boolean(stagedCandidate?.proposedLocation)) ||
      hasResearchedStagingRecord
    ) {
      cohorts.push("staged_sync");
      cohortCounts.staged_sync++;
    }

    // Cohort 2: Needs live grounded Research (unlocked geo/location missing or mismatched/unresolved)
    const stagedCompleteForGeo = Boolean(
      stagedCandidate && isGeoObjectComplete(stagedCandidate.geo)
    );
    const stagedCleanForGeo =
      stagedCompleteForGeo &&
      stagedCandidate?.validationStatus === "pass" &&
      candidateResolution !== "needs_selection";
    if (
      (!geoLocked && !isGeoComplete && !stagedCleanForGeo) ||
      (!locationLocked &&
        !hasCleanLocation &&
        !stagedCandidate?.proposedLocation)
    ) {
      cohorts.push("needs_research");
      cohortCounts.needs_research++;
    }

    // Cohort 3: Logo fetch, optimize, and self-host in S3 bucket
    if (!logoLocked && !isLogoSelfHosted) {
      cohorts.push("logos");
      cohortCounts.logos++;
    }

    // Cohort 4: Ready for column verification & locking
    const hasVerifiableUnlocked =
      (!geoLocked && hasCanonicalGeo) ||
      (!locationLocked && hasCleanLocation) ||
      (!logoLocked && Boolean(logoUrl));
    if (hasVerifiableUnlocked) {
      cohorts.push("verify_lock");
      cohortCounts.verify_lock++;
    }

    // Cohort 5: Locked archive
    if (geoLocked || locationLocked || logoLocked) {
      cohorts.push("locked_archive");
      cohortCounts.locked_archive++;
    }

    if (isGeoComplete) geoCompleteCount++;
    else if (hasCanonicalGeo) geoPartialCount++;
    if (hasCanonicalGeo) geoSyncedCount++;
    else missingGeoCount++;
    if (hasMapsUrl) mapsUrlCount++;
    if (hasGeoCoords) geoCoordsCount++;
    if (stagedCandidate && !isGeoComplete && !geoLocked) stagedReadyCount++;
    if (hasMultipleCandidates && cohorts.includes("staged_sync")) {
      multipleCandidatesCount++;
    }
    if (location.length > 0) locationFilledCount++;
    if (hasCleanLocation) locationCleanCount++;
    if (logoUrl.length > 0) logoPresentCount++;
    if (isLogoSelfHosted) logosSelfHostedCount++;
    if (geoLocked) geoLockedCount++;
    if (locationLocked) locationLockedCount++;
    if (logoLocked) logoLockedCount++;
    if (geoLocked && locationLocked && logoLocked) allThreeLockedCount++;

    rows.push({
      id,
      name,
      county,
      town,
      website,
      location,
      geo,
      logo_url: logoUrl,
      locked_fields: lockedFields,
      column_state_jsonb: columnState,
      verified_fields_jsonb: verifiedFields,
      hasCanonicalGeo,
      hasMapsUrl,
      hasGeoCoords,
      isGeoComplete,
      geoCompleteness,
      hasCleanLocation,
      isLogoSelfHosted,
      geoLocked,
      locationLocked,
      logoLocked,
      stagedCandidate,
      geoCandidates,
      selectedCandidateId,
      candidateResolution,
      hasMultipleCandidates,
      researchTargets,
      researchTargetReasons,
      stagedGroundingLinks,
      stagedResearchMeta,
      logoCandidates,
      cohorts,
    });
  }

  return {
    readiness: {
      neonConnected,
      lockSchemaReady,
      lockSchemaError,
      migrationSql: LOCK_SCHEMA_MIGRATION_SQL,
      s3Configured: s3Cfg.configured,
      s3Bucket: s3Cfg.bucket || null,
      s3PublicBaseUrl: s3Cfg.publicBaseUrl || null,
      s3MissingVars: s3Cfg.missingVars,
      geminiConfigured: params.geminiConfigured,
      commandCodeConfigured,
      searchProvider,
    },
    metrics: {
      totalInstitutions: rows.length,
      geoCompleteCount,
      geoPartialCount,
      geoSyncedCount,
      mapsUrlCount,
      geoCoordsCount,
      missingGeoCount,
      stagedReadyCount,
      multipleCandidatesCount,
      locationFilledCount,
      locationCleanCount,
      logoPresentCount,
      logosSelfHostedCount,
      geoLockedCount,
      locationLockedCount,
      logoLockedCount,
      allThreeLockedCount,
    },
    cohortCounts,
    rows,
    sourceMode,
  };
}

function extractJsonObjectSafe(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    return {};
  }
  try {
    const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function buildCompactDossierContext(
  dossier: Record<string, unknown> | null
): string {
  if (!dossier) return "(no local dossier on disk)";
  const facts = (dossier.extracted_facts ?? {}) as Record<string, unknown>;
  const compact: Record<string, unknown> = {
    website: dossier.website ?? facts.website ?? null,
    town: dossier.town ?? null,
    county: dossier.county ?? null,
    places_geo: facts.places_geo ?? null,
    logo_candidates: Array.isArray(facts.logo_candidates)
      ? facts.logo_candidates.slice(0, 6)
      : [],
    addresses: facts.addresses ?? facts.location ?? null,
    phones: Array.isArray(facts.phones) ? facts.phones.slice(0, 3) : undefined,
    emails: Array.isArray(facts.emails) ? facts.emails.slice(0, 3) : undefined,
  };
  return JSON.stringify(compact, null, 2).slice(0, 3500);
}

function buildTargetedSingleSearchQuery(params: {
  institutionName: string;
  county: string;
  town: string;
  targets: GeoLogoTargetField[];
  researcherHint?: string;
}): string {
  const { institutionName, county, town, targets, researcherHint } = params;
  const locPart = [town, county, "Kenya"].filter(Boolean).join(" ");
  const wantsGeo = targets.includes("geo");
  const wantsLoc = targets.includes("location");
  const wantsLogo = targets.includes("logo_url");
  const hintPart = researcherHint?.trim()
    ? researcherHint.trim().slice(0, 60)
    : "";

  const keywords: string[] = [];
  if (wantsGeo) keywords.push("google maps coordinates location");
  else if (wantsLoc) keywords.push("physical campus address road location");
  if (wantsLogo) keywords.push("official website logo");

  return `"${institutionName}" ${locPart} ${hintPart} ${keywords.join(" ")}`
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Targeted Column-Scoped Research Orchestrator for Geo, Location & Logo
 * - Supports Command Code (deepseek-v4.1-flash default, stealth/glyph-cluster:free) + Gemini (gemini-4-hydrogen)
 * - Strictly researches ONLY missing or mismatched unlocked fields among [geo, location, logo_url]
 * - Command Code runs AT MOST ONE Firecrawl/Tavily search request per institution
 * - Returns up to 3 independently validated geo candidates for ranking & manual selection
 */
export async function researchGeoLocationLogo(params: {
  ai?: GoogleGenAI | null;
  model: string;
  institution: {
    id: string;
    name: string;
    county: string;
    town: string;
    website: string;
    location: string;
  };
  canonicalRow?: Record<string, unknown> | null;
  stagingRow?: Record<string, unknown> | null;
  targetedFields: GeoLogoTargetField[];
  skippedCleanOrLockedFields: GeoLogoTargetField[];
  mismatchContext?: string[];
  existingCandidates?: GeoCandidateOption[];
  researcherHint?: string;
}): Promise<GeoResearchCandidate> {
  const { institution, targetedFields, skippedCleanOrLockedFields } = params;
  const requestedModel = GEO_RESEARCH_ALLOWED_MODELS.has(params.model)
    ? params.model
    : DEFAULT_GEO_RESEARCH_MODEL;
  const activeModel = normalizeCommandCodeModelId(requestedModel);
  const isGemini = activeModel.startsWith("gemini-");
  const providerUsed: "commandcode" | "gemini" = isGemini
    ? "gemini"
    : "commandcode";

  const wantsGeo = targetedFields.includes("geo");
  const wantsLocation = targetedFields.includes("location");
  const wantsLogo = targetedFields.includes("logo_url");

  const countyKey = normalizeCountyKey(institution.county);
  const centroid = countyKey ? KENYA_COUNTY_CENTROIDS[countyKey] : undefined;
  const dossier = readInstitutionDossier(institution.id);
  const dossierSummary = buildCompactDossierContext(dossier);

  const groundingLinks: GeoGroundingLink[] = [];
  const seenUris = new Set<string>();
  const addLink = (uri: string, title: string, kind: "maps" | "web") => {
    const clean = uri.trim();
    if (!isSafeExternalUrl(clean) || seenUris.has(clean)) return;
    seenUris.add(clean);
    groundingLinks.push({ uri: clean, title: title.trim() || clean, kind });
  };

  // Early return if nothing needs research (all 3 fields are complete/clean or locked)
  if (targetedFields.length === 0) {
    return {
      institutionId: institution.id,
      geo: parseGeoObject(params.canonicalRow?.geo),
      geoCandidates: params.existingCandidates ?? [],
      selectedCandidateId: params.existingCandidates?.[0]?.id ?? null,
      candidateResolution:
        params.existingCandidates && params.existingCandidates.length > 0
          ? "single_clear"
          : "none",
      proposedLocation: null,
      locationAction: "keep_canonical",
      proposedLogoUrl: null,
      targetedFields: [],
      skippedCleanOrLockedFields,
      validationStatus: "pass",
      validationNotes: [
        "All unlocked target fields (geo, location, logo_url) are already complete or clean — skipped research.",
      ],
      groundingLinks: [],
      rawSummary:
        "No missing or mismatched unlocked columns required research.",
      modelUsed: activeModel,
      providerUsed,
      searchProviderUsed: "none",
      searchQueryUsed: null,
      passUsed: isGemini ? "google_maps" : "commandcode_dossier",
    };
  }

  const mismatchBlock =
    params.mismatchContext && params.mismatchContext.length > 0
      ? `\nPRIOR MISMATCH / WARNING TO CORRECT:\n${params.mismatchContext
          .map((m) => `- ${m}`)
          .join("\n")}\nDo NOT repeat the rejected wrong-county or generic town-only match above.`
      : "";

  let extracted: Record<string, unknown> = {};
  let searchProviderUsed: GeoResearchCandidate["searchProviderUsed"] = "none";
  let searchQueryUsed: string | null = null;
  let passUsed: GeoResearchCandidate["passUsed"] = "commandcode_dossier";
  let rawFallbackSummary = "";
  let groundedPlaceId = "";

  if (!isGemini) {
    // --- Command Code Path (DeepSeek default / Glyph alternative) + Strictly MAX 1 External Search Call ---
    const ccKey = getCommandCodeApiKey();
    if (!ccKey) {
      throw new Error(
        "COMMANDCODE_API_KEY is not configured in Settings > Secrets."
      );
    }

    const query = buildTargetedSingleSearchQuery({
      institutionName: institution.name,
      county: institution.county,
      town: institution.town,
      targets: targetedFields,
      researcherHint: params.researcherHint,
    });
    searchQueryUsed = query;

    const searchResult = await runSingleExternalSearch(query);
    searchProviderUsed = searchResult.provider;
    passUsed =
      searchResult.hits.length > 0
        ? "commandcode_search"
        : "commandcode_dossier";

    for (const hit of searchResult.hits) {
      addLink(
        hit.url,
        hit.title,
        isValidMapsUrl(hit.url) ? "maps" : "web"
      );
    }

    const searchHitsBlock =
      searchResult.hits.length > 0
        ? searchResult.hits
            .map(
              (h, idx) =>
                `[${idx + 1}] ${h.title}\nURL: ${h.url}\nSnippet: ${h.snippet}`
            )
            .join("\n\n")
        : "(no external web search hits available)";

    const systemPrompt = `You are the VeritasHE column-scoped institutional data researcher for Kenya's higher education directory (Schologic).
Research ONLY the requested target fields: [${targetedFields.join(", ")}].
Do NOT modify or return values for skipped/clean/locked fields: [${skippedCleanOrLockedFields.join(", ") || "none"}].

Return ONLY a valid JSON object matching this exact structure:
{
  "geo_candidates": [
    {
      "label": "Short campus/listing label (e.g. Main Campus, Town Campus)",
      "maps_url": "https://maps.google.com/... or null",
      "place_id": "string or null",
      "plus_code": "string or null",
      "lat": number or null,
      "lng": number or null,
      "formatted_address": "string or null",
      "reported_county": "string or null",
      "business_status": "operational" | "closed_temporarily" | "closed_permanently" | "unknown" | null,
      "source_url": "string or null",
      "confidence": "high" | "medium" | "low",
      "notes": "1-sentence verification reasoning"
    }
  ],
  "clean_location": "string or null",
  "logo_url": "direct https image URL or null",
  "summary": "concise 1-2 sentence summary of evidence found"
}

STRICT RULES:
1. If "geo" is NOT in target fields, return "geo_candidates": [].
2. If "geo" IS in target fields, return 1 to 3 distinct plausible candidates ONLY if supported by the evidence below (multiple campuses or ambiguous matches should be listed as separate items in geo_candidates so an operator can select). Never fabricate a maps_url or place_id.
3. lat and lng MUST be valid numeric Kenya coordinates (lat between -4.85 and 5.25, lng between 33.85 and 42.0) located in "${institution.county || "Kenya"}" County; otherwise set lat/lng null.
4. If "location" is NOT in target fields, return "clean_location": null. Otherwise return a specific physical street, road, building, landmark, or campus locality (NEVER a Google Plus Code and NEVER equal to the county name "${institution.county}").
5. If "logo_url" is NOT in target fields, return "logo_url": null. Otherwise return ONLY an official direct image URL (.png/.svg/.webp/.jpg) from the institution's own website or verified evidence — NEVER a third-party directory/aggregator (kenyaplex, tvetnearme, distancefromto, facebook, etc.).`;

    const userPrompt = `INSTITUTION:
- ID: ${institution.id}
- Name: ${institution.name}
- Canonical County: ${institution.county || "(unknown)"}
- Canonical Town: ${institution.town || "(unknown)"}
- Canonical Website: ${institution.website || "(unknown)"}
- Current Location: ${institution.location || "(empty)"}
${centroid ? `- County Center Reference: lat ${centroid.lat}, lng ${centroid.lng} (max radius ${centroid.maxRadiusKm} km)` : ""}
${params.researcherHint ? `- Operator Hint: ${params.researcherHint}` : ""}
${mismatchBlock}

TARGET FIELDS TO RESEARCH: [${targetedFields.join(", ")}]

LOCAL DOSSIER CONTEXT:
${dossierSummary}

SINGLE WEB SEARCH RESULTS (${searchResult.provider.toUpperCase()} — query: ${query}):
${searchHitsBlock}

Return valid JSON only.`;

    const endpointUrl = resolveCommandCodeChatCompletionsUrl(
      process.env.COMMANDCODE_BASE_URL
    );

    const resp = await fetch(endpointUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ccKey}`,
      },
      body: JSON.stringify({
        model: activeModel,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userPrompt },
        ],
        temperature: 0.1,
      }),
      signal: AbortSignal.timeout(90000),
    });

    const textBody = await resp.text();
    if (!resp.ok) {
      throw new Error(
        `Command Code API HTTP ${resp.status} (${endpointUrl}): ${textBody.slice(0, 300)}`
      );
    }
    const parsed = JSON.parse(textBody) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const rawContent = parsed.choices?.[0]?.message?.content ?? "";
    rawFallbackSummary = rawContent.slice(0, 400);
    extracted = extractJsonObjectSafe(rawContent);
  } else {
    // --- Gemini 4 Hydrogen Path (Native Maps Grounding + Structured Normalization) ---
    if (!params.ai) {
      throw new Error("GEMINI_API_KEY is not configured in Settings > Secrets.");
    }
    const ai = params.ai;
    let mapsRawText = "";
    let mapsSucceeded = false;
    let searchRawText = "";
    let usedSearchFallback = false;

    if (wantsGeo || wantsLocation) {
      try {
        const mapsPrompt = `Find the exact Google Maps listing(s) for this Kenyan educational institution:
Institution Name: ${institution.name}
County: ${institution.county || "Kenya"}
Town / Area: ${institution.town || "(unknown)"}
Current Address Note: ${institution.location || "(empty)"}
Official Website: ${institution.website || "(unknown)"}
${params.researcherHint ? `Operator Hint: ${params.researcherHint}` : ""}${mismatchBlock}

Target fields needed: ${targetedFields.join(", ")}.
Provide:
1. Up to 3 plausible Google Maps place names and formatted physical street/road addresses in ${institution.county || "Kenya"} (if there are multiple campuses or ambiguous listings, report each clearly).
2. Exact latitude and longitude coordinates (decimal degrees) if available.
3. Google Place ID or Plus Code if known.
4. Business operational status.
Be careful NOT to confuse it with a similarly named place in a different Kenyan county.`;

        // Mandatory googleMaps grounding rule: NO responseMimeType / NO responseSchema
        const mapsResp = await ai.models.generateContent({
          model: activeModel,
          contents: mapsPrompt,
          config: {
            tools: [{ googleMaps: {} }],
            ...(centroid
              ? {
                  toolConfig: {
                    retrievalConfig: {
                      latLng: {
                        latitude: centroid.lat,
                        longitude: centroid.lng,
                      },
                    },
                  },
                }
              : {}),
          },
        });

        mapsRawText = (mapsResp.text ?? "").trim();
        const cand = mapsResp.candidates?.[0] as
          | {
              groundingMetadata?: {
                groundingChunks?: Array<{
                  maps?: {
                    uri?: string;
                    title?: string;
                    placeId?: string;
                    placeAnswerSources?: {
                      reviewSnippets?: Array<{ uri?: string; title?: string }>;
                    };
                  };
                  web?: { uri?: string; title?: string };
                }>;
              };
            }
          | undefined;

        for (const ch of cand?.groundingMetadata?.groundingChunks ?? []) {
          if (ch.maps?.uri) {
            addLink(ch.maps.uri, ch.maps.title || institution.name, "maps");
            mapsSucceeded = true;
          }
          if (!groundedPlaceId && ch.maps?.placeId?.trim()) {
            groundedPlaceId = ch.maps.placeId.trim();
          }
          if (ch.maps?.placeAnswerSources?.reviewSnippets) {
            for (const snip of ch.maps.placeAnswerSources.reviewSnippets) {
              if (snip.uri) {
                addLink(snip.uri, snip.title || "Maps Review", "maps");
              }
            }
          }
          if (ch.web?.uri) {
            addLink(ch.web.uri, ch.web.title || "Web Result", "web");
          }
        }
      } catch (err) {
        mapsRawText = `Maps grounding warning: ${
          err instanceof Error ? err.message : String(err)
        }`;
      }
    }

    const mapsTextHasCoords =
      /-?\d{1,2}\.\d{3,}[,\s]+3\d\.\d{3,}/.test(mapsRawText) ||
      groundingLinks.some((l) => Boolean(extractCoordsFromMapsUrl(l.uri)));

    if ((wantsGeo && (!mapsSucceeded || !mapsTextHasCoords)) || wantsLogo) {
      usedSearchFallback = true;
      try {
        const searchPrompt = `Search for ONLY these missing fields [${targetedFields.join(", ")}] for "${institution.name}" in ${institution.town || ""} ${institution.county || ""} Kenya.
${institution.website ? `Official website: ${institution.website}` : ""}
${params.researcherHint ? `Operator Hint: ${params.researcherHint}` : ""}${mismatchBlock}
${wantsGeo ? "- Find official Google Maps URL, campus address, and exact decimal latitude & longitude." : ""}
${wantsLocation ? "- Find physical street/road/campus location (never county name or Plus Code)." : ""}
${wantsLogo ? "- Find the institution's official direct logo image URL from its official website (not third-party directories)." : ""}`;

        const searchResp = await ai.models.generateContent({
          model: activeModel,
          contents: searchPrompt,
          config: {
            tools: [{ googleSearch: {} }],
          },
        });
        searchRawText = (searchResp.text ?? "").trim();
        const cand = searchResp.candidates?.[0] as
          | {
              groundingMetadata?: {
                groundingChunks?: Array<{
                  web?: { uri?: string; title?: string };
                }>;
              };
            }
          | undefined;
        for (const ch of cand?.groundingMetadata?.groundingChunks ?? []) {
          if (ch.web?.uri) {
            addLink(
              ch.web.uri,
              ch.web.title || institution.name,
              isValidMapsUrl(ch.web.uri) ? "maps" : "web"
            );
          }
        }
      } catch {
        // Proceed with available grounding notes
      }
    }

    searchProviderUsed = mapsSucceeded
      ? "google_maps"
      : usedSearchFallback
      ? "google_search"
      : "none";
    passUsed =
      mapsSucceeded && usedSearchFallback
        ? "mixed"
        : mapsSucceeded
        ? "google_maps"
        : "google_search_fallback";
    rawFallbackSummary = mapsRawText.slice(0, 400) || searchRawText.slice(0, 400);

    const normalizePrompt = `Extract a clean, strictly scoped JSON record from the grounded research notes below for "${institution.name}" (${institution.town || ""}, ${institution.county || ""} County, Kenya).
TARGET FIELDS ONLY: [${targetedFields.join(", ")}].

GROUNDED LINKS:
${
  groundingLinks
    .map((l) => `- [${l.kind.toUpperCase()}] ${l.title}: ${l.uri}`)
    .join("\n") || "(none)"
}

LOCAL DOSSIER CONTEXT:
${dossierSummary}

MAPS GROUNDING NOTES:
${mapsRawText || "(none)"}

WEB SEARCH NOTES:
${searchRawText || "(none)"}

STRICT RULES:
1. If "geo" is in target fields, populate geo_candidates with 1..3 distinct real Google Maps / coordinate matches found in the notes/links above (never fabricate URLs). If "geo" is NOT targeted, return [].
2. lat and lng MUST be valid Kenya coordinates (lat -4.85..5.25, lng 33.85..42.0) inside ${institution.county || "Kenya"} County; otherwise null.
3. If "location" is in target fields, set clean_location to a physical street/road/campus locality (never a Plus Code or bare county name "${institution.county}"). Otherwise null.
4. If "logo_url" is in target fields, set logo_url to a direct official image URL from the institution's site (never a directory aggregator). Otherwise null.`;

    try {
      const structResp = await ai.models.generateContent({
        model: activeModel,
        contents: normalizePrompt,
        config: {
          responseMimeType: "application/json",
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              geo_candidates: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    label: { type: Type.STRING, nullable: true },
                    maps_url: { type: Type.STRING, nullable: true },
                    place_id: { type: Type.STRING, nullable: true },
                    plus_code: { type: Type.STRING, nullable: true },
                    lat: { type: Type.NUMBER, nullable: true },
                    lng: { type: Type.NUMBER, nullable: true },
                    formatted_address: { type: Type.STRING, nullable: true },
                    reported_county: { type: Type.STRING, nullable: true },
                    business_status: { type: Type.STRING, nullable: true },
                    source_url: { type: Type.STRING, nullable: true },
                    confidence: { type: Type.STRING, nullable: true },
                    notes: { type: Type.STRING, nullable: true },
                  },
                },
              },
              clean_location: { type: Type.STRING, nullable: true },
              logo_url: { type: Type.STRING, nullable: true },
              summary: { type: Type.STRING },
            },
          },
        },
      });
      extracted = extractJsonObjectSafe(structResp.text ?? "");
    } catch {
      extracted = {};
    }
  }

  // --- Validate & Rank Returned Geo Candidates ---
  const providerTag = isGemini
    ? passUsed === "google_search_fallback"
      ? "gemini_search"
      : "gemini_maps"
    : `commandcode_${activeModel.replace(/[^a-z0-9]+/gi, "_")}`;

  const primaryMapsLink = groundingLinks.find((l) => l.kind === "maps")?.uri ?? "";
  const rawGeoCands = Array.isArray(extracted.geo_candidates)
    ? (extracted.geo_candidates as Array<Record<string, unknown>>).slice(0, 3)
    : [];

  // Fallback compatibility if model returned flat fields instead of geo_candidates array
  if (
    wantsGeo &&
    rawGeoCands.length === 0 &&
    (extracted.maps_url || extracted.lat || primaryMapsLink)
  ) {
    rawGeoCands.push({
      label: `${institution.name} (Primary)`,
      maps_url: extracted.maps_url ?? primaryMapsLink,
      place_id: extracted.place_id ?? groundedPlaceId ?? null,
      plus_code: extracted.plus_code ?? null,
      lat: extracted.lat ?? null,
      lng: extracted.lng ?? null,
      formatted_address: extracted.formatted_address ?? null,
      business_status: extracted.business_status ?? null,
    });
  }

  const rawModelCleanLoc =
    wantsLocation &&
    typeof extracted.clean_location === "string" &&
    isCleanLocationString(extracted.clean_location, institution.county)
      ? extracted.clean_location.trim()
      : null;

  const builtResearchCandidates: GeoCandidateOption[] = [];
  if (wantsGeo) {
    rawGeoCands.forEach((rawC, idx) => {
      const candMapsUrl =
        (typeof rawC.maps_url === "string" && isValidMapsUrl(rawC.maps_url)
          ? rawC.maps_url.trim()
          : "") || (idx === 0 ? primaryMapsLink : "");

      const normGeo = normalizeGeoPayload(
        {
          ...rawC,
          place_id:
            (typeof rawC.place_id === "string" && rawC.place_id.trim()) ||
            (idx === 0 ? groundedPlaceId : "") ||
            null,
          maps_url: candMapsUrl || null,
          source_url:
            (isSafeExternalUrl(rawC.source_url) ? rawC.source_url.trim() : null) ||
            groundingLinks[idx]?.uri ||
            groundingLinks[0]?.uri ||
            null,
        },
        providerTag
      );

      if (Object.keys(normGeo).length === 0) return;

      const val = validateGeoAgainstInstitution({
        geo: normGeo,
        county: institution.county,
        town: institution.town,
        institutionName: institution.name,
        reportedCounty:
          typeof rawC.reported_county === "string"
            ? rawC.reported_county
            : undefined,
      });

      const locProp = wantsLocation
        ? buildLocationProposal({
            canonicalLoc: institution.location,
            county: institution.county,
            town: institution.town,
            geo: normGeo,
            explicitLocation: rawModelCleanLoc,
          })
        : { proposedLocation: null, locationAction: "keep_canonical" as const };

      const shortModel = isGemini
        ? "Gemini Maps"
        : activeModel.includes("deepseek")
        ? "DeepSeek"
        : "Command Code";

      builtResearchCandidates.push({
        id: `research_${idx + 1}`,
        source: idx === 0 ? "research_primary" : "research_alt",
        label:
          typeof rawC.label === "string" && rawC.label.trim()
            ? `${shortModel}: ${rawC.label.trim().slice(0, 60)}`
            : `${shortModel} Candidate #${idx + 1}`,
        geo: normGeo,
        proposedLocation: locProp.proposedLocation,
        locationAction: locProp.locationAction,
        validationStatus: val.status,
        validationNotes: val.notes,
        distanceFromCountyKm: val.distanceFromCountyKm,
        confidence:
          rawC.confidence === "high" ||
          rawC.confidence === "medium" ||
          rawC.confidence === "low"
            ? rawC.confidence
            : undefined,
        notes: typeof rawC.notes === "string" ? rawC.notes.trim() : undefined,
      });
    });
  }

  // Combine newly researched candidates with any existing non-mismatched dossier/staging candidates cleanly
  const preserveExisting = (params.existingCandidates ?? []).filter(
    (c) =>
      c.source === "local_dossier" &&
      (c.validationStatus === "pass" || builtResearchCandidates.length === 0)
  );
  const rankedCandidates = deduplicateAndRankCandidates([
    ...builtResearchCandidates,
    ...preserveExisting,
  ]);
  const resolution = resolveCandidateSelection({
    candidates: rankedCandidates,
    manualSelectedCandidateId: null,
  });

  const primaryCand = resolution.chosen;
  const primaryGeo = primaryCand?.geo ?? {};

  // Location proposal (supports location-only research even when geo wasn't targeted)
  let proposedLocation: string | null = primaryCand?.proposedLocation ?? null;
  let locationAction: GeoResearchCandidate["locationAction"] =
    primaryCand?.locationAction ?? "none";
  if (wantsLocation && !proposedLocation && rawModelCleanLoc) {
    proposedLocation = rawModelCleanLoc;
    locationAction = institution.location.trim()
      ? "replace_dirty"
      : "backfill_empty";
  }

  // Logo URL discovery validation
  let proposedLogoUrl: string | null = null;
  let logoCandidateRejectedReason: string | null = null;
  if (wantsLogo && typeof extracted.logo_url === "string" && extracted.logo_url.trim()) {
    const rawLogo = extracted.logo_url.trim();
    const rej = isRejectedLogoUrl(rawLogo);
    if (rej) {
      logoCandidateRejectedReason = rej;
    } else if (isSafeExternalUrl(rawLogo)) {
      proposedLogoUrl = rawLogo;
    }
  }

  const rawSummary =
    (typeof extracted.summary === "string" && extracted.summary.trim()) ||
    rawFallbackSummary ||
    "Targeted research completed.";

  const finalValidationStatus: GeoValidationStatus = wantsGeo
    ? primaryCand?.validationStatus ?? "missing"
    : "pass";
  const finalValidationNotes = wantsGeo
    ? primaryCand?.validationNotes ?? [
        "No valid Google Maps URL or Kenya coordinates found for this institution.",
      ]
    : [
        `Geo already clean/locked — researched only [${targetedFields.join(", ")}].`,
      ];

  return {
    institutionId: institution.id,
    geo: primaryGeo,
    geoCandidates: rankedCandidates,
    selectedCandidateId: resolution.selectedCandidateId,
    candidateResolution: resolution.candidateResolution,
    proposedLocation,
    locationAction,
    proposedLogoUrl,
    logoCandidateRejectedReason,
    targetedFields,
    skippedCleanOrLockedFields,
    validationStatus: finalValidationStatus,
    validationNotes: finalValidationNotes,
    groundingLinks,
    rawSummary,
    modelUsed: activeModel,
    providerUsed,
    searchProviderUsed,
    searchQueryUsed,
    passUsed,
  };
}

