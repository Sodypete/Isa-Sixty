import React, { useState, useEffect, useCallback } from 'react';
import {
  CheckCircle,
  XCircle,
  AlertTriangle,
  RefreshCw,
  ExternalLink,
  FileSpreadsheet,
  Calendar as CalendarIcon,
  Mail,
  Lock,
  Database,
  ArrowLeft,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
  Webhook,
  Copy,
  Check,
  KeyRound,
  LogOut,
  Code2,
  Infinity as InfinityIcon
} from 'lucide-react';
import appsScriptCode from '../../google-apps-script/Code.gs?raw';

interface Order {
  id: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  eventDate: string;
  eventTime: string;
  orderType: string;
  items: string;
  amountPaid: number;
  paymentStatus: string;
  interacRefNumber?: string;
  isChinChinOnly?: boolean;
  shippingFee?: number;
  isChicagoLocalPickup?: boolean;
  pickupAddressNote?: string;
  deliveryAddress?: string;
  syncStatus: string;
  syncMode?: string;
  syncError?: string;
  createdAt: number;
}

interface ConnectionStatus {
  mode: 'apps_script' | 'oauth' | 'none';
  connected: boolean;
  permanent: boolean;
  webhookConfigured: boolean;
  webhookUrlValid: boolean;
  webhookHasSecret: boolean;
  webhookConfigError: string | null;
  webhookAccount: string | null;
  webhookLastCheckedAt: number | null;
  remainingDailyEmails: number | null;
  email: string | null;
  expiresAt: number | null;
  spreadsheetId: string | null;
}

