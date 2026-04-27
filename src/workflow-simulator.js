require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") });

const axios = require("axios");

const DD_SITE = process.env.DD_SITE || "datadoghq.com";
const SPLUNK_HEC_URL = process.env.SPLUNK_HEC_URL || "http://localhost:8088";
const SPLUNK_HEC_TOKEN = process.env.SPLUNK_HEC_TOKEN || "test-token-123";

function buildWorkflowPayload(overrides = {}) {
  const defaults = {
    id: "sim-signal-wf-001",
    message:
      "Impossible Travel: admin@corp.io logged in from US and RU within 5 minutes",
    severity: "critical",
    timestamp: new Date().toISOString(),
    tags: ["security:attack", "env:production", "source:cloudtrail"],
    rule_id: "rule-wf-001",
    rule_name: "Impossible Travel Activity",
  };

  return { ...defaults, ...overrides };
}

function workflowPayloadToHec(wfPayload) {
  const ts = wfPayload.timestamp
    ? Math.floor(new Date(wfPayload.timestamp).getTime() / 1000)
    : Math.floor(Date.now() / 1000);

  return {
    time: ts,
    host: "datadog",
    source: "datadog:cloud-siem",
    sourcetype: "datadog:security:signal",
    event: {
      signal_id: wfPayload.id,
      title: (wfPayload.message || "Untitled").split("\n")[0],
      severity: wfPayload.severity || "unknown",
      rule_id: wfPayload.rule_id || null,
      rule_name: wfPayload.rule_name || null,
      tags: wfPayload.tags || [],
      url: `https://app.${DD_SITE}/security/signals/${wfPayload.id}`,
      raw_attributes: wfPayload,
    },
  };
}

async function sendToHec(hecPayload, hecUrl) {
  const url = hecUrl || SPLUNK_HEC_URL;
  const res = await axios.post(`${url}/services/collector/event`, hecPayload, {
    headers: {
      Authorization: `Splunk ${SPLUNK_HEC_TOKEN}`,
      "Content-Type": "application/json",
    },
  });
  return res.data;
}

async function run(options = {}) {
  const hecUrl = options.hecUrl || SPLUNK_HEC_URL;
  const payload = options.payload || buildWorkflowPayload(options.overrides);

  console.log("[Workflow-Sim] Simulating Datadog Workflow HTTP action");
  console.log(
    `[Workflow-Sim] Signal: id=${payload.id} severity=${payload.severity}`
  );

  const hecPayload = workflowPayloadToHec(payload);

  try {
    const result = await sendToHec(hecPayload, hecUrl);
    console.log(`[Workflow-Sim] OK  -> forwarded to HEC (${result.text})`);
    return { success: true, hecResponse: result };
  } catch (err) {
    console.error(`[Workflow-Sim] FAIL -> ${err.message}`);
    return { success: false, error: err.message };
  }
}

if (require.main === module) {
  run();
}

module.exports = { run, buildWorkflowPayload, workflowPayloadToHec, sendToHec };
