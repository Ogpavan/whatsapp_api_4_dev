const express = require("express");
const bodyParser = require("body-parser");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const multer = require("multer");
const upload = multer({ storage: multer.memoryStorage() });

const {
  startSession,
  sendMessage,
  getQR,
  listSessions,
  getSessionStatus,
  getContacts,
} = require("./services/whatsapp");

const app = express();
app.use(bodyParser.json());

// ✅ Key storage file
const KEYS_FILE = path.join(__dirname, "keys.json");

// ✅ Load existing keys from file or create default one
let validApiKeys = new Set();
if (fs.existsSync(KEYS_FILE)) {
  validApiKeys = new Set(JSON.parse(fs.readFileSync(KEYS_FILE, "utf8")));
  console.log("🔑 Loaded API keys from file");
} else {
  validApiKeys = new Set(["my-master-key"]);
  fs.writeFileSync(KEYS_FILE, JSON.stringify([...validApiKeys], null, 2));
  console.log("🗝️ Created new keys.json with master key");
}

// ✅ Save updated keys to file
function saveKeys() {
  fs.writeFileSync(KEYS_FILE, JSON.stringify([...validApiKeys], null, 2));
}

// ✅ Middleware to validate API key
app.use((req, res, next) => {
  if (
    req.path === "/generate-api-key" ||
    req.path === "/incoming-message" // <-- allow webhook without API key
  ) {
    return next();
  }

  const key = req.headers["x-api-key"];
  if (!key || !validApiKeys.has(key)) {
    return res.status(401).json({ error: "Invalid or missing API key" });
  }
  next();
});

/**
 * 🟢 Generate new API key
 * Requires master key in headers (x-master-key)
 */
app.post("/generate-api-key", (req, res) => {
  const masterKey = req.headers["x-master-key"];
  if (masterKey !== "my-master-key")
    return res.status(403).json({ error: "Invalid master key" });

  const newKey = crypto.randomBytes(32).toString("hex");
  validApiKeys.add(newKey);
  saveKeys();

  console.log(`🔑 New API key generated: ${newKey}`);
  res.json({ apiKey: newKey });
});

// 🟢 Start a new WhatsApp session
app.post("/start-session", async (req, res) => {
  try {
    const { sessionId } = req.body;
    if (!sessionId)
      return res.status(400).send({ error: "sessionId required" });

    await startSession(sessionId);
    res.send({ message: `Session '${sessionId}' started.` });
  } catch (err) {
    res.status(500).send({ error: err.message });
  }
});

// 🟢 Get QR (Base64)
app.post("/qr", (req, res) => {
  try {
    const { sessionId } = req.body;
    if (!sessionId)
      return res.status(400).send({ error: "sessionId required" });

    const qr = getQR(sessionId);
    if (!qr)
      return res
        .status(404)
        .send({ error: "QR not found or already connected" });

    res.send({ sessionId, qr });
  } catch (err) {
    res.status(500).send({ error: err.message });
  }
});

// 🟢 Send message (supports text, file, or media URL)
app.post("/send-message", upload.single("file"), async (req, res) => {
  try {
    const { sessionId, number, message, caption, mediaUrl } = req.body;
    const file = req.file;

    if (!sessionId || !number)
      return res
        .status(400)
        .send({ error: "sessionId and number are required" });

    const response = await sendMessage(
      sessionId,
      number,
      message,
      mediaUrl,
      caption,
      file
    );
    res.send(response);
  } catch (err) {
    res.status(500).send({ error: err.message });
  }
});

// 🟢 List all active sessions
app.post("/sessions", (req, res) => {
  res.send({ sessions: listSessions() });
});

// 🟢 Get session status
app.post("/session-status", (req, res) => {
  try {
    const { sessionId } = req.body;
    if (!sessionId)
      return res.status(400).send({ error: "sessionId required" });
    const status = getSessionStatus(sessionId);
    res.send(status);
  } catch (err) {
    res.status(500).send({ error: err.message });
  }
});

// 🟢 Get contacts
app.post("/get-contacts", async (req, res) => {
  try {
    const { sessionId } = req.body;
    if (!sessionId)
      return res.status(400).send({ error: "sessionId required" });

    const contacts = await getContacts(sessionId);
    res.send({ sessionId, total: contacts.length, contacts });
  } catch (err) {
    res.status(500).send({ error: err.message });
  }
});

app.post("/incoming-message", (req, res) => {
  console.log("📩 New incoming message:", req.body);
  res.sendStatus(200);
});

app.listen(5000, () =>
  console.log("✅ Server running on http://localhost:5000")
);
