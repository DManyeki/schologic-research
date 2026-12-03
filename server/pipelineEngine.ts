import fs from "fs";
import path from "path";
import { getCorpusDirectories, readInstitutionDossier } from "./evidenceStore.ts";

export const BASIC_INFO_COLUMNS = [
  "website",
  "email",
  "phone",
  "logo_url",
  "location",
  "geo",
  "town",
  "county",
  "region",
] as const;

export const PROFILE_META_COLUMNS = [
  "ownership",
  "type",
  "category",
  "estimated_student_count",
  "has_elearning",
  "has_distance_learning",
  "has_teaching_courses",
  "campuses",
  "affiliation",
] as const;

export const CONTEXT_COLUMNS = [
  "about",
  "description",
  "facilities",
  "accreditations",
  "courses",
] as const;

export const CONTACTS_COLUMNS = ["personal_contacts"] as const;

export const PROFILE_COLUMNS = [
  ...BASIC_INFO_COLUMNS,
  ...PROFILE_META_COLUMNS,
  ...CONTEXT_COLUMNS,
  ...CONTACTS_COLUMNS,
] as const;

export type ProfileColumn = (typeof PROFILE_COLUMNS)[number];

export const FORBIDDEN_PAYLOAD_KEYS = new Set([
  "short_name",
  "registration_number",
  "registration_status",
  "registration_date",
  "licence_expiry",
  "kuccps_id",
  "kuccps_code",
  "parent_ministry",
  "departments",
  "physical_address",
  "three_operator_quorum",
  "operators",
]);

export const VALID_REGIONS = new Set([
  "Central",
  "Coast",
  "Eastern",
  "Nairobi",
  "North Eastern",
  "Nyanza",
  "Rift Valley",
  "Western",
]);

const PLUS_CODE_RE =
  /\b[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,4}\b/i;
const DIRTY_TOWN_RE =
  /\b(?:p\.?\s*o\.?\s*box|road|rd\.?|street|st\.?|avenue|ave\.?|highway|hwy|lane|junction|building|plaza|floor|along|off)\b/i;

const REGISTER_MIRROR_HOSTS = new Set([
  "angazetu.com",
  "elimunews.co.ke",
  "educationnewshub.co.ke",
  "newsblaze.co.ke",
  "schoolandcollegelistings.com",
  "education.co.ke",
  "teacher.co.ke",
  "wasomi.co.ke",
  "yibuka.com",
  "tveta.go.ke",
  "cue.or.ke",
  "kuccps.net",
  "students.kuccps.ac.ke",
]);

const SOCIAL_HOSTS = new Set([
  "facebook.com",
  "fb.com",
  "m.facebook.com",
  "web.facebook.com",
  "mbasic.facebook.com",
  "instagram.com",
  "linkedin.com",
  "twitter.com",
  "x.com",
  "youtube.com",
  "tiktok.com",
]);

const LEGACY_COURSE_LEVEL_MAP: Record<string, string> = {
  craft: "Certificate",
  "grade test": "Artisan",
  "trade test": "Artisan",
  "level 3": "Artisan",
  "level 4": "Certificate",
  "level 5": "Diploma",
  "level 6": "Higher Diploma",
};

export function parseLockedFields(row: Record<string, unknown> | null | undefined): string[] {
  if (!row) return [];
  const raw = row.locked_fields;
  if (Array.isArray(raw)) {
    return Array.from(
      new Set(
        raw
          .map((v) => String(v ?? "").trim())
          .filter(Boolean)
      )
    );
  }
  if (typeof raw === "string") {
    const t = raw.trim();
    if (!t || t === "{}" || t === "[]") return [];
    if (t.startsWith("[")) {
      try {
        const parsed = JSON.parse(t);
        if (Array.isArray(parsed)) {
          return Array.from(new Set(parsed.map((v) => String(v ?? "").trim()).filter(Boolean)));
        }
      } catch {
        // fall through
      }
    }
    if (t.startsWith("{") && t.endsWith("}")) {
      return Array.from(
        new Set(
          t
            .slice(1, -1)
            .split(",")
            .map((s) => s.replace(/^"|"$/g, "").trim())
            .filter(Boolean)
        )
      );
    }
  }
  return [];
}

