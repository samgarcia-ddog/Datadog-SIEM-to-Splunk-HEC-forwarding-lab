require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") });

const express = require("express");

const app = express();
const HEC_TOKEN = process.env.SPLUNK_HEC_TOKEN || "test-token-123";
const events = [];

app.use(express.json({ type: "application/json" }));
app.use(express.text({ type: "*/*" }));

function validateAuth(req, res) {
  const auth = req.headers.authorization;
  if (!auth || auth !== `Splunk ${HEC_TOKEN}`) {
    const got = auth ? auth.split(" ")[0] : "none";
    console.log(`[HEC] 401 REJECTED — expected "Splunk <token>", got "${got}"`);
    res.status(401).json({ text: "Invalid token", code: 4 });
    return false;
  }
  return true;
}

function storeEvent(payload) {
  const entry = { receivedAt: new Date().toISOString(), payload };
  events.push(entry);
  const evt = payload.event || {};
  const title = typeof evt === "object" ? evt.title || "—" : String(evt).slice(0, 60);
  const severity = typeof evt === "object" ? evt.severity || "?" : "?";
  console.log(`[HEC] ${new Date().toISOString()} | severity=${severity} | ${title}`);
}

app.post("/services/collector/event", (req, res) => {
  if (!validateAuth(req, res)) return;

  const payload = typeof req.body === "string" ? JSON.parse(req.body) : req.body;
  storeEvent(payload);
  res.json({ text: "Success", code: 0 });
});

app.post("/services/collector", (req, res) => {
  if (!validateAuth(req, res)) return;

  const raw = typeof req.body === "string" ? req.body : JSON.stringify(req.body);
  const lines = raw.split("\n").filter((l) => l.trim());
  for (const line of lines) {
    try {
      storeEvent(JSON.parse(line));
    } catch (err) {
      console.log(`[HEC] Skipped malformed NDJSON line: ${err.message}`);
    }
  }
  res.json({ text: "Success", code: 0 });
});

app.get("/events", (_req, res) => {
  res.json({ count: events.length, events });
});

app.delete("/events", (_req, res) => {
  events.length = 0;
  res.json({ text: "Cleared", count: 0 });
});

function start(port) {
  return new Promise((resolve) => {
    const server = app.listen(port || 8088, () => {
      const addr = server.address();
      console.log(`[HEC] Mock Splunk HEC listening on http://localhost:${addr.port}`);
      console.log(`[HEC] Token: ${HEC_TOKEN}`);
      console.log(`[HEC] POST /services/collector/event  — single event`);
      console.log(`[HEC] POST /services/collector         — batched NDJSON`);
      console.log(`[HEC] GET  /events                     — view received`);
      console.log(`[HEC] DELETE /events                   — clear`);
      resolve(server);
    });
  });
}

if (require.main === module) {
  start();
}

module.exports = { start };
