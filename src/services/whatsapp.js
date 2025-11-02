const fs = require("fs");
const path = require("path");
const Pino = require("pino");
const axios = require("axios");
const qrcode = require("qrcode");
const {
  default: makeWASocket,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  jidNormalizedUser,
  DisconnectReason,
} = require("@whiskeysockets/baileys");

const SESSIONS_DIR = path.join(__dirname, "../../sessions");
if (!fs.existsSync(SESSIONS_DIR))
  fs.mkdirSync(SESSIONS_DIR, { recursive: true });

const sessions = {}; // Active connections
const qrCodes = {}; // QR for each session
const WEBHOOK_URL = "http://localhost:5000/incoming-message"; // 🔹 change this if webhook is remote

async function startSession(sessionId) {
  if (!sessionId) throw new Error("sessionId is required");

  const sessionPath = path.join(SESSIONS_DIR, sessionId);
  if (!fs.existsSync(sessionPath))
    fs.mkdirSync(sessionPath, { recursive: true });

  const { state, saveCreds } = await useMultiFileAuthState(sessionPath);
  const { version } = await fetchLatestBaileysVersion();

  console.log(`🚀 Starting WhatsApp session: ${sessionId}`);

  const sock = makeWASocket({
    logger: Pino({ level: "silent" }),
    printQRInTerminal: false,
    auth: state,
    version,
  });

  sessions[sessionId] = sock;

  sock.ev.on("creds.update", saveCreds);

  // 🟡 QR event
  sock.ev.on("connection.update", async (update) => {
    const { connection, qr, lastDisconnect } = update;

    if (qr) {
      const qrBase64 = await qrcode.toDataURL(qr);
      qrCodes[sessionId] = qrBase64;
      console.log(`📱 [${sessionId}] QR generated — waiting for scan`);
    }

    if (connection === "open") {
      console.log(`✅ [${sessionId}] Connected successfully!`);
      delete qrCodes[sessionId];
    }

    if (connection === "close") {
      const reason = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = reason !== DisconnectReason.loggedOut;
      console.log(
        `⚠️ [${sessionId}] Connection closed (${reason}), reconnect: ${shouldReconnect}`
      );

      if (shouldReconnect) {
        setTimeout(() => startSession(sessionId), 5000);
      } else {
        console.log(`🔒 [${sessionId}] Session expired, deleting auth folder`);
        fs.rmSync(sessionPath, { recursive: true, force: true });
        delete sessions[sessionId];
      }
    }
  });

  // 🟢 Listen for new incoming messages
  sock.ev.on("messages.upsert", async (m) => {
    const msg = m.messages[0];
    if (!msg.message) return;

    const from = msg.key.remoteJid;
    const text =
      msg.message.conversation ||
      msg.message.extendedTextMessage?.text ||
      msg.message?.imageMessage?.caption ||
      "";

    // Ignore status broadcasts
    if (from.endsWith("@g.us") || from === "status@broadcast") return;

    console.log(`💬 [${sessionId}] Message from ${from}: ${text}`);

    // 🔹 Send message details to webhook
    try {
      await axios.post(WEBHOOK_URL, {
        sessionId,
        from,
        text,
        timestamp: msg.messageTimestamp,
      });
      console.log(`📤 [${sessionId}] Message sent to webhook`);
    } catch (err) {
      console.error(`❌ [${sessionId}] Webhook failed:`, err.message);
    }
  });

  return sock;
}

// 🟢 Get QR
function getQR(sessionId) {
  return qrCodes[sessionId] || null;
}

// 🟢 Send message
async function sendMessage(
  sessionId,
  number,
  message,
  mediaUrl,
  caption,
  file
) {
  const sock = sessions[sessionId];
  if (!sock) throw new Error(`Session ${sessionId} not found. Start it first.`);

  const jid = jidNormalizedUser(
    number.includes("@s.whatsapp.net") ? number : `${number}@s.whatsapp.net`
  );

  // File via FormData
  if (file) {
    const mimeType = file.mimetype;
    const buffer = file.buffer;

    let mediaType = "document";
    if (mimeType.startsWith("image/")) mediaType = "image";
    else if (mimeType.startsWith("video/")) mediaType = "video";
    else if (mimeType === "application/pdf") mediaType = "document";

    const msg = {};
    msg[mediaType] = buffer;
    if (caption || message) msg.caption = caption || message;

    await sock.sendMessage(jid, msg);
    console.log(`📎 [${sessionId}] Sent ${mediaType} file to ${jid}`);
    return { to: jid, type: mediaType, caption: caption || message };
  }

  // Media URL
  if (mediaUrl) {
    const response = await axios.get(mediaUrl, { responseType: "arraybuffer" });
    const mimeType = response.headers["content-type"];
    const buffer = Buffer.from(response.data);

    let mediaType = "document";
    if (mimeType.startsWith("image/")) mediaType = "image";
    else if (mimeType.startsWith("video/")) mediaType = "video";
    else if (mimeType === "application/pdf") mediaType = "document";

    const msg = {};
    msg[mediaType] = buffer;
    if (caption || message) msg.caption = caption || message;

    await sock.sendMessage(jid, msg);
    console.log(`📎 [${sessionId}] Sent ${mediaType} via URL to ${jid}`);
    return { to: jid, type: mediaType, caption: caption || message };
  }

  // Plain text
  if (message) {
    await sock.sendMessage(jid, { text: message });
    console.log(`📤 [${sessionId}] Text sent to ${jid}: ${message}`);
    return { to: jid, message };
  }

  throw new Error("No message, file, or mediaUrl provided");
}

// 🟢 List all sessions
function listSessions() {
  return Object.keys(sessions);
}

// 🟢 Session status
function getSessionStatus(sessionId) {
  const sock = sessions[sessionId];
  if (!sock) return { status: "not_started" };
  if (qrCodes[sessionId]) return { status: "waiting_qr" };
  if (sock.user && sock.user.id) return { status: "connected" };
  return { status: "unknown" };
}

// 🟢 Get all contacts
async function getContacts(sessionId) {
  const sock = sessions[sessionId];
  if (!sock) throw new Error(`Session ${sessionId} not found`);

  const contactsMap = sock.store?.contacts || {};
  const contacts = Object.values(contactsMap);

  const formatted = contacts.map((c) => ({
    id: c.id,
    name: c.notify || c.name || c.id?.split("@")[0],
  }));

  console.log(`📇 [${sessionId}] Found ${formatted.length} contacts`);
  return formatted;
}

module.exports = {
  startSession,
  sendMessage,
  getQR,
  listSessions,
  getSessionStatus,
  getContacts,
};