export function parseColumnState(
  row: Record<string, unknown> | null | undefined
): Record<string, Record<string, unknown>> {
  if (!row) return {};
  const raw = row.column_state_jsonb;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return { ...(raw as Record<string, Record<string, unknown>>) };
  }
  if (typeof raw === "string" && raw.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, Record<string, unknown>>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export function filterUnlockedUpdates(
  canonicalRow: Record<string, unknown>,
  updates: Record<string, unknown>,
  allowedColumns?: readonly string[]
): {
  allowed: Record<string, unknown>;
  skippedLocked: string[];
} {
  const lockedSet = new Set(parseLockedFields(canonicalRow));
  const colSet = allowedColumns ? new Set(allowedColumns) : null;
  const allowed: Record<string, unknown> = {};
  const skippedLocked: string[] = [];

  for (const [k, v] of Object.entries(updates)) {
    if (colSet && !colSet.has(k)) continue;
    if (lockedSet.has(k)) {
      skippedLocked.push(k);
      continue;
    }
    allowed[k] = v;
  }

  return { allowed, skippedLocked };
}

export function mergeVerifiedFieldsPreservingLocked(
  existingVerified: unknown,
  nextVerdicts: Record<string, unknown>,
  lockedFields: string[]
): Record<string, unknown> {
  let prev: Record<string, unknown> = {};
  if (existingVerified && typeof existingVerified === "object" && !Array.isArray(existingVerified)) {
    prev = { ...(existingVerified as Record<string, unknown>) };
  } else if (typeof existingVerified === "string" && existingVerified.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(existingVerified);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        prev = { ...(parsed as Record<string, unknown>) };
      }
    } catch {
      prev = {};
    }
  }

  const lockedSet = new Set(lockedFields);
  const merged: Record<string, unknown> = { ...prev };
  for (const [col, verdict] of Object.entries(nextVerdicts)) {
    if (lockedSet.has(col) && prev[col] !== undefined) {
      continue;
    }
    merged[col] = verdict;
  }
  return merged;
}

export function stripLockedFromTargetFields(
  targetFields: string[],
  lockedFields: string[]
): string[] {
  const lockedSet = new Set(lockedFields.map((f) => f.toLowerCase()));
  return targetFields.filter((f) => !lockedSet.has(f.toLowerCase()));
}

export function isValidKenyaCoords(lat: unknown, lng: unknown): boolean {
  const la = typeof lat === "number" ? lat : Number(lat);
  const ln = typeof lng === "number" ? lng : Number(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return false;
  if (la === 0 && ln === 0) return false;
  return la >= -4.85 && la <= 5.25 && ln >= 33.85 && ln <= 42.0;
}

export function isValidMapsUrl(url: unknown): boolean {
  const s = String(url ?? "").trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && u.protocol !== "http:") return false;
    const h = u.hostname.toLowerCase();
    return (
      h === "maps.app.goo.gl" ||
      h === "goo.gl" ||
      h === "maps.google.com" ||
      h.endsWith(".google.com") && u.pathname.toLowerCase().includes("/maps") ||
      h === "google.com" && u.pathname.toLowerCase().includes("/maps")
    );
  } catch {
    return false;
  }
}

export function isValueFilled(col: string, val: unknown): boolean {
  if (val === null || val === undefined) return false;
  if (col === "geo") {
    let obj: Record<string, unknown> | null = null;
    if (typeof val === "object" && !Array.isArray(val)) {
      obj = val as Record<string, unknown>;
    } else if (typeof val === "string" && val.trim().startsWith("{")) {
      try {
        obj = JSON.parse(val) as Record<string, unknown>;
      } catch {
        obj = null;
      }
    }
    if (!obj) return false;
    const lat = obj.lat ?? obj.latitude;
    const lng = obj.lng ?? obj.longitude;
    return Boolean(
      (typeof obj.maps_url === "string" && obj.maps_url.trim()) ||
        (typeof obj.place_id === "string" && obj.place_id.trim()) ||
        isValidKenyaCoords(lat, lng)
    );
  }
  if (typeof val === "string") {
    const s = val.trim().toLowerCase();
    if (!s || s === "null" || s === "none" || s === "unknown" || s === "n/a" || s === "-") {
      return false;
    }
    return true;
  }
  if (Array.isArray(val)) {
    if (val.length === 0) return false;
    if (col === "has_elearning" || col === "has_distance_learning") {
      return val.length >= 1 && Boolean(String(val[0] ?? "").trim());
    }
    return true;
  }
  if (typeof val === "object") {
    return Object.keys(val as Record<string, unknown>).length > 0;
  }
  return true;
}

