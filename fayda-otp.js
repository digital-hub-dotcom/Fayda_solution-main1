// Vercel Serverless Function: /api/fayda-otp (v456 — CommonJS, zero ESM config needed)
// Fetches the EXACT ORIGINAL official binary PDF from https://otp.affiliate.pro.et/api/v1/verify-otp.
// Reads API key from:
//   1. Vercel Environment Variable: FAYDA_API_KEY (or FAYDA_OTP_API_KEY)
//   2. Optional Supabase server-side fallback if SUPABASE_SERVICE_ROLE_KEY is set on Vercel.

const DEFAULT_BASE = "https://otp.affiliate.pro.et/api/v1";
const DEFAULT_API_KEY = "fayda_f1a5129ad4de4e940c8f51643413a5d8499d6ce511ddb086";
const DEFAULT_SB_URL = "https://uspcpkohblqmijsdhokg.supabase.co";

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "authorization, apikey, content-type, x-api-key");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
}

async function fetchTimed(url, init, ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } finally {
    clearTimeout(t);
  }
}

async function readSupabaseSecret(secKey, vaultKey) {
  const sbUrl = (process.env.SUPABASE_URL || DEFAULT_SB_URL).replace(/\/+$/, "");
  const srvKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!sbUrl || !srvKey) return "";
  const hdrs = { apikey: srvKey, Authorization: `Bearer ${srvKey}` };
  try {
    const r1 = await fetchTimed(`${sbUrl}/rest/v1/fayda_secrets?key=eq.${encodeURIComponent(secKey)}&select=value&limit=1`, { headers: hdrs }, 6000);
    if (r1.ok) {
      const rows = await r1.json();
      if (Array.isArray(rows) && rows[0] && typeof rows[0].value === "string" && rows[0].value.trim()) {
        return rows[0].value.trim();
      }
    }
  } catch (_) {}
  try {
    const r2 = await fetchTimed(`${sbUrl}/rest/v1/fayda_admin_secrets?key_name=eq.${encodeURIComponent(vaultKey)}&select=secret_value&limit=1`, { headers: hdrs }, 6000);
    if (r2.ok) {
      const rows = await r2.json();
      if (Array.isArray(rows) && rows[0] && typeof rows[0].secret_value === "string" && rows[0].secret_value.trim()) {
        return rows[0].secret_value.trim();
      }
    }
  } catch (_) {}
  return "";
}

