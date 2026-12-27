// Vercel Serverless Function: /api/telegram (v454)
// Handles Customer "Telegram Backup" (sendDocument) & "Transfer to Telegram" (sendDocument).
// Reads TELEGRAM_BOT_TOKEN from Vercel Environment Variables OR Supabase fayda_secrets (Admin Settings).

const DEFAULT_SB_URL = "https://uspcpkohblqmijsdhokg.supabase.co";

function setCors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "authorization, apikey, content-type");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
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
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed", code: 405 });

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch (_) { body = {}; }
  }
  if (!body || typeof body !== "object") body = {};

  const botToken = (
    (process.env.TELEGRAM_BOT_TOKEN || "").trim() ||
    (await readSupabaseSecret("telegram_bot_token", "TELEGRAM_BOT_TOKEN"))
  );

  if (!botToken) {
    return res.status(503).json({
      error: "Telegram Bot Token is not configured on the server yet.",
      code: 503,
      unconfigured: true,
    });
  }

  const action = String(body.action || "").trim();
  const chatId = String(body.chatId || "").trim();

  if (!chatId) {
    return res.status(400).json({ error: "Enter a numeric Telegram Chat ID (get yours from @userinfobot).", code: 400 });
  }
  if (!/^-?\d{5,20}$/.test(chatId) && !chatId.startsWith("@")) {
    return res.status(400).json({
      error: "Telegram Bot API requires your numeric Chat ID (e.g. 5123456789 from @userinfobot), not a personal username.",
      code: 400,
    });
  }

  try {
    if (action === "telegramBackup") {
      const backupObj = body.backup || {
        email: body.email || "",
        count: body.count || 0,
        bal: body.bal || null,
        exportedAt: new Date().toISOString(),
      };
      const jsonText = JSON.stringify(backupObj, null, 2);
      const fd = new FormData();
      fd.append("chat_id", chatId);
      fd.append("caption", `Fayda Backup (${body.count || 0} records)`);
      fd.append("document", new Blob([jsonText], { type: "application/json" }), `fayda_backup_${Date.now()}.json`);

      const r = await fetchTimed(`https://api.telegram.org/bot${botToken}/sendDocument`, { method: "POST", body: fd }, 25000);
      const j = await r.json().catch(() => null);
      if (!r.ok || !j || !j.ok) {
        return res.status(400).json({
          error: (j && j.description) || `Telegram API error (${r.status}). Make sure you started the bot first.`,
          code: 400,
        });
      }
      return res.status(200).json({ ok: true });
    }

    if (action === "transferTelegram") {
      const imgStr = String(body.img || "");
      const m = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(imgStr);
      if (!m) {
        return res.status(400).json({ error: "No valid ID card image found to transfer.", code: 400 });
      }
      const mime = m[1];
      const ext = mime.includes("png") ? "png" : "jpg";
      const buf = Buffer.from(m[2], "base64");
      const fname = String(body.file || "fayda_id").replace(/[^a-zA-Z0-9._-]/g, "_") + "." + ext;

      const fd = new FormData();
      fd.append("chat_id", chatId);
      fd.append("caption", `Fayda ID Card — ${body.fcn || fname}`);
      fd.append("document", new Blob([buf], { type: mime }), fname);

      const r = await fetchTimed(`https://api.telegram.org/bot${botToken}/sendDocument`, { method: "POST", body: fd }, 30000);
      const j = await r.json().catch(() => null);
      if (!r.ok || !j || !j.ok) {
        return res.status(400).json({
          error: (j && j.description) || `Telegram API error (${r.status}). Make sure you started the bot first.`,
          code: 400,
        });
      }
      return res.status(200).json({ ok: true });
    }

    return res.status(400).json({ error: `Unknown Telegram action: ${action}`, code: 400 });
  } catch (err) {
    return res.status(504).json({ error: (err && err.message) || "Telegram transfer failed", code: 504 });
  }
};