export function normalizeSourceHost(url: unknown): string {
  const s = String(url ?? "").trim();
  if (!s) return "";
  try {
    const parsed = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    return parsed.hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

export function normalizeKenyanPhone(phone: unknown): string {
  const raw = String(phone ?? "").trim();
  if (!raw || raw.includes("*")) return raw;
  const parts = raw
    .split(/[,;/]+/)
    .map((p) => p.trim())
    .filter(Boolean);
  const normalized = parts.map((p) => {
    const digits = p.replace(/\D/g, "");
    if (digits.startsWith("254") && digits.length >= 12) {
      return `+${digits}`;
    }
    if (digits.startsWith("0") && digits.length >= 10) {
      return `+254${digits.slice(1)}`;
    }
    if (digits.length === 9 && /^[124567]/.test(digits)) {
      return `+254${digits}`;
    }
    return p;
  });
  return normalized.join(", ");
}

export function collapseMirrorOperators(params: {
  sourceUrls: string[];
  websiteHost?: string;
  ownershipByUrl?: Record<string, string>;
}): {
  operatorCount: number;
  operators: string[];
  collapsedNotes: string[];
} {
  const operators = new Set<string>();
  const collapsedNotes: string[] = [];
  const cleanWebHost = normalizeSourceHost(params.websiteHost || "");

  for (const rawUrl of params.sourceUrls) {
    const host = normalizeSourceHost(rawUrl);
    if (!host) continue;

    const ownershipHint = params.ownershipByUrl?.[rawUrl]?.toLowerCase();
    const isSocial =
      SOCIAL_HOSTS.has(host) ||
      Array.from(SOCIAL_HOSTS).some((sh) => host.endsWith("." + sh));

    if (
      ownershipHint === "self" ||
      (cleanWebHost &&
        (host === cleanWebHost ||
          host.endsWith("." + cleanWebHost) ||
          cleanWebHost.endsWith("." + host))) ||
      (isSocial && ownershipHint !== "third_party")
    ) {
      operators.add("SELF");
      collapsedNotes.push(`${host} -> SELF`);
      continue;
    }

    if (
      REGISTER_MIRROR_HOSTS.has(host) ||
      Array.from(REGISTER_MIRROR_HOSTS).some((rh) => host.endsWith("." + rh))
    ) {
      operators.add("REGULATOR_CORPUS");
      collapsedNotes.push(`${host} -> REGULATOR_CORPUS`);
      continue;
    }

    operators.add(host);
  }

  return {
    operatorCount: operators.size,
    operators: Array.from(operators).sort(),
    collapsedNotes,
  };
}

export function flatten4RootToColumns(
  payload: Record<string, unknown>
): {
  columns: Record<string, unknown>;
  sourcesByColumn: Record<string, string[]>;
} {
  const columns: Record<string, unknown> = {};
  const sourcesByColumn: Record<string, string[]> = {};

  const basic = (payload.basic_info ?? {}) as Record<string, unknown>;
  const prof = (payload.institution_profile ?? {}) as Record<string, unknown>;
  const ctx = (payload.context ?? {}) as Record<string, unknown>;

  const copyScalar = (src: Record<string, unknown>, key: string) => {
    if (key in src && src[key] !== undefined) {
      columns[key] = src[key];
    }
  };

  for (const k of ["website", "email", "phone", "logo_url"]) {
    copyScalar(basic, k);
  }
  if (typeof columns.phone === "string") {
    columns.phone = normalizeKenyanPhone(columns.phone);
  }

  const loc = basic.location;
  if (loc && typeof loc === "object" && !Array.isArray(loc)) {
    const locObj = loc as Record<string, unknown>;
    for (const lk of ["location", "town", "county", "region"]) {
      if (lk in locObj && locObj[lk] !== undefined) {
        columns[lk] = locObj[lk];
      }
    }
  }

  for (const k of PROFILE_META_COLUMNS) {
    copyScalar(prof, k);
  }
  for (const k of CONTEXT_COLUMNS) {
    copyScalar(ctx, k);
  }
  if ("personal_contacts" in payload) {
    columns.personal_contacts = payload.personal_contacts;
  }

  if (Array.isArray(columns.courses)) {
    columns.courses = columns.courses.map((item) => {
      if (!item || typeof item !== "object") return item;
      const c = { ...(item as Record<string, unknown>) };
      if (typeof c.level === "string") {
        const mapped = LEGACY_COURSE_LEVEL_MAP[c.level.trim().toLowerCase()];
        if (mapped) c.level = mapped;
      }
      if (typeof c.exam_body === "string") {
        if (/university|senate|internal/i.test(c.exam_body) && !/knec|kasneb|nita|cdacc/i.test(c.exam_body)) {
          c.exam_body = "internal";
        }
      }
      return c;
    });
  }

  const collectSectionSources = (sec: unknown) => {
    if (!sec || typeof sec !== "object") return;
    const rawSources = (sec as Record<string, unknown>).sources;
    if (!rawSources || typeof rawSources !== "object" || Array.isArray(rawSources)) {
      return;
    }
    for (const [k, urls] of Object.entries(rawSources as Record<string, unknown>)) {
      const arr = Array.isArray(urls) ? urls : [urls];
      const validUrls = arr
        .map((u) => String(u ?? "").trim())
        .filter((u) => /^https?:\/\//i.test(u));
      if (validUrls.length > 0) {
        const existing = sourcesByColumn[k] ?? [];
        for (const u of validUrls) {
          if (!existing.includes(u)) existing.push(u);
        }
        sourcesByColumn[k] = existing;
      }
    }
  };

  collectSectionSources(basic);
  collectSectionSources(prof);
  collectSectionSources(ctx);

  return { columns, sourcesByColumn };
}

export function validate4RootPayload(
  payload: unknown,
  options: {
    ownershipByUrl?: Record<string, string>;
    socialAttemptLog?: unknown;
  } = {}
): {
  isValid: boolean;
  errors: string[];
  warnings: string[];
  operatorCount: number;
  operators: string[];
  quorumMet: boolean;
} {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return {
      isValid: false,
      errors: ["Payload must be a JSON object with 4 root keys."],
      warnings: [],
      operatorCount: 0,
      operators: [],
      quorumMet: false,
    };
  }

  const obj = payload as Record<string, unknown>;
  const expectedRoots = new Set([
    "basic_info",
    "institution_profile",
    "context",
    "personal_contacts",
  ]);
  const extraRoots = Object.keys(obj).filter((k) => !expectedRoots.has(k));
  if (extraRoots.length > 0) {
    errors.push(`Disallowed root keys present: ${extraRoots.join(", ")}`);
  }
  for (const reqRoot of expectedRoots) {
    if (!(reqRoot in obj)) {
      errors.push(`Missing required root key: ${reqRoot}`);
    }
  }

  // Deep scan for forbidden keys
  const scanForbidden = (node: unknown, pathPrefix: string) => {
    if (Array.isArray(node)) {
      node.forEach((it, idx) => scanForbidden(it, `${pathPrefix}[${idx}]`));
      return;
    }
    if (!node || typeof node !== "object") return;
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (FORBIDDEN_PAYLOAD_KEYS.has(k)) {
        errors.push(`Forbidden key '${k}' at ${pathPrefix || "root"}`);
      }
      scanForbidden(v, pathPrefix ? `${pathPrefix}.${k}` : k);
    }
  };
  scanForbidden(obj, "");

  const { columns, sourcesByColumn } = flatten4RootToColumns(obj);

  if (typeof columns.phone === "string" && columns.phone.includes("*")) {
    errors.push("Phone contains masked digits ('****') which is forbidden.");
  }
  if (typeof columns.location === "string" && PLUS_CODE_RE.test(columns.location)) {
    errors.push("location must not contain raw Google Plus Codes.");
  }
  if (
    typeof columns.location === "string" &&
    typeof columns.county === "string" &&
    columns.location.trim().toLowerCase() === columns.county.trim().toLowerCase()
  ) {
    errors.push("location must not duplicate county.");
  }
  if (typeof columns.town === "string" && DIRTY_TOWN_RE.test(columns.town)) {
    warnings.push("town contains street/address tokens; keep town as locality only.");
  }
  if (
    typeof columns.region === "string" &&
    columns.region.trim() &&
    !VALID_REGIONS.has(columns.region.trim())
  ) {
    errors.push(`Invalid region '${columns.region}'.`);
  }

  for (const lmField of ["has_elearning", "has_distance_learning"] as const) {
    const val = columns[lmField];
    if (val !== undefined && val !== null) {
      if (!Array.isArray(val) || val.length < 2) {
        errors.push(`${lmField} must be a 2-element tuple [status, reasoning].`);
      } else {
        const mode = String(val[0] ?? "").toLowerCase();
        if (!["verified", "implied", "none"].includes(mode)) {
          errors.push(`${lmField}[0] must be 'verified', 'implied', or 'none'.`);
        }
        if (mode === "verified" && !/https?:\/\//i.test(String(val[1] ?? ""))) {
          warnings.push(`${lmField} is 'verified' without an explicit platform URL in reasoning.`);
        }
      }
    }
  }

  if (columns.facilities && typeof columns.facilities === "string") {
    errors.push("facilities must be an array of concise items, not a string.");
  }
  if (columns.affiliation && typeof columns.affiliation === "string") {
    errors.push("affiliation must be an array of strings or null.");
  }

  const allSourceUrls = new Set<string>();
  for (const urls of Object.values(sourcesByColumn)) {
    for (const u of urls) allSourceUrls.add(u);
  }
  if (Array.isArray(columns.personal_contacts)) {
    for (const c of columns.personal_contacts) {
      if (c && typeof c === "object" && typeof (c as Record<string, unknown>).source === "string") {
        const su = String((c as Record<string, unknown>).source);
        if (/^https?:\/\//i.test(su)) allSourceUrls.add(su);
      }
    }
  }

  const opSummary = collapseMirrorOperators({
    sourceUrls: Array.from(allSourceUrls),
    websiteHost: typeof columns.website === "string" ? columns.website : "",
    ownershipByUrl: options.ownershipByUrl,
  });

  const quorumMet = opSummary.operatorCount >= 3;
  if (!quorumMet && !options.socialAttemptLog) {
    warnings.push(
      `Only ${opSummary.operatorCount}/3 independent mirror-collapsed operators cited (${opSummary.operators.join(", ") || "none"}).`
    );
  }

  return {
    isValid: errors.length === 0,
    errors,
    warnings,
    operatorCount: opSummary.operatorCount,
    operators: opSummary.operators,
    quorumMet,
  };
}

export type SyncFieldClassification =
  | "unchanged"
  | "auto_fill"
  | "auto_upgrade"
  | "conflict"
  | "canonical_kept"
  | "locked";

export interface SyncDiffField {
  column: ProfileColumn;
  classification: SyncFieldClassification;
  canonicalValue: unknown;
  stagedValue: unknown;
  recommendedValue: unknown;
  reason: string;
  existingConflictNote?: string;
}

function normalizeComparable(val: unknown): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "string") return val.trim().toLowerCase().replace(/\s+/g, " ");
  return JSON.stringify(val);
}

