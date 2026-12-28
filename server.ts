import express from "express";
import path from "path";
import crypto from "crypto";
import "dotenv/config";
import { createServer as createViteServer } from "vite";
import { initializeApp, getApps, getApp } from "firebase/app";
import { getFirestore, doc, getDoc, setDoc, updateDoc, collection, getDocs, query, orderBy, limit } from "firebase/firestore";
import defaultFirebaseConfig from "./firebase-applet-config.json" assert { type: "json" };
import { sendOrderEmails, getOrCreateSpreadsheet, appendOrderToSheet, createCalendarEvent } from "./src/google-api.ts";
import { resolveCatalogItem, ResolvedCatalogItem } from "./src/menu-catalog.ts";

/**
 * Initialize Firebase on the server-side using the same applet configuration
 * (with optional env overrides for external deployments such as Hostinger).
 */
const firebaseConfig = {
  ...defaultFirebaseConfig,
  apiKey: process.env.VITE_FIREBASE_API_KEY || process.env.FIREBASE_API_KEY || defaultFirebaseConfig.apiKey,
  authDomain: process.env.VITE_FIREBASE_AUTH_DOMAIN || process.env.FIREBASE_AUTH_DOMAIN || defaultFirebaseConfig.authDomain,
  projectId: process.env.VITE_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID || defaultFirebaseConfig.projectId,
  storageBucket: process.env.VITE_FIREBASE_STORAGE_BUCKET || process.env.FIREBASE_STORAGE_BUCKET || defaultFirebaseConfig.storageBucket,
  messagingSenderId: process.env.VITE_FIREBASE_MESSAGING_SENDER_ID || process.env.FIREBASE_MESSAGING_SENDER_ID || defaultFirebaseConfig.messagingSenderId,
  appId: process.env.VITE_FIREBASE_APP_ID || process.env.FIREBASE_APP_ID || defaultFirebaseConfig.appId,
};

const firebaseApp = getApps().length === 0 ? initializeApp(firebaseConfig) : getApp();
const db = getFirestore(firebaseApp);