function generateStrongSecret(): string {
  const bytes = new Uint8Array(24);
  window.crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export default function AdminDashboard() {
  // --- ADMIN AUTH STATE (Token stored in React memory only) ---
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [requiresSetup, setRequiresSetup] = useState(false);
  const [envPasswordConfigured, setEnvPasswordConfigured] = useState(false);
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [isSubmittingAuth, setIsSubmittingAuth] = useState(false);

  // --- DASHBOARD STATE ---
  const [status, setStatus] = useState<ConnectionStatus>({
    mode: 'none',
    connected: false,
    permanent: false,
    webhookConfigured: false,
    webhookUrlValid: false,
    webhookHasSecret: false,
    webhookConfigError: null,
    webhookAccount: null,
    webhookLastCheckedAt: null,
    remainingDailyEmails: null,
    email: null,
    expiresAt: null,
    spreadsheetId: null
  });
  const [orders, setOrders] = useState<Order[]>([]);
  const [isLoadingStatus, setIsLoadingStatus] = useState(true);
  const [isLoadingOrders, setIsLoadingOrders] = useState(true);
  const [isSyncingOrderId, setIsSyncingOrderId] = useState<string | null>(null);
  const [isTestingWebhook, setIsTestingWebhook] = useState(false);
  const [expandedOrderId, setExpandedOrderId] = useState<string | null>(null);
  const [showSetupGuide, setShowSetupGuide] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const [generatedSecret, setGeneratedSecret] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Check whether first-run password setup is needed
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch('/api/admin/auth-state');
        if (res.ok && active) {
          const data = await res.json();
          setRequiresSetup(Boolean(data.requiresSetup));
          setEnvPasswordConfigured(Boolean(data.envPasswordConfigured));
        }
      } catch {
        // Ignore; user can retry on submit
      } finally {
        if (active) setAuthLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const authHeaders = useCallback(
    (token: string) => ({
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    }),
    []
  );

  const handleUnauthorized = useCallback(() => {
    setAdminToken(null);
    setAuthError('Your admin session expired. Please sign in again.');
  }, []);

  // --- DATA FETCHING ---
  const fetchStatus = useCallback(
    async (tokenOverride?: string) => {
      const token = tokenOverride || adminToken;
      if (!token) return;
      setIsLoadingStatus(true);
      try {
        const res = await fetch('/api/admin/status', {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.status === 401) {
          handleUnauthorized();
          return;
        }
        if (res.ok) {
          const data: ConnectionStatus = await res.json();
          setStatus(data);
          if (!data.webhookConfigured) {
            setShowSetupGuide(true);
          }
        }
      } catch (e) {
        console.error('Failed to fetch admin status:', e);
      } finally {
        setIsLoadingStatus(false);
      }
    },
    [adminToken, handleUnauthorized]
  );

  const fetchOrders = useCallback(
    async (tokenOverride?: string) => {
      const token = tokenOverride || adminToken;
      if (!token) return;
      setIsLoadingOrders(true);
      try {
        const res = await fetch('/api/admin/orders', {
          headers: { Authorization: `Bearer ${token}` }
        });
        if (res.status === 401) {
          handleUnauthorized();
          return;
        }
        if (res.ok) {
          const data = await res.json();
          setOrders(data.orders || []);
        }
      } catch (e) {
        console.error('Failed to fetch orders:', e);
      } finally {
        setIsLoadingOrders(false);
      }
    },
    [adminToken, handleUnauthorized]
  );

  useEffect(() => {
    if (adminToken) {
      fetchStatus(adminToken);
      fetchOrders(adminToken);
    }
  }, [adminToken, fetchStatus, fetchOrders]);

  // --- AUTH ACTIONS ---
  const handleSetupPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (passwordInput.length < 8) {
      setAuthError('Please choose a password with at least 8 characters.');
      return;
    }
    if (passwordInput !== confirmPasswordInput) {
      setAuthError('Passwords do not match.');
      return;
    }

    setIsSubmittingAuth(true);
    try {
      const res = await fetch('/api/admin/setup-password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput })
      });
      const data = await res.json();
      if (!res.ok || !data.token) {
        throw new Error(data.error || 'Could not initialize admin password.');
      }
      setRequiresSetup(false);
      setPasswordInput('');
      setConfirmPasswordInput('');
      setAdminToken(data.token);
    } catch (err: any) {
      setAuthError(err.message || 'Setup failed.');
    } finally {
      setIsSubmittingAuth(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    if (!passwordInput) {
      setAuthError('Please enter your admin password.');
      return;
    }

    setIsSubmittingAuth(true);
    try {
      const res = await fetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput })
      });
      const data = await res.json();
      if (!res.ok || !data.token) {
        throw new Error(data.error || 'Login failed.');
      }
      setPasswordInput('');
      setAdminToken(data.token);
    } catch (err: any) {
      setAuthError(err.message || 'Login failed.');
    } finally {
      setIsSubmittingAuth(false);
    }
  };

  const handleSignOut = () => {
    setAdminToken(null);
    setOrders([]);
    setNotice(null);
  };

  // --- WEBHOOK & SYNC ACTIONS ---
  const handleTestWebhook = async () => {
    if (!adminToken) return;
    setIsTestingWebhook(true);
    setNotice(null);
    try {
      const res = await fetch('/api/admin/test-webhook', {
        method: 'POST',
        headers: authHeaders(adminToken)
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) {
        throw new Error(data.error || 'Webhook connection test failed.');
      }
      await fetchStatus();
      const quotaText =
        typeof data.remainingDailyEmails === 'number'
          ? ` Remaining daily email quota: ${data.remainingDailyEmails} recipients.`
          : '';
      setNotice({
        type: 'success',
        message: `Permanent Google Apps Script Webhook verified (${data.account || 'isaiahsixtycreations@gmail.com'}).${quotaText}`
      });
    } catch (err: any) {
      setNotice({ type: 'error', message: err.message || 'Webhook test failed.' });
    } finally {
      setIsTestingWebhook(false);
    }
  };

  const handleSyncOrder = async (orderId: string) => {
    if (!adminToken) return;
    setIsSyncingOrderId(orderId);
    setNotice(null);
    try {
      const res = await fetch('/api/admin/sync-order', {
        method: 'POST',
        headers: authHeaders(adminToken),
        body: JSON.stringify({ orderId })
      });
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }
      const data = await res.json();
      if (res.ok) {
        setNotice({
          type: 'success',
          message: `Order ${orderId} synced to Google Sheets, Calendar & Gmail successfully!`
        });
        await Promise.all([fetchOrders(), fetchStatus()]);
      } else {
        throw new Error(data.error || 'Server rejected synchronization request.');
      }
    } catch (err: any) {
      setNotice({ type: 'error', message: `Sync failed for ${orderId}: ${err.message}` });
    } finally {
      setIsSyncingOrderId(null);
    }
  };

  const handleCopyScript = async () => {
    try {
      await navigator.clipboard.writeText(appsScriptCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2500);
    } catch {
      setNotice({ type: 'error', message: 'Could not copy automatically. Select and copy the script manually.' });
    }
  };

  const handleGenerateAndCopySecret = async () => {
    const secret = generateStrongSecret();
    setGeneratedSecret(secret);
    try {
      await navigator.clipboard.writeText(secret);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2500);
    } catch {
      // Displayed below so user can copy manually
    }
  };

  const goToCustomerSite = (e: React.MouseEvent) => {
    e.preventDefault();
    window.history.pushState({}, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
  };

  // --- RENDER: ADMIN AUTH GATE ---
  if (authLoading) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center p-6">
        <div className="text-center space-y-3">
          <RefreshCw className="w-7 h-7 animate-spin text-[#8B5E34] mx-auto" />
          <p className="text-xs font-semibold text-slate-500">Loading Admin Portal...</p>
        </div>
      </div>
    );
  }

  if (!adminToken) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] text-slate-800 font-sans flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white rounded-2xl border border-slate-200 shadow-sm p-8 space-y-6">
          <div className="flex items-center gap-3">
            <div className="bg-[#8B5E34] text-white p-2.5 rounded-xl shadow-md">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-xl font-bold tracking-tight text-slate-900">Isaiah Sixty Creations</h1>
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                {requiresSetup ? 'First-Run Admin Setup' : 'Admin Portal Sign-In'}
              </p>
            </div>
          </div>

          {authError && (
            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs font-medium flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{authError}</span>
            </div>
          )}

          {requiresSetup ? (
            <form onSubmit={handleSetupPassword} className="space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                Set an owner password to protect your Admin Dashboard and order logs. For production hosting (e.g. Hostinger), you can also set <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">ADMIN_PASSWORD</code> in your server environment variables.
              </p>
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 block">Choose Admin Password (min 8 chars)</label>
                <input
                  type="password"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="Enter a strong password"
                  autoComplete="new-password"
                  className="w-full text-sm bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 focus:outline-none focus:border-[#8B5E34]"
                  required
                  minLength={8}
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 block">Confirm Password</label>
                <input
                  type="password"
                  value={confirmPasswordInput}
                  onChange={(e) => setConfirmPasswordInput(e.target.value)}
                  placeholder="Re-enter password"
                  autoComplete="new-password"
                  className="w-full text-sm bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 focus:outline-none focus:border-[#8B5E34]"
                  required
                  minLength={8}
                />
              </div>
              <button
                type="submit"
                disabled={isSubmittingAuth}
                className="w-full inline-flex items-center justify-center gap-2 text-xs font-bold text-white bg-[#8B5E34] hover:bg-[#724C29] px-5 py-3 rounded-lg transition-colors shadow-sm disabled:opacity-50 cursor-pointer"
              >
                <Lock className="w-4 h-4" />
                {isSubmittingAuth ? 'Saving Password...' : 'Save Admin Password & Enter'}
              </button>
            </form>
          ) : (
            <form onSubmit={handleLogin} className="space-y-4">
              <p className="text-xs text-slate-600 leading-relaxed">
                Sign in with your owner password to inspect orders, test your permanent Google Apps Script webhook, and manually sync pending bookings.
                {envPasswordConfigured && (
                  <span className="block mt-1 text-emerald-700 font-semibold">
                    Managed via server ADMIN_PASSWORD.
                  </span>
                )}
              </p>
              <div className="space-y-1.5">
                <label className="text-xs font-bold text-slate-700 block">Admin Password</label>
                <input
                  type="password"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="Enter admin password"
                  autoComplete="current-password"
                  className="w-full text-sm bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5 focus:outline-none focus:border-[#8B5E34]"
                  required
                />
              </div>
              <button
                type="submit"
                disabled={isSubmittingAuth}
                className="w-full inline-flex items-center justify-center gap-2 text-xs font-bold text-white bg-[#8B5E34] hover:bg-[#724C29] px-5 py-3 rounded-lg transition-colors shadow-sm disabled:opacity-50 cursor-pointer"
              >
                <KeyRound className="w-4 h-4" />
                {isSubmittingAuth ? 'Signing In...' : 'Sign In to Admin Portal'}
              </button>
            </form>
          )}

          <div className="pt-4 border-t border-slate-100 text-center">
            <a
              href="/"
              onClick={goToCustomerSite}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 hover:text-[#8B5E34] transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              Back to Customer Site
            </a>
          </div>
        </div>
      </div>
    );
  }

  // --- RENDER: AUTHENTICATED ADMIN DASHBOARD ---
  return (
    <div className="min-h-screen bg-[#F8FAFC] text-slate-800 font-sans p-6">
      <div className="max-w-6xl mx-auto space-y-8">
        {/* TOP BAR / NAVIGATION */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-5">
          <div className="flex items-center gap-3">
            <div className="bg-[#8B5E34] text-white p-2.5 rounded-xl shadow-md">
              <ShieldCheck className="w-6 h-6" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">Isaiah Sixty Creations</h1>
              <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
                Permanent Order Sync Portal (Apps Script Webhook)
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <a
              href="/"
              onClick={goToCustomerSite}
              className="inline-flex items-center gap-2 text-xs font-bold text-[#8B5E34] hover:text-[#a67341] bg-white border border-slate-200 px-4 py-2 rounded-lg shadow-sm transition-all"
            >
              <ArrowLeft className="w-4 h-4" />
              View Customer Site
            </a>
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-600 hover:text-rose-600 bg-white border border-slate-200 px-3.5 py-2 rounded-lg shadow-sm transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              Sign Out
            </button>
          </div>
        </div>

        {/* NOTIFICATION TOAST */}
        {notice && (
          <div
            className={`p-4 rounded-xl border flex items-start gap-3 shadow-sm ${
              notice.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            {notice.type === 'success' ? (
              <CheckCircle className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            )}
            <div className="text-sm font-medium">{notice.message}</div>
          </div>
        )}

        {/* BENTO DASHBOARD CARDS */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {/* CARD 1: PERMANENT APPS SCRIPT WEBHOOK STATUS */}
          <div className="md:col-span-2 bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Webhook className="w-5 h-5 text-[#8B5E34]" />
                Google Apps Script Webhook ($0/mo — Permanent Sync)
              </h2>
              {isLoadingStatus ? (
                <RefreshCw className="w-4 h-4 animate-spin text-slate-400" />
              ) : status.webhookConfigured ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-100">
                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse"></span>
                  Permanent 24/7 Sync Active
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                  <span className="w-2 h-2 rounded-full bg-amber-500"></span>
                  Setup Required
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="p-4 bg-slate-50 rounded-xl border border-slate-100">
                <p className="text-xs font-semibold text-slate-500">Target Google Account</p>
                <p className="text-sm font-bold text-slate-800 mt-1 truncate">
                  {status.webhookAccount || 'isaiahsixtycreations@gmail.com'}
                </p>
              </div>
              <div className="p-4 bg-slate-50 rounded-xl border border-slate-100">
                <p className="text-xs font-semibold text-slate-500">Session Lifespan</p>
                <p className="text-sm font-bold text-emerald-700 mt-1 flex items-center gap-1.5">
                  <InfinityIcon className="w-4 h-4" />
                  {status.webhookConfigured ? 'Never Expires' : 'Awaiting Env Vars'}
                </p>
              </div>
              <div className="p-4 bg-slate-50 rounded-xl border border-slate-100">
                <p className="text-xs font-semibold text-slate-500">Daily Email Quota</p>
                <p className="text-sm font-bold text-slate-800 mt-1">
                  {typeof status.remainingDailyEmails === 'number'
                    ? `${status.remainingDailyEmails} left today`
                    : '100/day (50 orders)'}
                </p>
              </div>
            </div>

            {!status.webhookConfigured && (
              <div className="p-4 bg-amber-50/70 border border-amber-200 rounded-xl text-xs text-amber-900 space-y-1.5">
                <p className="font-bold flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
                  Server Environment Variables Not Yet Set
                </p>
                <p className="leading-relaxed">
                  {status.webhookConfigError ||
                    'Deploy google-apps-script/Code.gs under isaiahsixtycreations@gmail.com and set APPS_SCRIPT_WEBHOOK_URL and APPS_SCRIPT_WEBHOOK_SECRET in your server environment variables (e.g. Hostinger).'}
                </p>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-4 pt-1">
              <p className="text-xs text-slate-500 max-w-md leading-relaxed">
                Runs directly inside <b>isaiahsixtycreations@gmail.com</b> — automatically logs every order to{' '}
                <b>Google Sheets</b>, creates a <b>Google Calendar</b> booking, and sends <b>Gmail</b> receipts 24/7 even when every browser is closed.
              </p>
              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={() => setShowSetupGuide((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 hover:bg-slate-100 border border-slate-200 px-4 py-2.5 rounded-lg transition-colors bg-white cursor-pointer"
                >
                  <Code2 className="w-4 h-4 text-[#8B5E34]" />
                  {showSetupGuide ? 'Hide Setup & Script' : 'Setup Guide & Code.gs'}
                </button>
                <button
                  type="button"
                  onClick={handleTestWebhook}
                  disabled={isTestingWebhook || !status.webhookConfigured}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-white bg-[#8B5E34] hover:bg-[#724C29] px-5 py-2.5 rounded-lg transition-colors shadow-sm disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  <RefreshCw className={`w-4 h-4 ${isTestingWebhook ? 'animate-spin' : ''}`} />
                  {isTestingWebhook ? 'Testing Webhook...' : 'Test Webhook Connection'}
                </button>
              </div>
            </div>
          </div>

          {/* CARD 2: QUICK METRICS / SHEET ACCESSIBILITY */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 flex flex-col justify-between space-y-6">
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <FileSpreadsheet className="w-5 h-5 text-[#8B5E34]" />
                Spreadsheet Logs
              </h2>
              <p className="text-xs text-slate-500 mt-2 leading-relaxed">
                Your orders and monthly summaries are saved in <b>"Isaiah Sixty Creations Orders"</b> inside your Google Drive.
              </p>
            </div>

            {status.spreadsheetId ? (
              <div className="p-4 bg-amber-50/50 rounded-xl border border-amber-100">
                <span className="text-[10px] font-bold text-amber-800 uppercase tracking-wider block">
                  Spreadsheet ID
                </span>
                <span className="text-xs font-mono text-slate-700 mt-1 block truncate">
                  {status.spreadsheetId}
                </span>
              </div>
            ) : (
              <div className="p-4 bg-slate-50 rounded-xl border border-slate-100 text-center">
                <span className="text-xs text-slate-400 font-medium">
                  Created automatically on first Test Webhook or customer order.
                </span>
              </div>
            )}

            {status.spreadsheetId ? (
              <a
                href={`https://docs.google.com/spreadsheets/d/${encodeURIComponent(status.spreadsheetId)}`}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full inline-flex items-center justify-center gap-1.5 text-xs font-bold text-white bg-slate-800 hover:bg-slate-900 py-2.5 rounded-lg transition-colors shadow-sm"
              >
                <span>Open Google Sheet</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            ) : (
              <button
                disabled
                className="w-full inline-flex items-center justify-center gap-1.5 text-xs font-bold text-slate-400 bg-slate-100 py-2.5 rounded-lg border border-slate-200 cursor-not-allowed"
              >
                <span>No Spreadsheet Linked Yet</span>
              </button>
            )}
          </div>
        </div>

        {/* ONE-TIME APPS SCRIPT SETUP GUIDE & COPYABLE CODE.GS */}
        {showSetupGuide && (
          <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  One-Time Google Apps Script Setup ($0/month, Zero Renewals)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Complete these 5 steps once inside <b>isaiahsixtycreations@gmail.com</b> — no Google Cloud OAuth verification or Firebase domain allowlisting required.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleGenerateAndCopySecret}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-[#8B5E34] bg-[#FAF5EE] hover:bg-[#F3E7D5] border border-[#DFCBB2] px-3.5 py-2 rounded-lg transition-colors cursor-pointer"
                >
                  {copiedSecret ? <Check className="w-3.5 h-3.5" /> : <KeyRound className="w-3.5 h-3.5" />}
                  {copiedSecret ? 'Secret Copied!' : 'Generate Random Secret'}
                </button>
                <button
                  type="button"
                  onClick={handleCopyScript}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-white bg-slate-800 hover:bg-slate-900 px-3.5 py-2 rounded-lg transition-colors cursor-pointer"
                >
                  {copiedCode ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedCode ? 'Copied Code.gs!' : 'Copy Code.gs'}
                </button>
              </div>
            </div>

            {generatedSecret && (
              <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900 space-y-1">
                <p className="font-bold">Generated Shared Secret (paste this exact value into BOTH Apps Script & your Hostinger env vars):</p>
                <code className="block font-mono bg-white border border-emerald-200 px-3 py-2 rounded-lg select-all break-all text-slate-900">
                  {generatedSecret}
                </code>
              </div>
            )}

            <ol className="list-decimal list-inside space-y-2.5 text-xs text-slate-700 leading-relaxed">
              <li>
                Sign into Chrome/Google as <b>isaiahsixtycreations@gmail.com</b> and open{' '}
                <a
                  href="https://script.google.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#8B5E34] font-bold underline"
                >
                  script.google.com
                </a>
                . Click <b>New project</b> and name it <b>Isaiah Sixty Creations Order Webhook</b>.
              </li>
              <li>
                Delete the default <code className="font-mono bg-slate-100 px-1 rounded">myFunction()</code> code, click <b>Copy Code.gs</b> above, paste the entire script into <code className="font-mono bg-slate-100 px-1 rounded">Code.gs</code>, and press <b>Save</b>.
              </li>
              <li>
                In the left sidebar, click <b>Project Settings</b> (gear icon) → scroll to <b>Script Properties</b> → click <b>Add script property</b>:
                <span className="block mt-1 ml-5 font-mono text-[11px] bg-slate-50 border border-slate-200 rounded-lg p-2">
                  Property: <b>WEBHOOK_SECRET</b> &nbsp;|&nbsp; Value: <b>&lt;your generated random secret&gt;</b>
                </span>
              </li>
              <li>
                Click <b>Deploy → New deployment</b> → gear icon → choose <b>Web app</b>:
                <span className="block mt-1 ml-5 text-slate-600">
                  • Execute as: <b>Me (isaiahsixtycreations@gmail.com)</b>
                  <br />
                  • Who has access: <b>Anyone</b>
                </span>
                Click <b>Deploy</b>, approve the one-time Google Sheets / Calendar / Gmail permission prompt, and copy the resulting <b>Web app URL</b> (<code className="font-mono bg-slate-100 px-1 rounded">https://script.google.com/macros/s/.../exec</code>).
              </li>
              <li>
                Add these three server environment variables in Hostinger (or your hosting provider) and restart the app:
                <div className="mt-1.5 ml-5 font-mono text-[11px] bg-slate-900 text-slate-100 rounded-lg p-3 space-y-1">
                  <div>APPS_SCRIPT_WEBHOOK_URL=https://script.google.com/macros/s/.../exec</div>
                  <div>APPS_SCRIPT_WEBHOOK_SECRET=&lt;same secret from step 3&gt;</div>
                  <div>ADMIN_PASSWORD=&lt;your chosen admin portal password&gt;</div>
                </div>
                Then return here and click <b>Test Webhook Connection</b>.
              </li>
            </ol>

            <details className="border border-slate-200 rounded-xl overflow-hidden">
              <summary className="px-4 py-2.5 bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer hover:bg-slate-100">
                Preview google-apps-script/Code.gs ({appsScriptCode.split('\n').length} lines)
              </summary>
              <pre className="p-4 bg-slate-950 text-slate-100 text-[11px] font-mono overflow-x-auto max-h-72 overflow-y-auto leading-relaxed">
                {appsScriptCode}
              </pre>
            </details>
          </div>
        )}

        {/* ORDER LOGS GRID */}
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-6 py-5 border-b border-slate-200 flex items-center justify-between">
            <div>
              <h2 className="text-base font-bold text-slate-900">Recent Customer Submissions</h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Real-time order log with automatic Sheets, Calendar, and Gmail sync status
              </p>
            </div>
            <button
              type="button"
              onClick={() => fetchOrders()}
              disabled={isLoadingOrders}
              className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 transition-colors bg-white disabled:opacity-50 cursor-pointer"
              title="Refresh orders"
            >
              <RefreshCw className={`w-4 h-4 ${isLoadingOrders ? 'animate-spin' : ''}`} />
            </button>
          </div>

          {isLoadingOrders ? (
            <div className="py-12 text-center">
              <RefreshCw className="w-8 h-8 animate-spin text-[#8B5E34] mx-auto" />
              <p className="text-xs text-slate-400 mt-3 font-semibold">Loading orders history...</p>
            </div>
          ) : orders.length === 0 ? (
            <div className="py-12 text-center space-y-3">
              <Database className="w-12 h-12 text-slate-300 mx-auto" />
              <p className="text-sm font-bold text-slate-500">No catering orders registered yet.</p>
              <p className="text-xs text-slate-400">Customer checkouts will automatically log here.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 text-xs font-semibold">
                    <th className="px-6 py-3.5">Order Info</th>
                    <th className="px-6 py-3.5">Date & Time</th>
                    <th className="px-6 py-3.5">Total Amount</th>
                    <th className="px-6 py-3.5">Google Sync</th>
                    <th className="px-6 py-3.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-slate-700 text-sm">
                  {orders.map((order) => {
                    const isExpanded = expandedOrderId === order.id;
                    const formattedDate = new Date(order.createdAt).toLocaleString();
                    const isSynced = order.syncStatus === 'synced';

                    return (
                      <React.Fragment key={order.id}>
                        <tr className={`hover:bg-slate-50/50 transition-colors ${isExpanded ? 'bg-slate-50/20' : ''}`}>
                          <td className="px-6 py-4">
                            <div className="font-bold text-slate-900">{order.id}</div>
                            <div className="text-xs text-slate-500 mt-0.5">{order.customerName}</div>
                            <div className="text-[10px] font-semibold text-[#8B5E34] uppercase tracking-wide mt-1">
                              {order.orderType}
                            </div>
                          </td>

                          <td className="px-6 py-4">
                            <div className="font-medium text-slate-800">{order.eventDate}</div>
                            <div className="text-xs text-slate-500 mt-0.5">@ {order.eventTime}</div>
                          </td>

                          <td className="px-6 py-4">
                            <div className="font-bold text-slate-900">${Number(order.amountPaid || 0).toFixed(2)}</div>
                            <div className="text-[10px] font-bold text-emerald-700 mt-1 uppercase">
                              {order.paymentStatus}
                            </div>
                          </td>

                          <td className="px-6 py-4">
                            {isSynced ? (
                              <div className="flex items-center gap-3">
                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-100 px-2 py-0.5 rounded-full">
                                  <CheckCircle className="w-3.5 h-3.5 text-emerald-500" />
                                  Synced
                                </span>
                                <div className="flex items-center gap-1.5 text-slate-400">
                                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" title="Sheets Synced" />
                                  <CalendarIcon className="w-3.5 h-3.5 text-blue-600" title="Calendar Booked" />
                                  <Mail className="w-3.5 h-3.5 text-[#8B5E34]" title="Gmail Receipt Sent" />
                                </div>
                              </div>
                            ) : (
                              <div className="space-y-1">
                                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-700 bg-amber-50 border border-amber-100 px-2 py-0.5 rounded-full">
                                  <XCircle className="w-3.5 h-3.5 text-amber-500" />
                                  Pending Sync
                                </span>
                                {order.syncError && (
                                  <div className="text-[10px] text-rose-600 max-w-xs truncate font-medium" title={order.syncError}>
                                    {order.syncError}
                                  </div>
                                )}
                              </div>
                            )}
                          </td>

                          <td className="px-6 py-4 text-right">
                            <div className="flex items-center justify-end gap-2">
                              {!isSynced && (
                                <button
                                  type="button"
                                  onClick={() => handleSyncOrder(order.id)}
                                  disabled={isSyncingOrderId === order.id}
                                  className="inline-flex items-center gap-1 bg-amber-500 hover:bg-amber-600 disabled:bg-amber-300 text-white text-xs font-bold px-3 py-1.5 rounded-lg transition-colors shadow-sm cursor-pointer"
                                >
                                  <RefreshCw className={`w-3 h-3 ${isSyncingOrderId === order.id ? 'animate-spin' : ''}`} />
                                  <span>Sync</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setExpandedOrderId(isExpanded ? null : order.id)}
                                className="p-1.5 rounded-lg border border-slate-200 hover:bg-slate-50 text-slate-600 transition-colors bg-white cursor-pointer"
                              >
                                {isExpanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                              </button>
                            </div>
                          </td>
                        </tr>

                        {isExpanded && (
                          <tr className="bg-slate-50/40 border-l-4 border-l-[#8B5E34]">
                            <td colSpan={5} className="px-6 py-4">
                              <div className="grid grid-cols-1 md:grid-cols-2 gap-6 text-xs text-slate-600">
                                <div>
                                  <p className="font-bold text-slate-900 text-sm mb-2">Customer Details</p>
                                  <p className="mt-1">
                                    <b>Name:</b> {order.customerName}
                                  </p>
                                  <p className="mt-1">
                                    <b>Email:</b> {order.customerEmail}
                                  </p>
                                  <p className="mt-1">
                                    <b>Phone:</b> {order.customerPhone}
                                  </p>
                                  {order.deliveryAddress && (
                                    <p className="mt-1">
                                      <b>Address:</b> {order.deliveryAddress}
                                    </p>
                                  )}
                                  {typeof order.shippingFee === 'number' && (
                                    <p className="mt-1">
                                      <b>Shipping Charge:</b>{' '}
                                      {order.shippingFee === 0 ? 'FREE ($0.00)' : `$${order.shippingFee.toFixed(2)}`}
                                    </p>
                                  )}
                                  {order.isChicagoLocalPickup && (
                                    <div className="mt-2 p-2.5 bg-amber-50 border border-amber-200 rounded-lg text-amber-900">
                                      <p className="font-bold text-[11px] uppercase">Chicago Local Pickup (Backend)</p>
                                      <p className="text-[11px] mt-0.5">
                                        {order.pickupAddressNote ||
                                          'All pickups are local; pickup address will be sent when order is confirmed.'}
                                      </p>
                                    </div>
                                  )}
                                  {order.interacRefNumber && (
                                    <p className="mt-1">
                                      <b>Interac Ref Number:</b>{' '}
                                      <span className="font-mono font-semibold text-slate-800">
                                        {order.interacRefNumber}
                                      </span>
                                    </p>
                                  )}
                                  <p className="mt-1">
                                    <b>Logged In System:</b> {formattedDate}
                                  </p>
                                </div>
                                <div>
                                  <p className="font-bold text-slate-900 text-sm mb-2">Ordered Menu Items</p>
                                  <pre className="font-mono text-slate-700 bg-white border border-slate-200 p-3 rounded-lg max-h-40 overflow-y-auto whitespace-pre-wrap font-sans leading-relaxed">
                                    {order.items}
                                  </pre>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