function isDirtyLocation(val: unknown, countyVal: unknown): boolean {
  const s = String(val ?? "").trim();
  if (!s) return true;
  if (PLUS_CODE_RE.test(s)) return true;
  const county = String(countyVal ?? "").replace(/\s+county$/i, "").trim().toLowerCase();
  if (county && s.replace(/\s+county$/i, "").trim().toLowerCase() === county) {
    return true;
  }
  return false;
}

function isDirtyTown(val: unknown): boolean {
  const s = String(val ?? "").trim();
  if (!s) return true;
  if (PLUS_CODE_RE.test(s) || DIRTY_TOWN_RE.test(s)) return true;
  return s.split(/\s+/).length >= 5;
}

export function computeStagingDiffAndConflicts(
  canonical: Record<string, unknown>,
  staging: Record<string, unknown> | null
): {
  fields: SyncDiffField[];
  conflictCount: number;
  autoApplyCount: number;
  unchangedCount: number;
  existingDbConflicts: Array<Record<string, unknown>>;
} {
  const existingDbConflicts = Array.isArray(canonical.conflict)
    ? (canonical.conflict as Array<Record<string, unknown>>)
    : [];
  const conflictNoteMap = new Map<string, string>();
  for (const c of existingDbConflicts) {
    const col = String(c.field || c.field_path || "").split(".").pop() ?? "";
    const note = String(c.reason || c.message || c.note || JSON.stringify(c));
    if (col) conflictNoteMap.set(col, note);
  }

  const fields: SyncDiffField[] = [];
  let conflictCount = 0;
  let autoApplyCount = 0;
  let unchangedCount = 0;

  const stagedSource = staging ?? {};
  const lockedSet = new Set(parseLockedFields(canonical));

  for (const col of PROFILE_COLUMNS) {
    const canVal = canonical[col] ?? null;
    const stgVal = stagedSource[col] ?? null;
    const canFilled = isValueFilled(col, canVal);
    const stgFilled = isValueFilled(col, stgVal);
    const existingNote = conflictNoteMap.get(col);

    if (lockedSet.has(col)) {
      unchangedCount++;
      fields.push({
        column: col,
        classification: "locked",
        canonicalValue: canVal,
        stagedValue: stgVal,
        recommendedValue: canVal,
        reason: "Column is permanently locked; skipped by sync.",
      });
      continue;
    }

    if (!stgFilled) {
      if (existingNote) {
        conflictCount++;
        fields.push({
          column: col,
          classification: "conflict",
          canonicalValue: canVal,
          stagedValue: stgVal,
          recommendedValue: canVal,
          reason: "Open conflict recorded on DB row (no staged replacement).",
          existingConflictNote: existingNote,
        });
      } else {
        unchangedCount++;
        fields.push({
          column: col,
          classification: "unchanged",
          canonicalValue: canVal,
          stagedValue: stgVal,
          recommendedValue: canVal,
          reason: canFilled ? "Canonical value retained." : "Both empty.",
        });
      }
      continue;
    }

    if (!canFilled) {
      autoApplyCount++;
      fields.push({
        column: col,
        classification: "auto_fill",
        canonicalValue: canVal,
        stagedValue: stgVal,
        recommendedValue: stgVal,
        reason: "Canonical field was empty; staged research fills it.",
        existingConflictNote: existingNote,
      });
      continue;
    }

    // Both filled — check equivalence or deterministic upgrade rules
    if (col === "phone") {
      const canStr = normalizeKenyanPhone(canVal);
      const stgStr = normalizeKenyanPhone(stgVal);
      if (String(canVal ?? "").includes("*") && !stgStr.includes("*")) {
        autoApplyCount++;
        fields.push({
          column: col,
          classification: "auto_upgrade",
          canonicalValue: canVal,
          stagedValue: stgStr,
          recommendedValue: stgStr,
          reason: "Unmasked staged phone replaces masked canonical phone.",
          existingConflictNote: existingNote,
        });
        continue;
      }
      if (canStr.replace(/\D/g, "").slice(-9) === stgStr.replace(/\D/g, "").slice(-9)) {
        unchangedCount++;
        fields.push({
          column: col,
          classification: "unchanged",
          canonicalValue: canVal,
          stagedValue: stgVal,
          recommendedValue: canVal,
          reason: "Kenyan phone number matches canonical.",
        });
        continue;
      }
    }

    if (col === "location" && isDirtyLocation(canVal, canonical.county) && !isDirtyLocation(stgVal, stgVal)) {
      autoApplyCount++;
      fields.push({
        column: col,
        classification: "auto_upgrade",
        canonicalValue: canVal,
        stagedValue: stgVal,
        recommendedValue: stgVal,
        reason: "Clean staged street address replaces Plus Code / county-collision location.",
        existingConflictNote: existingNote,
      });
      continue;
    }

    if (col === "town" && isDirtyTown(canVal) && !isDirtyTown(stgVal)) {
      autoApplyCount++;
      fields.push({
        column: col,
        classification: "auto_upgrade",
        canonicalValue: canVal,
        stagedValue: stgVal,
        recommendedValue: stgVal,
        reason: "Clean staged town name replaces dirty/address town string.",
        existingConflictNote: existingNote,
      });
      continue;
    }

    if (col === "has_elearning" || col === "has_distance_learning") {
      const rank: Record<string, number> = { none: 1, implied: 2, verified: 3 };
      const cStatus = Array.isArray(canVal) ? String(canVal[0] ?? "").toLowerCase() : "none";
      const sStatus = Array.isArray(stgVal) ? String(stgVal[0] ?? "").toLowerCase() : "none";
      if ((rank[sStatus] ?? 0) > (rank[cStatus] ?? 0)) {
        autoApplyCount++;
        fields.push({
          column: col,
          classification: "auto_upgrade",
          canonicalValue: canVal,
          stagedValue: stgVal,
          recommendedValue: stgVal,
          reason: `Upgrades learning mode status from '${cStatus}' to '${sStatus}'.`,
          existingConflictNote: existingNote,
        });
        continue;
      }
      if (cStatus === sStatus) {
        unchangedCount++;
        fields.push({
          column: col,
          classification: "unchanged",
          canonicalValue: canVal,
          stagedValue: stgVal,
          recommendedValue: canVal,
          reason: `Learning mode status '${cStatus}' matches.`,
        });
        continue;
      }
    }

    if (col === "courses" && Array.isArray(canVal) && Array.isArray(stgVal)) {
      if (stgVal.length > canVal.length) {
        // Additive merge preserving all canonical courses
        const merged = [...canVal];
        const existingNames = new Set(
          canVal.map((c) =>
            String((c as Record<string, unknown>)?.name ?? "")
              .trim()
              .toLowerCase()
          )
        );
        for (const item of stgVal) {
          const nm = String((item as Record<string, unknown>)?.name ?? "")
            .trim()
            .toLowerCase();
          if (nm && !existingNames.has(nm)) {
            merged.push(item);
            existingNames.add(nm);
          }
        }
        if (merged.length > canVal.length) {
          autoApplyCount++;
          fields.push({
            column: col,
            classification: "auto_upgrade",
            canonicalValue: canVal,
            stagedValue: stgVal,
            recommendedValue: merged,
            reason: `Merges ${merged.length - canVal.length} newly discovered courses without dropping stored rows.`,
            existingConflictNote: existingNote,
          });
          continue;
        }
      }
    }

    if (normalizeComparable(canVal) === normalizeComparable(stgVal) && !existingNote) {
      unchangedCount++;
      fields.push({
        column: col,
        classification: "unchanged",
        canonicalValue: canVal,
        stagedValue: stgVal,
        recommendedValue: canVal,
        reason: "Staged value matches canonical value.",
      });
      continue;
    }

    conflictCount++;
    fields.push({
      column: col,
      classification: "conflict",
      canonicalValue: canVal,
      stagedValue: stgVal,
      recommendedValue: stgVal,
      reason:
        existingNote ||
        "Canonical and staged values differ; human decision required.",
      existingConflictNote: existingNote,
    });
  }

  return {
    fields,
    conflictCount,
    autoApplyCount,
    unchangedCount,
    existingDbConflicts,
  };
}