module.exports = async function handler(req, res) {
  setCors(res);
  if (req.method === "OPTIONS") return res.status(200).end();
  if (req.method !== "POST" && req.method !== "GET") return res.status(405).json({ error: "Method not allowed", code: 405 });

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (_) { body = {}; }
  }
  if (!body || typeof body !== "object") body = {};

  const envKey = (process.env.FAYDA_API_KEY || process.env.FAYDA_OTP_API_KEY || "").trim();
  const dbKey = envKey ? "" : (await readSupabaseSecret("fayda_otp_api_key", "FAYDA_OTP_API_KEY"));
  const apiKey = envKey || dbKey || DEFAULT_API_KEY;
  const keySource = envKey ? "vercel_env" : (dbKey ? "supabase_admin" : (DEFAULT_API_KEY ? "server_default" : "none"));
  const base = (
    (process.env.FAYDA_API_BASE || process.env.FAYDA_OTP_API_BASE || "").trim() ||
    (await readSupabaseSecret("fayda_otp_api_base", "FAYDA_OTP_API_BASE")) ||
    DEFAULT_BASE
  ).replace(/\/+$/, "");

  const action = req.method === "GET" ? "health" : String(body.action || "").trim();

  if (action === "health") {
    return res.status(200).json({
      ok: Boolean(apiKey),
      configured: Boolean(apiKey),
      proxy: "vercel",
      keySource,
      base,
      version: "v456",
      mode: "official_binary_pdf_only",
    });
  }

  if (!apiKey) {
    return res.status(503).json({
      error: "FAYDA_API_KEY is not set in Vercel Environment Variables. Add FAYDA_API_KEY (or SUPABASE_SERVICE_ROLE_KEY) in Vercel -> Settings -> Environment Variables and redeploy, or deploy Supabase Edge Function fayda-otp.",
      code: 503,
      unconfigured: true,
    });
  }
  const headers = { "Content-Type": "application/json", "x-api-key": apiKey };

  try {
    if (action === "sendOtp") {
      const fanNumber = String(body.fanNumber || body.fan || "").replace(/\D/g, "");
      if (fanNumber.length !== 16) {
        return res.status(400).json({ error: "Enter a valid 16-digit FAN number.", code: 400 });
      }
      const r = await fetchTimed(`${base}/send-otp`, {
        method: "POST",
        headers,
        body: JSON.stringify({ fanNumber }),
      }, 55000);

      const text = await r.text();
      let j = null;
      try { j = JSON.parse(text); } catch (_) {}
      if (!r.ok || (j && j.success === false)) {
        return res.status(r.status >= 400 ? r.status : 400).json({
          error: (j && (j.message || j.error)) || text.slice(0, 200) || `OTP request failed (${r.status})`,
          code: r.status || 400,
        });
      }
      const session = String((j && (j.session ?? j.sessionId ?? j.data?.session)) ?? "");
      const phone = String((j && (j.phone ?? j.data?.phone)) ?? "");
      if (!session) return res.status(502).json({ error: "OTP API did not return a session token.", code: 502 });

      return res.status(200).json({
        ok: true,
        targetType: "fan",
        fanNumber,
        session,
        sessionId: session,
        phone,
        message: phone ? `OTP sent to ${phone}. Enter the 6-digit code.` : "OTP sent successfully.",
        data: j,
      });
    }

    if (action === "verifyOtp") {
      // Strictly call POST /verify-otp to fetch the ORIGINAL unmodified binary PDF from the API
      const session = String(body.session ?? body.sessionId ?? body.session_id ?? "");
      const fanNumber = String(body.fanNumber || body.fan || "").replace(/\D/g, "");
      const otp = String(body.otp || "").replace(/\s+/g, "");

      if (!session) return res.status(400).json({ error: "Missing session — request a new OTP first.", code: 400 });
      if (fanNumber.length !== 16) return res.status(400).json({ error: "Missing 16-digit fanNumber.", code: 400 });
      if (!/^\d{4,8}$/.test(otp)) return res.status(400).json({ error: "Enter a valid numeric OTP code.", code: 400 });

      const r = await fetchTimed(`${base}/verify-otp`, {
        method: "POST",
        headers,
        body: JSON.stringify({ otp, fanNumber, session }),
      }, 58000);

      const ct = (r.headers.get("content-type") || "").toLowerCase();
      const remHdr = r.headers.get("x-remaining-points");
      const buf = Buffer.from(await r.arrayBuffer());
      const isPdfBytes = buf.length > 100 && buf[0] === 0x25 && buf[1] === 0x50 && buf[2] === 0x44 && buf[3] === 0x46;

      if (r.status === 200 && (ct.includes("application/pdf") || isPdfBytes)) {
        const disp = r.headers.get("content-disposition") || "";
        const mFile = /filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i.exec(disp);
        const rawName = mFile ? decodeURIComponent(mFile[1].replace(/"/g, "").trim()) : `Fayda-${fanNumber}.pdf`;
        return res.status(200).json({
          ok: true,
          session,
          sessionId: session,
          targetType: "fan",
          fanNumber,
          format: "pdf",
          filename: rawName,
          remainingPoints: remHdr ? Number(remHdr) : null,
          pdf: buf.toString("base64"),
        });
      }

      const text = buf.toString("utf8");
      let j = null;
      try { j = JSON.parse(text); } catch (_) {}
      return res.status(r.status >= 400 ? r.status : 502).json({
        error: (j && (j.message || j.error)) || text.slice(0, 200) || `Verification failed — API did not return a PDF (HTTP ${r.status})`,
        code: r.status || 502,
      });
    }

    if (action === "balance") {
      const r = await fetchTimed(`${base}/balance`, {
        method: "GET",
        headers: { "x-api-key": apiKey, Accept: "application/json" },
      }, 25000);
      const j = await r.json().catch(() => null);
      if (!r.ok || !j) return res.status(r.status || 400).json({ error: (j && j.message) || `Balance error (${r.status})`, code: r.status || 400 });
      return res.status(200).json({ ok: true, ...j });
    }

    return res.status(400).json({ error: `Unknown action: ${action}`, code: 400 });
  } catch (err) {
    const msg = err && err.name === "AbortError"
      ? "Fayda OTP API timed out. Please try again."
      : ((err && err.message) || "Server proxy error");
    return res.status(504).json({ error: msg, code: 504 });
  }
};