// Session signing key (uses env secret when provided, or strong ephemeral 32-byte key)
const SESSION_SIGNING_KEY = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
const ADMIN_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function timingSafeStringEqual(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function hashPasswordScrypt(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

function verifyPasswordScrypt(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, expectedHex] = parts;
  const derived = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function signAdminToken(): string {
  const payload = Buffer.from(
    JSON.stringify({
      role: "admin",
      iat: Date.now(),
      exp: Date.now() + ADMIN_SESSION_TTL_MS,
      jti: crypto.randomBytes(8).toString("hex"),
    })
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", SESSION_SIGNING_KEY)
    .update(payload)
    .digest("base64url");
  return `${payload}.${sig}`;
}

function verifyAdminToken(token: string): boolean {
  if (!token || typeof token !== "string") return false;
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [payload, sig] = parts;
  const expectedSig = crypto
    .createHmac("sha256", SESSION_SIGNING_KEY)
    .update(payload)
    .digest("base64url");
  if (!timingSafeStringEqual(sig, expectedSig)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return parsed?.role === "admin" && typeof parsed?.exp === "number" && Date.now() < parsed.exp;
  } catch {
    return false;
  }
}

function parseAndValidateAppsScriptUrl(rawUrl: string | undefined): { valid: boolean; url?: string; error?: string } {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) {
    return { valid: false, error: "APPS_SCRIPT_WEBHOOK_URL is not configured." };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: "APPS_SCRIPT_WEBHOOK_URL is not a valid URL." };
  }
  if (parsed.protocol !== "https:") {
    return { valid: false, error: "APPS_SCRIPT_WEBHOOK_URL must use HTTPS." };
  }
  const allowedHosts = new Set(["script.google.com", "script.googleusercontent.com"]);
  if (!allowedHosts.has(parsed.hostname.toLowerCase())) {
    return { valid: false, error: "APPS_SCRIPT_WEBHOOK_URL must point to script.google.com." };
  }
  if (!parsed.pathname.startsWith("/macros/s/")) {
    return { valid: false, error: "APPS_SCRIPT_WEBHOOK_URL must be a deployed Google Apps Script Web App (/macros/s/.../exec)." };
  }
  return { valid: true, url: parsed.toString() };
}

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  // Disable framework fingerprinting and apply safe, iframe-compatible security headers
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "geolocation=(), microphone=(), camera=()");
    next();
  });

  // Trust first reverse-proxy hop (Hostinger / Cloud Run / Nginx) so req.ip reflects the real client IP
  app.set("trust proxy", 1);

  // Support parsing JSON body requests (order submissions and admin settings)
  app.use(express.json({ limit: "1mb" }));

  // Bounded sliding-window rate limiter (prevents spam, quota exhaustion, and brute-force guessing)
  interface RateBucket {
    timestamps: number[];
    lockedUntil: number;
  }

  function createRateLimiter(options: {
    windowMs: number;
    maxAttempts: number;
    lockoutMs?: number;
    maxKeys?: number;
  }) {
    const { windowMs, maxAttempts, lockoutMs = windowMs, maxKeys = 10_000 } = options;
    const buckets = new Map<string, RateBucket>();

    function pruneStale(now: number) {
      if (buckets.size <= maxKeys) return;
      for (const [k, b] of buckets.entries()) {
        const recent = b.timestamps.filter((t) => now - t < windowMs);
        if (recent.length === 0 && b.lockedUntil <= now) {
          buckets.delete(k);
        }
      }
      // Hard cap safety net if map is still oversized
      while (buckets.size > maxKeys) {
        const oldestKey = buckets.keys().next().value;
        if (oldestKey === undefined) break;
        buckets.delete(oldestKey);
      }
    }

    return {
      check(key: string): { allowed: boolean; retryAfterSec: number; remaining: number } {
        const now = Date.now();
        const bucket = buckets.get(key);
        if (!bucket) {
          return { allowed: true, retryAfterSec: 0, remaining: maxAttempts };
        }
        if (bucket.lockedUntil > now) {
          return {
            allowed: false,
            retryAfterSec: Math.max(1, Math.ceil((bucket.lockedUntil - now) / 1000)),
            remaining: 0,
          };
        }
        bucket.timestamps = bucket.timestamps.filter((t) => now - t < windowMs);
        if (bucket.timestamps.length >= maxAttempts) {
          const oldest = bucket.timestamps[0];
          const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
          return { allowed: false, retryAfterSec, remaining: 0 };
        }
        return {
          allowed: true,
          retryAfterSec: 0,
          remaining: Math.max(0, maxAttempts - bucket.timestamps.length),
        };
      },
      record(key: string): { locked: boolean; retryAfterSec: number; attempts: number } {
        const now = Date.now();
        pruneStale(now);
        const bucket = buckets.get(key) || { timestamps: [], lockedUntil: 0 };
        bucket.timestamps = bucket.timestamps.filter((t) => now - t < windowMs);
        bucket.timestamps.push(now);
        let locked = false;
        let retryAfterSec = 0;
        if (bucket.timestamps.length >= maxAttempts) {
          bucket.lockedUntil = now + lockoutMs;
          locked = true;
          retryAfterSec = Math.max(1, Math.ceil(lockoutMs / 1000));
        }
        buckets.set(key, bucket);
        return { locked, retryAfterSec, attempts: bucket.timestamps.length };
      },
      reset(key: string) {
        buckets.delete(key);
      },
    };
  }

  function getClientIp(req: express.Request): string {
    const ip = req.ip || req.socket?.remoteAddress || "unknown";
    return String(ip).trim().slice(0, 80);
  }

  // Protection #1: Order submission limits (5/15min per IP + daily global cap to protect free Gmail quota)
  const parsedDailyCap = Number.parseInt(process.env.MAX_DAILY_ORDERS || "45", 10);
  const maxDailyOrders = Number.isFinite(parsedDailyCap)
    ? Math.min(5000, Math.max(1, parsedDailyCap))
    : 45;
  const orderIpLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxAttempts: 5,
    lockoutMs: 15 * 60 * 1000,
  });
  const orderDailyGlobalLimiter = createRateLimiter({
    windowMs: 24 * 60 * 60 * 1000,
    maxAttempts: maxDailyOrders,
    lockoutMs: 60 * 60 * 1000,
    maxKeys: 10,
  });

  // Protection #2: Admin login & first-run setup brute-force protection (5 failed attempts -> 15-min lockout)
  const adminLoginLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    maxAttempts: 5,
    lockoutMs: 15 * 60 * 1000,
  });

  // In-memory fallback stores if Firestore is not provisioned
  let memSettings: {
    accessToken: string | null;
    email: string | null;
    expiresAt: number | null;
    spreadsheetId: string | null;
    webhookAccount: string | null;
    webhookLastCheckedAt: number | null;
    remainingDailyEmails: number | null;
  } = {
    accessToken: null,
    email: null,
    expiresAt: null,
    spreadsheetId: null,
    webhookAccount: null,
    webhookLastCheckedAt: null,
    remainingDailyEmails: null,
  };
  let memAdminPasswordHash: string | null = null;
  const memOrders: any[] = [];

  // Circuit-breaker for Firestore when unprovisioned/unreachable in Node.js:
  // Firebase Web SDK's setDoc/updateDoc queue offline writes indefinitely without rejecting.
  let firestoreOfflineUntil = 0;
  let firestoreCheckedAt = 0;

  function stripUndefined<T>(obj: T): T {
    return JSON.parse(JSON.stringify(obj));
  }

  async function runFirestoreOp<T>(op: () => Promise<T>, timeoutMs = 1500, isWrite = false): Promise<T> {
    if (Date.now() < firestoreOfflineUntil) {
      throw new Error("Firestore temporarily bypassed (offline)");
    }

    // Before queuing any write, verify Firestore is reachable via a read so the SDK doesn't
    // open an endless background Write retry stream if the database isn't provisioned.
    if (isWrite && Date.now() - firestoreCheckedAt > 60_000) {
      await runFirestoreOp(() => getDoc(doc(db, "settings", "google_workspace")), timeoutMs, false);
      firestoreCheckedAt = Date.now();
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const result = await Promise.race([
        op(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("Firestore operation timed out")), timeoutMs);
        })
      ]);
      firestoreCheckedAt = Date.now();
      return result;
    } catch (err: any) {
      const msg = String(err?.message || err || "");
      if (
        msg.includes("timed out") ||
        msg.includes("offline") ||
        msg.includes("UNAVAILABLE") ||
        msg.includes("NOT_FOUND") ||
        msg.includes("PERMISSION_DENIED") ||
        err?.code === "not-found" ||
        err?.code === "unavailable"
      ) {
        firestoreOfflineUntil = Date.now() + 5 * 60_000;
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function getClaimedAdminPasswordHash(): Promise<string | null> {
    if (memAdminPasswordHash) return memAdminPasswordHash;
    try {
      const snap = await runFirestoreOp(() => getDoc(doc(db, "settings", "admin_auth")));
      if (snap.exists() && typeof snap.data()?.passwordHash === "string") {
        memAdminPasswordHash = snap.data().passwordHash;
        return memAdminPasswordHash;
      }
    } catch {
      // Firestore unavailable; rely on memory
    }
    return null;
  }

  function getEnvAdminPassword(): string {
    return (process.env.ADMIN_PASSWORD || "").trim();
  }

  function requireAdminAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const authHeader = req.headers.authorization || "";
    const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    if (!verifyAdminToken(token)) {
      return res.status(401).json({ error: "Admin authentication required. Please sign in." });
    }
    next();
  }

  function getWebhookConfigStatus() {
    const urlCheck = parseAndValidateAppsScriptUrl(process.env.APPS_SCRIPT_WEBHOOK_URL);
    const hasSecret = Boolean((process.env.APPS_SCRIPT_WEBHOOK_SECRET || "").trim());
    return {
      urlValid: urlCheck.valid,
      hasSecret,
      configured: urlCheck.valid && hasSecret,
      configError: !urlCheck.valid
        ? urlCheck.error
        : !hasSecret
          ? "APPS_SCRIPT_WEBHOOK_SECRET is not configured."
          : null,
    };
  }

  /**
   * Calls the permanent Google Apps Script Web App webhook (Plan 1: $0/month, never expires).
   * Handles Google Apps Script's standard POST -> 302 -> GET JSON response flow.
   */
  async function callAppsScriptWebhook(payload: Record<string, any>): Promise<any> {
    const urlCheck = parseAndValidateAppsScriptUrl(process.env.APPS_SCRIPT_WEBHOOK_URL);
    if (!urlCheck.valid || !urlCheck.url) {
      throw new Error(urlCheck.error || "Apps Script webhook URL is not configured.");
    }
    const secret = (process.env.APPS_SCRIPT_WEBHOOK_SECRET || "").trim();
    if (!secret) {
      throw new Error("APPS_SCRIPT_WEBHOOK_SECRET is not configured on the server.");
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);

    try {
      const response = await fetch(urlCheck.url, {
        method: "POST",
        headers: {
          "Content-Type": "text/plain;charset=utf-8",
          Accept: "application/json",
        },
        body: JSON.stringify({ ...payload, secret }),
        redirect: "follow",
        signal: controller.signal,
      });

      const rawText = await response.text();
      let data: any;
      try {
        data = JSON.parse(rawText);
      } catch {
        if (rawText.includes("accounts.google.com") || rawText.trim().startsWith("<!DOCTYPE") || rawText.trim().startsWith("<html")) {
          throw new Error(
            "Google Apps Script returned an HTML page instead of JSON. In Apps Script Deploy -> Manage deployments, verify 'Execute as: Me' and 'Who has access: Anyone'."
          );
        }
        throw new Error(`Unexpected response from Apps Script webhook (HTTP ${response.status}).`);
      }

      if (!response.ok || !data?.ok) {
        throw new Error(data?.error || `Apps Script webhook failed (HTTP ${response.status}).`);
      }

      if (typeof data.spreadsheetId === "string" && data.spreadsheetId) {
        memSettings.spreadsheetId = data.spreadsheetId;
        try {
          await runFirestoreOp(
            () => setDoc(doc(db, "settings", "google_workspace"), { spreadsheetId: data.spreadsheetId }, { merge: true }),
            1500,
            true
          );
        } catch {
          // Fallback kept in memory
        }
      }
      if (typeof data.account === "string" && data.account) {
        memSettings.webhookAccount = data.account;
      }
      if (typeof data.remainingDailyEmails === "number") {
        memSettings.remainingDailyEmails = data.remainingDailyEmails;
      }
      memSettings.webhookLastCheckedAt = Date.now();

      return data;
    } catch (err: any) {
      if (err?.name === "AbortError") {
        throw new Error("Apps Script webhook request timed out after 15 seconds.");
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Helper function to check and retrieve the legacy Google OAuth Access Token (fallback only when webhook is unset).
   */
  async function getGoogleToken() {
    if (memSettings.accessToken && memSettings.expiresAt) {
      const isMemExpired = Date.now() + 5 * 60 * 1000 > memSettings.expiresAt;
      if (!isMemExpired) {
        return {
          accessToken: memSettings.accessToken,
          email: memSettings.email,
          spreadsheetId: memSettings.spreadsheetId || null
        };
      }
    }

    try {
      const docRef = doc(db, "settings", "google_workspace");
      const docSnap = await runFirestoreOp(() => getDoc(docRef));
      if (!docSnap.exists()) {
        return null;
      }
      const data = docSnap.data();
      if (!data.accessToken || !data.expiresAt) return null;
      
      const isExpired = Date.now() + 5 * 60 * 1000 > data.expiresAt;
      if (isExpired) return null;
      
      return {
        accessToken: data.accessToken,
        email: data.email,
        spreadsheetId: data.spreadsheetId || null
      };
    } catch {
      return null;
    }
  }

  /**
   * Legacy OAuth Workspace synchronization helper (used only when Apps Script webhook is not configured).
   */
  async function syncOrderToWorkspace(accessToken: string, orderDetails: any, cachedSpreadsheetId: string | null) {
    const sheetId = await getOrCreateSpreadsheet(accessToken, cachedSpreadsheetId, async (newId) => {
      memSettings.spreadsheetId = newId;
      try {
        const docRef = doc(db, "settings", "google_workspace");
        await runFirestoreOp(() => setDoc(docRef, { spreadsheetId: newId }, { merge: true }), 1500, true);
      } catch {
        // Fallback handled
      }
    });

    await appendOrderToSheet(accessToken, sheetId, {
      id: orderDetails.id,
      categories: orderDetails.categories || "",
      quantities: orderDetails.quantities || "",
      items: orderDetails.items || "",
      amountPaid: Number(orderDetails.amountPaid) || 0,
      paymentStatus: orderDetails.paymentStatus || "PENDING",
      dateOrdered: orderDetails.dateOrdered || new Date().toISOString().split("T")[0],
      timeOrdered: orderDetails.timeOrdered || "12:00",
      orderDate: orderDetails.orderDate || "",
      orderTime: orderDetails.orderTime || ""
    });

    await createCalendarEvent(accessToken, {
      id: orderDetails.id,
      customerName: orderDetails.customerName,
      items: orderDetails.items,
      orderDate: orderDetails.orderDate,
      orderTime: orderDetails.orderTime,
      orderType: orderDetails.orderType,
      deliveryAddress: orderDetails.deliveryAddress,
      interacRefNumber: orderDetails.interacRefNumber,
      specialInstructions: orderDetails.specialInstructions,
      isChicagoLocalPickup: orderDetails.isChicagoLocalPickup,
      pickupAddressNote: orderDetails.pickupAddressNote
    });

    await sendOrderEmails(accessToken, orderDetails);
  }

  /**
   * Unified Order Sync Dispatcher:
   * 1) Prefers Plan 1 Permanent Google Apps Script Webhook ($0/month, never expires)
   * 2) Falls back to legacy 1-hour OAuth token only if webhook env vars are not set
   */
  async function dispatchOrderSync(orderData: any): Promise<{ mode: "apps_script" | "oauth"; spreadsheetId?: string }> {
    const webhookStatus = getWebhookConfigStatus();
    if (webhookStatus.configured) {
      const result = await callAppsScriptWebhook({
        action: "syncOrder",
        order: orderData,
      });
      return { mode: "apps_script", spreadsheetId: result.spreadsheetId };
    }

    const tokenInfo = await getGoogleToken();
    if (tokenInfo) {
      await syncOrderToWorkspace(tokenInfo.accessToken, orderData, tokenInfo.spreadsheetId);
      return { mode: "oauth", spreadsheetId: memSettings.spreadsheetId || tokenInfo.spreadsheetId || undefined };
    }

    throw new Error(
      "Permanent Google Apps Script webhook is not configured yet (set APPS_SCRIPT_WEBHOOK_URL and APPS_SCRIPT_WEBHOOK_SECRET in your server environment)."
    );
  }

  // --- ADMIN AUTHENTICATION ROUTES ---

  // Public check so Admin UI knows whether first-run password setup is needed (returns no secrets or order data)
  app.get("/api/admin/auth-state", async (req, res) => {
    const envPassword = getEnvAdminPassword();
    if (envPassword) {
      return res.json({ requiresSetup: false, envPasswordConfigured: true });
    }
    const existingHash = await getClaimedAdminPasswordHash();
    res.json({ requiresSetup: !existingHash, envPasswordConfigured: false });
  });

  // One-time first-run password claim route (locked permanently once claimed or when ADMIN_PASSWORD env var is set)
  app.post("/api/admin/setup-password", async (req, res) => {
    try {
      const clientIp = getClientIp(req);
      const limitCheck = adminLoginLimiter.check(`setup:${clientIp}`);
      if (!limitCheck.allowed) {
        res.setHeader("Retry-After", String(limitCheck.retryAfterSec));
        const waitMins = Math.max(1, Math.ceil(limitCheck.retryAfterSec / 60));
        return res.status(429).json({
          error: `Too many setup attempts. Please wait ${waitMins} minute${waitMins === 1 ? "" : "s"} before trying again.`,
        });
      }
      adminLoginLimiter.record(`setup:${clientIp}`);

      if (getEnvAdminPassword()) {
        return res.status(403).json({ error: "Admin password is already managed by server environment variables." });
      }
      const existingHash = await getClaimedAdminPasswordHash();
      if (existingHash) {
        return res.status(403).json({ error: "Admin password has already been claimed. Please sign in." });
      }
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      if (password.length < 8 || password.length > 128) {
        return res.status(400).json({ error: "Password must be between 8 and 128 characters." });
      }

      const passwordHash = hashPasswordScrypt(password);
      memAdminPasswordHash = passwordHash;
      try {
        await runFirestoreOp(
          () => setDoc(doc(db, "settings", "admin_auth"), { passwordHash, createdAt: Date.now() }, { merge: true }),
          1500,
          true
        );
      } catch {
        // Stored in memory when Firestore is unprovisioned
      }

      adminLoginLimiter.reset(`setup:${clientIp}`);
      const token = signAdminToken();
      res.json({ status: "ok", token });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Failed to initialize admin password." });
    }
  });

  // Admin password sign-in (works on any domain without Firebase authorized-domain restrictions)
  app.post("/api/admin/login", async (req, res) => {
    try {
      const clientIp = getClientIp(req);
      const limitCheck = adminLoginLimiter.check(`login:${clientIp}`);
      if (!limitCheck.allowed) {
        res.setHeader("Retry-After", String(limitCheck.retryAfterSec));
        const waitMins = Math.max(1, Math.ceil(limitCheck.retryAfterSec / 60));
        return res.status(429).json({
          error: `Too many failed login attempts. Please wait ${waitMins} minute${waitMins === 1 ? "" : "s"} before trying again.`,
        });
      }

      const password = typeof req.body?.password === "string" ? req.body.password : "";
      if (!password) {
        return res.status(400).json({ error: "Password is required." });
      }

      const envPassword = getEnvAdminPassword();
      if (envPassword) {
        if (!timingSafeStringEqual(password, envPassword)) {
          const rec = adminLoginLimiter.record(`login:${clientIp}`);
          if (rec.locked) {
            res.setHeader("Retry-After", String(rec.retryAfterSec));
            return res.status(429).json({
              error: "Too many failed login attempts. Your IP is temporarily locked for 15 minutes.",
            });
          }
          return res.status(401).json({ error: "Incorrect admin password." });
        }
        adminLoginLimiter.reset(`login:${clientIp}`);
        return res.json({ status: "ok", token: signAdminToken() });
      }

      const storedHash = await getClaimedAdminPasswordHash();
      if (!storedHash) {
        return res.status(409).json({ error: "Admin password has not been set up yet. Please complete first-run setup." });
      }
      if (!verifyPasswordScrypt(password, storedHash)) {
        const rec = adminLoginLimiter.record(`login:${clientIp}`);
        if (rec.locked) {
          res.setHeader("Retry-After", String(rec.retryAfterSec));
          return res.status(429).json({
            error: "Too many failed login attempts. Your IP is temporarily locked for 15 minutes.",
          });
        }
        return res.status(401).json({ error: "Incorrect admin password." });
      }

      adminLoginLimiter.reset(`login:${clientIp}`);
      res.json({ status: "ok", token: signAdminToken() });
    } catch (err: any) {
      res.status(500).json({ error: err.message || "Login failed." });
    }
  });

  // API Route: Checks active sync connection status (Apps Script Webhook primary, legacy OAuth fallback)
  app.get("/api/admin/status", requireAdminAuth, async (req, res) => {
    const webhook = getWebhookConfigStatus();
    let oauthConnected = !!(memSettings.accessToken && memSettings.expiresAt && Date.now() < memSettings.expiresAt);
    let oauthEmail = memSettings.email || null;
    let oauthExpiresAt = memSettings.expiresAt || null;
    let spreadsheetId = memSettings.spreadsheetId || null;

    try {
      const docRef = doc(db, "settings", "google_workspace");
      const docSnap = await runFirestoreOp(() => getDoc(docRef));
      if (docSnap.exists()) {
        const data = docSnap.data();
        if (data.accessToken && data.expiresAt && Date.now() < data.expiresAt) {
          oauthConnected = true;
          oauthEmail = data.email || oauthEmail;
          oauthExpiresAt = data.expiresAt || oauthExpiresAt;
        }
        if (data.spreadsheetId) {
          spreadsheetId = data.spreadsheetId;
        }
      }
    } catch {
      // Fallback to in-memory status
    }

    res.json({
      mode: webhook.configured ? "apps_script" : oauthConnected ? "oauth" : "none",
      connected: webhook.configured || oauthConnected,
      permanent: webhook.configured,
      webhookConfigured: webhook.configured,
      webhookUrlValid: webhook.urlValid,
      webhookHasSecret: webhook.hasSecret,
      webhookConfigError: webhook.configError,
      webhookAccount: memSettings.webhookAccount || (webhook.configured ? "isaiahsixtycreations@gmail.com" : null),
      webhookLastCheckedAt: memSettings.webhookLastCheckedAt,
      remainingDailyEmails: memSettings.remainingDailyEmails,
      email: webhook.configured ? (memSettings.webhookAccount || "isaiahsixtycreations@gmail.com") : oauthEmail,
      expiresAt: webhook.configured ? null : oauthExpiresAt,
      spreadsheetId,
    });
  });

  // API Route: Tests the permanent Google Apps Script Webhook connection end-to-end without creating an order
  app.post("/api/admin/test-webhook", requireAdminAuth, async (req, res) => {
    try {
      const result = await callAppsScriptWebhook({ action: "ping" });
      res.json({
        ok: true,
        account: result.account || "isaiahsixtycreations@gmail.com",
        spreadsheetId: result.spreadsheetId || null,
        spreadsheetUrl: result.spreadsheetUrl || null,
        remainingDailyEmails: typeof result.remainingDailyEmails === "number" ? result.remainingDailyEmails : null,
      });
    } catch (error: any) {
      res.status(400).json({ ok: false, error: error.message || "Webhook connection test failed." });
    }
  });

  // API Route: Saves legacy Google OAuth Access Token (kept as optional fallback)
  app.post("/api/admin/save-token", requireAdminAuth, async (req, res) => {
    try {
      const { accessToken, email, expiresAt } = req.body;
      if (typeof accessToken !== "string" || !accessToken.trim() || accessToken.length > 4096) {
        return res.status(400).json({ error: "Invalid access token." });
      }
      memSettings.accessToken = accessToken.trim();
      memSettings.email = typeof email === "string"
        ? email.replace(/[\r\n\x00-\x1f\x7f]+/g, "").trim().slice(0, 160)
        : null;
      memSettings.expiresAt = typeof expiresAt === "number" && Number.isFinite(expiresAt)
        ? expiresAt
        : Date.now() + 3500 * 1000;
      if (typeof req.body.spreadsheetId === "string" && req.body.spreadsheetId.trim()) {
        const candidateSheetId = req.body.spreadsheetId.trim();
        if (!/^[A-Za-z0-9_-]{10,120}$/.test(candidateSheetId)) {
          return res.status(400).json({ error: "Invalid spreadsheetId format." });
        }
        memSettings.spreadsheetId = candidateSheetId;
      }

      try {
        const docRef = doc(db, "settings", "google_workspace");
        await runFirestoreOp(() => setDoc(docRef, {
          accessToken: memSettings.accessToken,
          email: memSettings.email,
          expiresAt: memSettings.expiresAt,
          spreadsheetId: memSettings.spreadsheetId || null
        }, { merge: true }), 1500, true);
      } catch {
        // Fallback stored in memory
      }
      res.json({ status: "ok" });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // API Route: Disconnects legacy OAuth token
  app.post("/api/admin/disconnect", requireAdminAuth, async (req, res) => {
    try {
      memSettings.accessToken = null;
      memSettings.email = null;
      memSettings.expiresAt = null;

      try {
        const docRef = doc(db, "settings", "google_workspace");
        await runFirestoreOp(() => setDoc(docRef, {
          accessToken: null,
          email: null,
          expiresAt: null
        }, { merge: true }), 1500, true);
      } catch {
        // Fallback updated
      }
      res.json({ status: "ok" });
    } catch (error: any) {
      res.status(500).json({ error: error.message });
    }
  });

  // API Route: Returns recent 50 order logs and their sync status
  app.get("/api/admin/orders", requireAdminAuth, async (req, res) => {
    try {
      const ordersRef = collection(db, "orders");
      const q = query(ordersRef, orderBy("createdAt", "desc"), limit(50));
      const querySnapshot = await runFirestoreOp(() => getDocs(q));
      const orders: any[] = [];
      querySnapshot.forEach((docSnap) => {
        orders.push(docSnap.data());
      });
      res.json({ orders });
    } catch {
      // Fallback to in-memory orders if Firestore is not provisioned or index missing
      const sorted = [...memOrders].sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
      res.json({ orders: sorted.slice(0, 50) });
    }
  });

  // API Route: Allows owner to manually re-sync pending/failed orders
  app.post("/api/admin/sync-order", requireAdminAuth, async (req, res) => {
    try {
      const orderId = typeof req.body?.orderId === "string" ? req.body.orderId.trim() : "";
      if (!orderId || !/^ISC-(?:CC-)?[A-Za-z0-9_-]{4,24}$/.test(orderId)) {
        return res.status(400).json({ error: "A valid orderId is required." });
      }
      let orderData: any = memOrders.find(o => o.id === orderId) || null;
      const orderDocRef = doc(db, "orders", orderId);

      if (!orderData) {
        try {
          const orderSnap = await runFirestoreOp(() => getDoc(orderDocRef));
          if (orderSnap.exists()) {
            orderData = orderSnap.data();
          }
        } catch {
          // Fallback already checked memOrders
        }
      }

      if (!orderData) {
        return res.status(404).json({ error: "Order not found" });
      }

      const syncResult = await dispatchOrderSync(orderData);

      const memIdx = memOrders.findIndex(o => o.id === orderId);
      if (memIdx !== -1) {
        memOrders[memIdx].syncStatus = "synced";
        memOrders[memIdx].syncedAt = Date.now();
        memOrders[memIdx].syncMode = syncResult.mode;
        memOrders[memIdx].syncError = null;
      }

      try {
        await runFirestoreOp(() => updateDoc(orderDocRef, {
          syncStatus: "synced",
          syncedAt: Date.now(),
          syncMode: syncResult.mode,
          syncError: null
        }), 1500, true);
      } catch {}

      res.json({ status: "ok", mode: syncResult.mode, spreadsheetId: syncResult.spreadsheetId || null });
    } catch (error: any) {
      console.error("Manual order sync failed:", error);
      res.status(500).json({ error: error.message });
    }
  });

  interface VerifiedLineItem extends ResolvedCatalogItem {
    quantity: number;
    lineTotal: number;
  }

  // Helper: Validates cart items/quantities against authoritative catalog and recomputes
  // all subtotals, shipping/delivery fees, totals, and Chicago local pickup logic on the server.
  function validateAndBuildServerOrder(rawBody: any): { error?: string; order?: any } {
    if (!rawBody || typeof rawBody !== "object") {
      return { error: "Invalid request payload." };
    }

    const sanitizeSingleLine = (val: unknown, maxLen: number): string =>
      typeof val === "string"
        ? val.replace(/[\r\n\x00-\x1f\x7f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, maxLen)
        : "";
    const sanitizeMultiline = (val: unknown, maxLen: number): string =>
      typeof val === "string"
        ? val.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+/g, "").trim().slice(0, maxLen)
        : "";

    const customerName = sanitizeSingleLine(rawBody.customerName, 120);
    const customerEmail = sanitizeSingleLine(rawBody.customerEmail, 160);
    const customerPhone = sanitizeSingleLine(rawBody.customerPhone, 40);

    if (!customerName) return { error: "Customer name is required." };
    if (!customerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) {
      return { error: "A valid customer email is required." };
    }
    if (!customerPhone) return { error: "Customer phone number is required." };

    if (!Array.isArray(rawBody.cartItems) || rawBody.cartItems.length === 0) {
      return { error: "Order must include at least one valid menu item." };
    }
    if (rawBody.cartItems.length > 100) {
      return { error: "Too many line items in a single order." };
    }

    // Aggregate quantities per item ID and verify against authoritative menu catalog
    const qtyById = new Map<string, number>();
    for (const entry of rawBody.cartItems) {
      if (!entry || typeof entry !== "object" || typeof entry.id !== "string") {
        return { error: "Malformed cart item entry." };
      }
      const catalogItem = resolveCatalogItem(entry.id);
      if (!catalogItem) {
        return { error: `Unknown menu item ID: ${entry.id}` };
      }
      const qty = Number(entry.quantity);
      if (!Number.isInteger(qty) || qty < 1 || qty > 500) {
        return { error: `Invalid quantity for ${catalogItem.name}. Must be an integer between 1 and 500.` };
      }
      const combined = (qtyById.get(catalogItem.id) || 0) + qty;
      if (combined > 500) {
        return { error: `Total quantity for ${catalogItem.name} exceeds limit (500).` };
      }
      qtyById.set(catalogItem.id, combined);
    }

    const verifiedItems: VerifiedLineItem[] = [];
    for (const [id, quantity] of qtyById.entries()) {
      const catalogItem = resolveCatalogItem(id)!;
      const lineTotal = Math.round(catalogItem.price * quantity * 100) / 100;
      verifiedItems.push({
        ...catalogItem,
        quantity,
        lineTotal
      });
    }

    const isChinChinOnly = verifiedItems.every((item) => item.id.startsWith("chops-chin-chin"));
    const subtotal = Math.round(verifiedItems.reduce((sum, item) => sum + item.lineTotal, 0) * 100) / 100;

    const currencySuffix = isChinChinOnly ? "" : " CAD";
    const itemsText = verifiedItems
      .map(
        (item) =>
          `- ${item.name} (${item.unit}) x ${item.quantity} : $${item.lineTotal.toFixed(2)}${currencySuffix}`
      )
      .join("\n");
    const categories = verifiedItems.map((item) => item.category).join(", ");
    const quantities = verifiedItems.map((item) => item.quantity).join(", ");
    const itemsList = verifiedItems.map((item) => `${item.name} (x${item.quantity})`).join(", ");

    const now = new Date();
    const dateOrdered = now.toISOString().split("T")[0];
    const timeOrdered = now.toTimeString().split(" ")[0].substring(0, 5);

    const safeOrderIdPrefix = isChinChinOnly ? "ISC-CC-" : "ISC-";
    const rawId = typeof rawBody.id === "string" ? rawBody.id.trim() : "";
    const orderId = /^ISC-(?:CC-)?[A-Za-z0-9_-]{4,24}$/.test(rawId)
      ? rawId
      : `${safeOrderIdPrefix}${Date.now()}`;

    const shippingStreet = sanitizeSingleLine(rawBody.shippingStreet, 160) || undefined;
    const shippingCity = sanitizeSingleLine(rawBody.shippingCity, 80) || undefined;
    const shippingState = sanitizeSingleLine(rawBody.shippingState, 60) || undefined;
    const shippingPostalCode = sanitizeSingleLine(rawBody.shippingPostalCode, 30) || undefined;
    const rawDeliveryAddress = sanitizeSingleLine(rawBody.deliveryAddress, 300);

    const specialInstructions = sanitizeMultiline(rawBody.specialInstructions, 1000);
    const interacRefNumber = sanitizeSingleLine(rawBody.interacRefNumber, 80) || undefined;

    const eventDate = typeof rawBody.eventDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rawBody.eventDate)
      ? rawBody.eventDate
      : dateOrdered;
    const eventTime = typeof rawBody.eventTime === "string" && /^\d{2}:\d{2}$/.test(rawBody.eventTime)
      ? rawBody.eventTime
      : timeOrdered;

    if (isChinChinOnly) {
      const deliveryAddress =
        rawDeliveryAddress ||
        [shippingStreet, shippingCity, [shippingState, shippingPostalCode].filter(Boolean).join(" ")]
          .filter(Boolean)
          .join(", ");

      if (!deliveryAddress) {
        return { error: "Shipping address is required for Chin Chin orders." };
      }

      // Authoritative Chin Chin shipping rules:
      // - Free shipping for all orders $100+
      // - $10 shipping fee for orders < $100
      const shippingFee = subtotal > 0 && subtotal < 100 ? 10.0 : 0.0;
      const totalAmount = Math.round((subtotal + shippingFee) * 100) / 100;

      const locationText = [shippingCity, deliveryAddress, shippingState].filter(Boolean).join(" ");
      const isChicagoLocation = /\bchicago\b/i.test(locationText);
      const pickupAddressNote = isChicagoLocation
        ? "Shipping location is Chicago: all pickups will be local and the address will be sent when your order is confirmed."
        : undefined;

      const shippingDisplay = shippingFee === 0 ? "FREE ($0.00)" : `$${shippingFee.toFixed(2)}`;
      const billingHtml = `
      <p style="margin: 4px 0; font-size: 13px;"><b>Subtotal:</b> $${subtotal.toFixed(2)}</p>
      <p style="margin: 4px 0; font-size: 13px;"><b>Shipping Fee:</b> ${shippingDisplay}</p>
      <p style="margin: 4px 0; font-size: 14px; font-weight: bold; color: #4B2F1D;"><b>Total:</b> $${totalAmount.toFixed(2)}</p>
    `;

      return {
        order: stripUndefined({
          id: orderId,
          customerName,
          customerEmail,
          customerPhone,
          eventDate,
          eventTime,
          orderDate: eventDate,
          orderTime: eventTime,
          dateOrdered,
          timeOrdered,
          orderType: isChicagoLocation ? "pickup" : "delivery",
          deliveryAddress,
          shippingStreet,
          shippingCity,
          shippingState,
          shippingPostalCode,
          specialInstructions,
          interacRefNumber,
          paymentMethod: "interac",
          isChinChinOnly: true,
          isDepositPaid: false,
          isFullPaymentMade: false,
          paymentStatus: "PENDING PAYMENT",
          subtotal,
          shippingFee,
          totalAmount,
          amountPaid: totalAmount,
          isChicagoLocalPickup: isChicagoLocation,
          pickupAddressNote,
          backendShippingLogic: {
            isChinChinOnly: true,
            subtotal,
            shippingFee,
            freeShippingQualified: subtotal >= 100,
            isChicagoLocation,
            fulfillmentMode: isChicagoLocation ? "local_pickup" : "shipping",
            ...(pickupAddressNote ? { pickupAddressNote } : {})
          },
          verifiedCartItems: verifiedItems.map(({ id, name, unit, price, quantity, lineTotal }) => ({
            id,
            name,
            unit,
            price,
            quantity,
            lineTotal
          })),
          itemsText,
          categories,
          quantities,
          items: itemsList,
          billingHtml,
          syncStatus: "pending",
          createdAt: Date.now()
        })
      };
    }

    // Standard Catering Order validation
    const orderType = rawBody.orderType;
    if (orderType !== "delivery" && orderType !== "pickup") {
      return { error: "Invalid fulfillment method. Must be 'delivery' or 'pickup'." };
    }
    if (orderType === "delivery" && !rawDeliveryAddress) {
      return { error: "Delivery address is required for delivery orders." };
    }

    const deliveryFee = orderType === "delivery" ? 25.0 : 0.0;
    const totalAmount = Math.round((subtotal + deliveryFee) * 100) / 100;
    const totalPaid = 0.0;
    const remainingBalance = totalAmount;

    const billingHtml = `
      <p style="margin: 4px 0; font-size: 13px;"><b>Subtotal:</b> $${subtotal.toFixed(2)} CAD</p>
      ${orderType === "delivery" ? `<p style="margin: 4px 0; font-size: 13px;"><b>Delivery Fee:</b> $25.00 CAD</p>` : ""}
      <p style="margin: 4px 0; font-size: 14px; font-weight: bold; color: #4B2F1D;"><b>Total:</b> $${totalAmount.toFixed(2)} CAD</p>
      <p style="margin: 4px 0; font-size: 13px; color: #065f46;"><b>Amount Paid:</b> $${totalPaid.toFixed(2)} CAD</p>
      <p style="margin: 4px 0; font-size: 13px; color: #991b1b;"><b>Remaining Balance:</b> $${remainingBalance.toFixed(2)} CAD</p>
    `;

    return {
      order: stripUndefined({
        id: orderId,
        customerName,
        customerEmail,
        customerPhone,
        eventDate,
        eventTime,
        orderDate: eventDate,
        orderTime: eventTime,
        dateOrdered,
        timeOrdered,
        orderType,
        deliveryAddress: orderType === "delivery" ? rawDeliveryAddress : undefined,
        specialInstructions,
        interacRefNumber,
        paymentMethod: interacRefNumber || rawBody.paymentMethod === "interac" ? "interac" : null,
        isChinChinOnly: false,
        isDepositPaid: false,
        isFullPaymentMade: false,
        paymentStatus: "PENDING PAYMENT",
        subtotal,
        deliveryFee,
        totalAmount,
        amountPaid: totalPaid,
        verifiedCartItems: verifiedItems.map(({ id, name, unit, price, quantity, lineTotal }) => ({
          id,
          name,
          unit,
          price,
          quantity,
          lineTotal
        })),
        itemsText,
        categories,
        quantities,
        items: itemsList,
        billingHtml,
        syncStatus: "pending",
        createdAt: Date.now()
      })
    };
  }

  // API Route: Processes incoming order submissions from customers
  app.post("/api/submit-order", async (req, res) => {
    try {
      const clientIp = getClientIp(req);
      const ipLimit = orderIpLimiter.check(`order:${clientIp}`);
      if (!ipLimit.allowed) {
        res.setHeader("Retry-After", String(ipLimit.retryAfterSec));
        const waitMins = Math.max(1, Math.ceil(ipLimit.retryAfterSec / 60));
        return res.status(429).json({
          error: `Too many order submissions from this connection. Please wait ${waitMins} minute${waitMins === 1 ? "" : "s"} or contact us directly at (639)-470-6430.`,
        });
      }
      orderIpLimiter.record(`order:${clientIp}`);

      const { error: validationError, order: newOrder } = validateAndBuildServerOrder(req.body);
      if (validationError || !newOrder) {
        return res.status(400).json({ error: validationError || "Invalid order data." });
      }

      // Global 24-hour cap (protects free @gmail.com daily email quota against distributed spam bursts)
      const globalLimit = orderDailyGlobalLimiter.check("global:orders");
      if (!globalLimit.allowed) {
        res.setHeader("Retry-After", String(globalLimit.retryAfterSec));
        return res.status(429).json({
          error: "We have reached today's online order limit. Please call (639)-470-6430 or email isaiahsixtycreations@gmail.com to place your order directly.",
        });
      }
      orderDailyGlobalLimiter.record("global:orders");

      const orderId = newOrder.id;

      // Push to bounded in-memory orders cache (cap at 500 recent orders)
      memOrders.unshift(newOrder);
      if (memOrders.length > 500) {
        memOrders.length = 500;
      }

      // 1. Log order to database first so customer records are never lost
      try {
        const orderDocRef = doc(db, "orders", orderId);
        await runFirestoreOp(() => setDoc(orderDocRef, newOrder), 1500, true);
      } catch (dbErr) {
        // Firestore unprovisioned/offline fallback handled by memOrders
      }

      // 2. Dispatch automatic sync (Plan 1 Permanent Apps Script Webhook first; legacy OAuth fallback)
      const webhookStatus = getWebhookConfigStatus();
      const hasLegacyToken = !webhookStatus.configured && Boolean(await getGoogleToken());

      if (!webhookStatus.configured && !hasLegacyToken) {
        const offlineMsg =
          "Permanent Google Apps Script webhook is not configured yet. Saved for later manual sync by owner.";
        const memIdx = memOrders.findIndex(o => o.id === orderId);
        if (memIdx !== -1) {
          memOrders[memIdx].syncStatus = "failed";
          memOrders[memIdx].syncError = offlineMsg;
        }

        try {
          const orderDocRef = doc(db, "orders", orderId);
          await runFirestoreOp(() => updateDoc(orderDocRef, {
            syncStatus: "failed",
            syncError: offlineMsg
          }), 1500, true);
        } catch {}

        return res.json({
          status: "ok",
          synced: false,
          error: "Order received successfully! Automatic Google sync is pending configuration; the owner will sync details shortly."
        });
      }

      // 3. Execute sync via Permanent Webhook (or legacy OAuth fallback)
      try {
        const syncResult = await dispatchOrderSync(newOrder);

        const memIdx = memOrders.findIndex(o => o.id === orderId);
        if (memIdx !== -1) {
          memOrders[memIdx].syncStatus = "synced";
          memOrders[memIdx].syncedAt = Date.now();
          memOrders[memIdx].syncMode = syncResult.mode;
          memOrders[memIdx].syncError = null;
        }

        try {
          const orderDocRef = doc(db, "orders", orderId);
          await runFirestoreOp(() => updateDoc(orderDocRef, {
            syncStatus: "synced",
            syncedAt: Date.now(),
            syncMode: syncResult.mode,
            syncError: null
          }), 1500, true);
        } catch {}

        res.json({ status: "ok", synced: true, mode: syncResult.mode });
      } catch (syncErr: any) {
        console.error("Order sync failed during checkout:", syncErr);

        if (!webhookStatus.configured && (syncErr.message?.includes("401") || syncErr.status === 401)) {
          memSettings.expiresAt = 0;
          try {
            const docRef = doc(db, "settings", "google_workspace");
            await runFirestoreOp(() => updateDoc(docRef, { expiresAt: 0 }), 1500, true);
          } catch {}
        }

        const memIdx = memOrders.findIndex(o => o.id === orderId);
        if (memIdx !== -1) {
          memOrders[memIdx].syncStatus = "failed";
          memOrders[memIdx].syncError = syncErr.message || "Unknown Google Sync Error";
        }

        try {
          const orderDocRef = doc(db, "orders", orderId);
          await runFirestoreOp(() => updateDoc(orderDocRef, {
            syncStatus: "failed",
            syncError: syncErr.message || "Unknown Google Sync Error"
          }), 1500, true);
        } catch {}

        res.json({
          status: "ok",
          synced: false,
          error: "Order logged safely, but automatic Google sync encountered an error: " + syncErr.message
        });
      }
    } catch (error: any) {
      console.error("Order submission failed:", error);
      res.status(500).json({ error: "Failed to process order: " + error.message });
    }
  });

  // Mount Vite development server middleware OR serve static build files in production
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on port ${PORT}`);
  });
}

startServer();