function searchCorpusJsonl(instName: string): {
  corpusLoaded: boolean;
  matches: Array<{ file: string; record: Record<string, unknown> }>;
} {
  const dirs = getCorpusDirectories();
  if (dirs.length === 0) {
    return { corpusLoaded: false, matches: [] };
  }

  const normNeedle = instName
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const tokens = normNeedle.split(" ").filter((t) => t.length >= 3);
  if (tokens.length === 0) return { corpusLoaded: true, matches: [] };

  const matches: Array<{ file: string; record: Record<string, unknown> }> = [];
  for (const dir of dirs) {
    let files: string[] = [];
    try {
      files = fs.readdirSync(dir).filter((f) => f.endsWith(".jsonl"));
    } catch {
      continue;
    }
    for (const file of files) {
      const full = path.join(dir, file);
      try {
        const text = fs.readFileSync(full, "utf8");
        for (const line of text.split("\n")) {
          if (!line.trim()) continue;
          const lower = line.toLowerCase();
          if (tokens.every((t) => lower.includes(t))) {
            try {
              matches.push({ file, record: JSON.parse(line) as Record<string, unknown> });
              if (matches.length >= 12) {
                return { corpusLoaded: true, matches };
              }
            } catch {
              // Skip malformed line
            }
          }
        }
      } catch {
        // Ignore unreadable corpus file
      }
    }
  }
  return { corpusLoaded: true, matches };
}

