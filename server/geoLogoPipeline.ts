import fs from "fs";
import path from "path";
import { GoogleGenAI, Type } from "@google/genai";
import type {
  ColumnStateEntry,
  GeoGroundingLink,
  GeoLogoCohort,
  GeoLogoOverviewPayload,
  GeoLogoRowItem,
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

export function buildGeoSyncCandidate(params: {
  canonicalRow: Record<string, unknown>;
  stagingRow: Record<string, unknown> | null;
  dossierGeo: Record<string, unknown> | null;
}): GeoSyncCandidate | null {
  const { canonicalRow, stagingRow, dossierGeo } = params;
  const county = String(canonicalRow.county ?? "").trim();
  const town = String(canonicalRow.town ?? "").trim();
  const instName = String(canonicalRow.name ?? "").trim();

  // Extract geo from Neon staging (either top-level staging.geo or nested staging.research_data.basic_info.geo)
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

  const hasStg = Boolean(stagingGeoRaw && Object.keys(stagingGeoRaw).length > 0);
  const hasDos = Boolean(dossierGeo && Object.keys(dossierGeo).length > 0);
  if (!hasStg && !hasDos) return null;

  const stgNorm = hasStg ? normalizeGeoPayload(stagingGeoRaw!, "neon_staging") : null;
  const dosNorm = hasDos ? normalizeGeoPayload(dossierGeo!, "local_dossier") : null;

  // Prefer Neon staging if it has a valid maps_url or place_id; otherwise merge dossier details
  let chosenGeo: GeoObject;
  let source: "neon_staging" | "local_dossier" | "both";
  if (stgNorm && dosNorm) {
    source = "both";
    const stgHasPlace = Boolean(stgNorm.place_id || isValidMapsUrl(stgNorm.maps_url));
    chosenGeo = stgHasPlace
      ? { ...dosNorm, ...stgNorm }
      : { ...stgNorm, ...dosNorm };
  } else if (stgNorm) {
    source = "neon_staging";
    chosenGeo = stgNorm;
  } else {
    source = "local_dossier";
    chosenGeo = dosNorm!;
  }

  const reportedCounty = String(
    (source === "neon_staging" ? stagingGeoRaw?.county : dossierGeo?.county) ??
      stagingGeoRaw?.county ??
      dossierGeo?.county ??
      ""
  ).trim();

  const validation = validateGeoAgainstInstitution({
    geo: chosenGeo,
    county,
    town,
    institutionName: instName,
    reportedCounty: reportedCounty || undefined,
  });

  // Determine safe location backfill (never overwrite clean canonical location silently)
  const canonicalLoc = String(canonicalRow.location ?? "").trim();
  const stagedLocRaw = String(stagingRow?.location ?? "").trim();
  const dossierLocRaw = String(dossierGeo?.location ?? "").trim();
  const geoDerivedLoc = extractCleanLocationFromGeo(chosenGeo, county, town);
  const candidateLoc = isCleanLocationString(stagedLocRaw, county)
    ? stagedLocRaw
    : isCleanLocationString(dossierLocRaw, county)
    ? dossierLocRaw
    : geoDerivedLoc;

  let proposedLocation: string | null = null;
  let locationAction: GeoSyncCandidate["locationAction"] = "none";

  if (!canonicalLoc) {
    if (candidateLoc) {
      proposedLocation = candidateLoc;
      locationAction = "backfill_empty";
    }
  } else if (!isCleanLocationString(canonicalLoc, county)) {
    if (candidateLoc) {
      proposedLocation = candidateLoc;
      locationAction = "replace_dirty";
    }
  } else {
    locationAction = "keep_canonical";
  }

  return {
    source,
    geo: chosenGeo,
    proposedLocation,
    locationAction,
    validationStatus: validation.status,
    validationNotes: validation.notes,
    distanceFromCountyKm: validation.distanceFromCountyKm,
  };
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
  }
  for (const dl of params.dossierLogos) {
    pushUrl(dl, "local_dossier");
  }
  return out;
}