export function evaluateDeterministicVerification(
  institution: Record<string, unknown>
): {
  institutionId: string;
  dossierPresent: boolean;
  corpusLoaded: boolean;
  corpusMatchesCount: number;
  operatorCount: number;
  operators: string[];
  quorumOk: boolean;
  confirmedFields: string[];
  unverifiedFields: string[];
  contradictedFields: string[];
  fieldVerdicts: Record<
    string,
    { status: "confirmed" | "unverified" | "contradicted"; rationale: string; sourceUrl?: string }
  >;
  recommendedVerificationStatus: "verified" | "flagged";
} {
  const instId = String(institution.id ?? "");
  const instName = String(institution.name ?? "");
  const dossier = readInstitutionDossier(instId);
  const corpusResult = searchCorpusJsonl(instName);

  const facts = (dossier?.extracted_facts ?? {}) as Record<string, unknown>;
  const dossierPhones = Array.isArray(facts.phones) ? (facts.phones as unknown[]) : [];
  const dossierEmails = Array.isArray(facts.emails) ? (facts.emails as unknown[]) : [];
  const dossierSocials = Array.isArray(facts.social_links)
    ? (facts.social_links as Array<Record<string, unknown>>)
    : [];
  const cachedIndex = Array.isArray(dossier?.cached_files_index)
    ? (dossier!.cached_files_index as Array<Record<string, unknown>>)
    : [];
  const placesGeo = (facts.places_geo ?? null) as Record<string, unknown> | null;

  const combinedCorpusText = JSON.stringify({
    dossierCorpus: facts.corpus ?? null,
    localCorpus: corpusResult.matches,
  }).toLowerCase();

  const cachedBlob = cachedIndex
    .map((c) => `${c.url ?? ""} ${c.excerpt ?? ""}`)
    .join("\n")
    .toLowerCase();

  const allEvidenceUrls = new Set<string>();
  for (const c of cachedIndex) {
    if (typeof c.url === "string" && /^https?:\/\//i.test(c.url)) {
      allEvidenceUrls.add(c.url);
    }
  }
  if (typeof placesGeo?.maps_url === "string") {
    allEvidenceUrls.add(placesGeo.maps_url);
  }
  if (typeof institution.sources === "object" && institution.sources !== null) {
    for (const v of Object.values(institution.sources as Record<string, unknown>)) {
      const arr = Array.isArray(v) ? v : [v];
      for (const u of arr) {
        if (typeof u === "string" && /^https?:\/\//i.test(u)) {
          allEvidenceUrls.add(u);
        }
      }
    }
  }

  const opSummary = collapseMirrorOperators({
    sourceUrls: Array.from(allEvidenceUrls),
    websiteHost: String(institution.website ?? ""),
  });

  const fieldVerdicts: Record<
    string,
    { status: "confirmed" | "unverified" | "contradicted"; rationale: string; sourceUrl?: string }
  > = {};
  const confirmedFields: string[] = [];
  const unverifiedFields: string[] = [];
  const contradictedFields: string[] = [];

  const lockedSet = new Set(parseLockedFields(institution));
  let existingVerified: Record<string, Record<string, unknown>> = {};
  if (
    institution.verified_fields_jsonb &&
    typeof institution.verified_fields_jsonb === "object" &&
    !Array.isArray(institution.verified_fields_jsonb)
  ) {
    existingVerified = institution.verified_fields_jsonb as Record<
      string,
      Record<string, unknown>
    >;
  }

  for (const col of PROFILE_COLUMNS) {
    if (lockedSet.has(col)) {
      const prior = existingVerified[col];
      fieldVerdicts[col] = {
        status: "confirmed",
        rationale:
          typeof prior?.rationale === "string" && prior.rationale.trim()
            ? `${prior.rationale} (Locked)`
            : "Preserved: column is permanently locked.",
        ...(typeof prior?.source_url === "string"
          ? { sourceUrl: prior.source_url }
          : {}),
      };
      confirmedFields.push(col);
      continue;
    }

    const val = institution[col];
    if (!isValueFilled(col, val)) {
      fieldVerdicts[col] = {
        status: "unverified",
        rationale: "Field is empty or null in canonical record.",
      };
      unverifiedFields.push(col);
      continue;
    }

    if (col === "geo") {
      const geoObj =
        typeof val === "object" && val !== null
          ? (val as Record<string, unknown>)
          : {};
      const mapsUrl = String(geoObj.maps_url ?? "").trim();
      const lat = geoObj.lat ?? geoObj.latitude;
      const lng = geoObj.lng ?? geoObj.longitude;
      if (isValidMapsUrl(mapsUrl) && isValidKenyaCoords(lat, lng)) {
        fieldVerdicts[col] = {
          status: "confirmed",
          rationale: "Valid Google Maps URL and Kenya-bounded coordinates present.",
          sourceUrl: mapsUrl,
        };
        confirmedFields.push(col);
      } else if (isValidMapsUrl(mapsUrl) || isValidKenyaCoords(lat, lng)) {
        fieldVerdicts[col] = {
          status: "unverified",
          rationale: "Partial geo record (missing either Google Maps URI or Kenya-bounded coordinates).",
          ...(mapsUrl ? { sourceUrl: mapsUrl } : {}),
        };
        unverifiedFields.push(col);
      } else {
        fieldVerdicts[col] = {
          status: "contradicted",
          rationale: "Geo payload has invalid coordinates or non-Maps URL.",
        };
        contradictedFields.push(col);
      }
      continue;
    }

    if (col === "website") {
      const host = normalizeSourceHost(val);
      const inCached = Boolean(host && cachedBlob.includes(host));
      const inSocials = dossierSocials.some((s) =>
        String(s.url ?? "").toLowerCase().includes(host)
      );
      if (inCached || inSocials) {
        fieldVerdicts[col] = {
          status: "confirmed",
          rationale: `Website host '${host}' corroborated in cached dossier evidence.`,
          sourceUrl: String(val),
        };
        confirmedFields.push(col);
      } else {
        fieldVerdicts[col] = {
          status: "unverified",
          rationale: `Website '${String(val)}' has no matching cached evidence excerpt in dossier.`,
        };
        unverifiedFields.push(col);
      }
      continue;
    }

    if (col === "email") {
      const em = String(val).trim().toLowerCase();
      const found =
        dossierEmails.some((e) => JSON.stringify(e).toLowerCase().includes(em)) ||
        cachedBlob.includes(em) ||
        combinedCorpusText.includes(em);
      if (found) {
        fieldVerdicts[col] = {
          status: "confirmed",
          rationale: `Email '${em}' matched verbatim in dossier/corpus evidence.`,
        };
        confirmedFields.push(col);
      } else {
        fieldVerdicts[col] = {
          status: "unverified",
          rationale: `Email '${em}' not found in dossier or corpus extracts.`,
        };
        unverifiedFields.push(col);
      }
      continue;
    }

    if (col === "phone") {
      const rawPhone = String(val);
      if (rawPhone.includes("*")) {
        fieldVerdicts[col] = {
          status: "contradicted",
          rationale: "Phone contains masked digits ('****') and violates schema.",
        };
        contradictedFields.push(col);
        continue;
      }
      const tail9 = rawPhone.replace(/\D/g, "").slice(-9);
      const found =
        tail9.length === 9 &&
        (JSON.stringify(dossierPhones).replace(/\D/g, "").includes(tail9) ||
          cachedBlob.replace(/\D/g, "").includes(tail9) ||
          combinedCorpusText.replace(/\D/g, "").includes(tail9));
      if (found) {
        fieldVerdicts[col] = {
          status: "confirmed",
          rationale: `Phone tail digits '${tail9}' matched in dossier/corpus.`,
        };
        confirmedFields.push(col);
      } else {
        fieldVerdicts[col] = {
          status: "unverified",
          rationale: "Phone number not found in unpacked dossier or corpus.",
        };
        unverifiedFields.push(col);
      }
      continue;
    }

    if (col === "location") {
      const locStr = String(val);
      if (PLUS_CODE_RE.test(locStr)) {
        fieldVerdicts[col] = {
          status: "contradicted",
          rationale: "Location contains raw Google Plus Code.",
        };
        contradictedFields.push(col);
        continue;
      }
      if (isDirtyLocation(locStr, institution.county)) {
        fieldVerdicts[col] = {
          status: "contradicted",
          rationale: "Location duplicates county name instead of providing a street/locality.",
        };
        contradictedFields.push(col);
        continue;
      }
    }

    const needle = String(val).trim().toLowerCase().slice(0, 40);
    if (
      (needle && cachedBlob.includes(needle)) ||
      (needle && combinedCorpusText.includes(needle)) ||
      (placesGeo && needle && JSON.stringify(placesGeo).toLowerCase().includes(needle))
    ) {
      fieldVerdicts[col] = {
        status: "confirmed",
        rationale: "Corroborated in unpacked dossier/corpus evidence.",
      };
      confirmedFields.push(col);
    } else {
      fieldVerdicts[col] = {
        status: "unverified",
        rationale: "Not directly matched in deterministic dossier/corpus text.",
      };
      unverifiedFields.push(col);
    }
  }

  const quorumOk = opSummary.operatorCount >= 3;
  const recommendedVerificationStatus =
    contradictedFields.length === 0 &&
    unverifiedFields.length === 0 &&
    quorumOk
      ? "verified"
      : "flagged";

  return {
    institutionId: instId,
    dossierPresent: Boolean(dossier),
    corpusLoaded: corpusResult.corpusLoaded,
    corpusMatchesCount: corpusResult.matches.length,
    operatorCount: opSummary.operatorCount,
    operators: opSummary.operators,
    quorumOk,
    confirmedFields,
    unverifiedFields,
    contradictedFields,
    fieldVerdicts,
    recommendedVerificationStatus,
  };
}