export async function buildGeoLogoOverview(params: {
  sessionToken?: string | null;
  geminiConfigured: boolean;
}): Promise<GeoLogoOverviewPayload> {
  const s3Cfg = await resolveS3BucketConfig();
  const dossierIndex = loadLocalDossierIndex();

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
    // Provide read-only local dossier inspection so operator can review the 771 local dossiers immediately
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

    let stagedCandidate = buildGeoSyncCandidate({
      canonicalRow: row,
      stagingRow,
      dossierGeo: dossierEntry?.placesGeo ?? null,
    });

    // If canonical geo already has valid coordinates but is missing maps_url, offer a clean maps_url backfill candidate
    if (!stagedCandidate && hasGeoCoords && !hasMapsUrl) {
      const upgradedGeo = normalizeGeoPayload(geo, "sync");
      const valRes = validateGeoAgainstInstitution({
        geo: upgradedGeo,
        county,
        town,
        institutionName: name,
      });
      stagedCandidate = {
        source: "neon_staging",
        geo: upgradedGeo,
        proposedLocation: null,
        locationAction: "keep_canonical",
        validationStatus: valRes.status,
        validationNotes: [
          "Canonical geo has coordinates without maps_url — ready to attach Google Maps link.",
          ...valRes.notes,
        ],
        distanceFromCountyKm: valRes.distanceFromCountyKm,
      };
    }

    const logoCandidates = collectLogoCandidatesForRow({
      canonicalRow: row,
      stagingRow,
      dossierLogos: dossierEntry?.logoCandidates ?? [],
    });

    const cohorts: GeoLogoCohort[] = [];

    // Cohort 1: Ready to sync from Neon staging or local dossier (unlocked geo/location, incomplete geo or missing/dirty location)
    const stagedCompleteForGeo =
      stagedCandidate !== null &&
      isValidMapsUrl(stagedCandidate.geo.maps_url) &&
      isValidKenyaCoords(stagedCandidate.geo.lat, stagedCandidate.geo.lng);
    if (
      (!geoLocked && !isGeoComplete && stagedCandidate !== null) ||
      (!locationLocked &&
        !hasCleanLocation &&
        stagedCandidate?.proposedLocation)
    ) {
      cohorts.push("staged_sync");
      cohortCounts.staged_sync++;
    }

    // Cohort 2: Needs live grounded Maps/Search research (unlocked geo/location, incomplete geo without clean complete staged candidate)
    const stagedCleanForGeo =
      stagedCompleteForGeo && stagedCandidate?.validationStatus === "pass";
    if (
      (!geoLocked && !isGeoComplete && !stagedCleanForGeo) ||
      (!locationLocked && !hasCleanLocation && !stagedCandidate?.proposedLocation)
    ) {
      cohorts.push("needs_research");
      cohortCounts.needs_research++;
    }

    // Cohort 3: Logo fetch, optimize, and self-host in S3 bucket
    if (!logoLocked && !isLogoSelfHosted) {
      cohorts.push("logos");
      cohortCounts.logos++;
    }

    // Cohort 4: Ready for column verification & locking (has at least one unlocked column with data ready to verify)
    const hasVerifiableUnlocked =
      (!geoLocked && hasCanonicalGeo) ||
      (!locationLocked && hasCleanLocation) ||
      (!logoLocked && Boolean(logoUrl));
    if (hasVerifiableUnlocked) {
      cohorts.push("verify_lock");
      cohortCounts.verify_lock++;
    }

    // Cohort 5: Locked archive (at least one of the 3 target columns is permanently locked)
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

/**
 * Two-Pass Gemini Grounded Geo & Maps Research
 * Pass A: Google Maps grounding ONLY (strictly no responseMimeType/responseSchema, extracts groundingChunks.maps.uri)
 * Pass B: Normalize grounded response (and if Maps found nothing, run Google Search fallback) into validated GeoObject + location
 */
export async function researchGeoWithGemini(params: {
  ai: GoogleGenAI;
  model: string;
  institution: {
    id: string;
    name: string;
    county: string;
    town: string;
    website: string;
    location: string;
  };
  researcherHint?: string;
}): Promise<GeoResearchCandidate> {
  const { ai, institution } = params;
  const activeModel = params.model || "gemini-4-hydrogen";
  const countyKey = normalizeCountyKey(institution.county);
  const centroid = countyKey ? KENYA_COUNTY_CENTROIDS[countyKey] : undefined;

  const groundingLinks: GeoGroundingLink[] = [];
  const seenUris = new Set<string>();
  const addLink = (uri: string, title: string, kind: "maps" | "web") => {
    const clean = uri.trim();
    if (!clean || !/^https?:\/\//i.test(clean) || seenUris.has(clean)) return;
    seenUris.add(clean);
    groundingLinks.push({ uri: clean, title: title.trim() || clean, kind });
  };

  // --- Pass A: Dedicated Google Maps Grounding (NO responseMimeType / NO responseSchema) ---
  let mapsRawText = "";
  let mapsSucceeded = false;
  let groundedPlaceId = "";

  try {
    const mapsPrompt = `Find the exact Google Maps listing for this Kenyan educational institution:
Institution Name: ${institution.name}
County: ${institution.county || "Kenya"}
Town / Area: ${institution.town || "(unknown)"}
Current Address Note: ${institution.location || "(empty)"}
Official Website: ${institution.website || "(unknown)"}
${params.researcherHint ? `Operator Hint: ${params.researcherHint}` : ""}

Provide:
1. The exact Google Maps place name and formatted physical street/road address in ${institution.county || "Kenya"}.
2. Exact latitude and longitude coordinates (decimal degrees) if available.
3. Google Place ID or Plus Code if known.
4. Business operational status (e.g., OPERATIONAL).
Be careful NOT to confuse it with a similarly named place in a different Kenyan county.`;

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

  // --- Optional Search Fallback if Maps grounding returned no Maps URI OR lacked decimal coordinates ---
  let searchRawText = "";
  let usedSearchFallback = false;
  const mapsTextHasCoords =
    /-?\d{1,2}\.\d{3,}[,\s]+3\d\.\d{3,}/.test(mapsRawText) ||
    groundingLinks.some((l) => Boolean(extractCoordsFromMapsUrl(l.uri)));

  if (!mapsSucceeded || !mapsTextHasCoords) {
    usedSearchFallback = true;
    try {
      const searchPrompt = `Search for the exact Google Maps link, decimal GPS latitude/longitude coordinates, and physical street/campus location of "${institution.name}" in ${institution.town || ""} ${institution.county || ""} Kenya.
${institution.website ? `Official website: ${institution.website}` : ""}
${params.researcherHint ? `Operator Hint: ${params.researcherHint}` : ""}
Report any official Google Maps URL, campus road/street/building address, and exact decimal latitude & longitude (needed to plot on a Kenya map).`;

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
          const isMaps = isValidMapsUrl(ch.web.uri);
          addLink(
            ch.web.uri,
            ch.web.title || institution.name,
            isMaps ? "maps" : "web"
          );
        }
      }
    } catch {
      // Continue to structuring pass with whatever text we gathered
    }
  }

  // --- Pass B: Structured Normalization (JSON Schema without Maps tool) ---
  const primaryMapsLink = groundingLinks.find((l) => l.kind === "maps")?.uri ?? "";
  const normalizePrompt = `Extract a clean, verified geographic JSON record from the grounded research notes below for "${institution.name}" (${institution.town || ""}, ${institution.county || ""} County, Kenya).

GROUNDED GOOGLE MAPS LINKS:
${
  groundingLinks
    .map((l) => `- [${l.kind.toUpperCase()}] ${l.title}: ${l.uri}`)
    .join("\n") || "(none)"
}

PASS A (GOOGLE MAPS GROUNDING NOTES):
${mapsRawText || "(none)"}

PASS B (WEB SEARCH FALLBACK NOTES):
${searchRawText || "(none)"}

STRICT RULES:
1. Only populate maps_url if it is a real Google Maps URL from the grounding links or notes above (never fabricate a URL).
2. lat and lng MUST be valid numeric Kenya coordinates (lat between -4.85 and 5.25, lng between 33.85 and 42.0) and MUST be in ${institution.county || "Kenya"} County; otherwise return null.
3. clean_location must be a specific physical street, road, building, landmark, or campus locality (e.g., "Along Kisumu-Busia Road, Maseno"). It MUST NOT be a raw Google Plus Code and MUST NOT simply equal the county name "${institution.county}".
4. If the grounded evidence is ambiguous or points to a different county, leave uncertain fields null and explain in summary.`;

  let extracted: Record<string, unknown> = {};
  try {
    const structResp = await ai.models.generateContent({
      model: activeModel,
      contents: normalizePrompt,
      config: {
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            maps_url: { type: Type.STRING, nullable: true },
            place_id: { type: Type.STRING, nullable: true },
            plus_code: { type: Type.STRING, nullable: true },
            lat: { type: Type.NUMBER, nullable: true },
            lng: { type: Type.NUMBER, nullable: true },
            formatted_address: { type: Type.STRING, nullable: true },
            business_status: { type: Type.STRING, nullable: true },
            clean_location: { type: Type.STRING, nullable: true },
            summary: { type: Type.STRING },
          },
        },
      },
    });
    const txt = (structResp.text ?? "").trim();
    if (txt) {
      extracted = JSON.parse(txt) as Record<string, unknown>;
    }
  } catch {
    extracted = {};
  }

  // Prefer the real grounded Maps link from groundingChunks if model omitted or altered it
  const candidateMapsUrl =
    (typeof extracted.maps_url === "string" && isValidMapsUrl(extracted.maps_url)
      ? extracted.maps_url.trim()
      : "") || primaryMapsLink;

  const normalizedGeo = normalizeGeoPayload(
    {
      ...extracted,
      place_id:
        (typeof extracted.place_id === "string" && extracted.place_id.trim()) ||
        groundedPlaceId ||
        null,
      maps_url: candidateMapsUrl || null,
      source_url: groundingLinks[0]?.uri ?? null,
    },
    mapsSucceeded ? "gemini_maps" : "gemini_search"
  );

  const validation = validateGeoAgainstInstitution({
    geo: normalizedGeo,
    county: institution.county,
    town: institution.town,
    institutionName: institution.name,
  });

  const modelCleanLoc =
    typeof extracted.clean_location === "string" &&
    isCleanLocationString(extracted.clean_location, institution.county)
      ? extracted.clean_location.trim()
      : extractCleanLocationFromGeo(
          normalizedGeo,
          institution.county,
          institution.town
        );

  let proposedLocation: string | null = null;
  let locationAction: GeoResearchCandidate["locationAction"] = "none";
  if (!institution.location.trim()) {
    if (modelCleanLoc) {
      proposedLocation = modelCleanLoc;
      locationAction = "backfill_empty";
    }
  } else if (!isCleanLocationString(institution.location, institution.county)) {
    if (modelCleanLoc) {
      proposedLocation = modelCleanLoc;
      locationAction = "replace_dirty";
    }
  } else {
    locationAction = "keep_canonical";
  }

  const dossier = readInstitutionDossier(institution.id);
  const rawSummary =
    (typeof extracted.summary === "string" && extracted.summary.trim()) ||
    mapsRawText.slice(0, 400) ||
    searchRawText.slice(0, 400) ||
    (dossier ? "Grounded lookup completed." : "No grounded location notes returned.");

  return {
    institutionId: institution.id,
    geo: normalizedGeo,
    proposedLocation,
    locationAction,
    validationStatus: validation.status,
    validationNotes: validation.notes,
    groundingLinks,
    rawSummary,
    modelUsed: activeModel,
    passUsed:
      mapsSucceeded && usedSearchFallback
        ? "mixed"
        : mapsSucceeded
        ? "google_maps"
        : "google_search_fallback",
  };
}
