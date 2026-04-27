require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") });

const { client, v2 } = require("@datadog/datadog-api-client");
const axios = require("axios");
const fs = require("fs");
const path = require("path");

const DD_SITE = process.env.DD_SITE || "datadoghq.com";
const SPLUNK_HEC_URL = process.env.SPLUNK_HEC_URL || "http://localhost:8088";
const SPLUNK_HEC_TOKEN = process.env.SPLUNK_HEC_TOKEN || "test-token-123";
const DRY_RUN = process.env.DD_DRY_RUN === "true";

const STATE_FILE = path.resolve(__dirname, "../.state.json");
const FIXTURES_FILE = path.resolve(__dirname, "../fixtures/sample-signals.json");
const PAGE_LIMIT = 100;

function loadState() {
  if (fs.existsSync(STATE_FILE)) {
    return JSON.parse(fs.readFileSync(STATE_FILE, "utf-8"));
  }
  return { lastTimestamp: new Date(Date.now() - 5 * 60 * 1000).toISOString() };
}

function saveState(state) {
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function signalToHecEvent(signal) {
  const attrs = signal.attributes || {};
  const custom = attrs.custom || {};
  const ts = attrs.timestamp
    ? Math.floor(new Date(attrs.timestamp).getTime() / 1000)
    : Math.floor(Date.now() / 1000);

  const firstLine = (attrs.message || "Untitled").split("\n")[0];
  const severity =
    custom.severity ||
    (attrs.tags || []).find((t) => t.startsWith("security:")) ||
    "unknown";

  return {
    time: ts,
    host: "datadog",
    source: "datadog:cloud-siem",
    sourcetype: "datadog:security:signal",
    event: {
      signal_id: signal.id,
      title: firstLine,
      severity,
      rule_id: custom.workflow?.rule?.id || null,
      rule_name: custom.workflow?.rule?.name || null,
      tags: attrs.tags || [],
      url: `https://app.${DD_SITE}/security/signals/${signal.id}`,
      raw_attributes: attrs,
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

async function fetchSignalsDryRun() {
  console.log("[Poller] DRY_RUN — loading signals from fixtures/sample-signals.json");
  const data = JSON.parse(fs.readFileSync(FIXTURES_FILE, "utf-8"));
  return data.data || [];
}

async function fetchSignalsLive(fromTimestamp) {
  const configuration = client.createConfiguration();
  configuration.setServerVariables({ site: DD_SITE });
  const api = new v2.SecurityMonitoringApi(configuration);

  const params = {
    body: {
      filter: {
        query: "status:open AND (severity:critical OR severity:high)",
        from: new Date(fromTimestamp),
        to: new Date(),
      },
      sort: "timestamp",
      page: { limit: PAGE_LIMIT },
    },
  };

  let response;
  try {
    response = await api.searchSecurityMonitoringSignals(params);
  } catch (err) {
    const status = err.code || err.httpStatusCode || err.status;
    if (status === 403) {
      console.error("[Poller] 403 Forbidden — check DD_API_KEY / DD_APP_KEY permissions");
      process.exit(1);
    }
    if (status === 429) {
      console.error("[Poller] 429 Rate limited — back off and retry later");
      process.exit(1);
    }
    console.error(`[Poller] Datadog API error (status=${status}): ${err.message || err}`);
    process.exit(1);
  }

  return response.data || [];
}

async function run(options = {}) {
  const hecUrl = options.hecUrl || SPLUNK_HEC_URL;
  const dryRun = options.dryRun !== undefined ? options.dryRun : DRY_RUN;

  const state = loadState();
  console.log(`[Poller] Fetching signals newer than ${state.lastTimestamp}`);

  const signals = dryRun
    ? await fetchSignalsDryRun()
    : await fetchSignalsLive(state.lastTimestamp);

  console.log(`[Poller] Found ${signals.length} signal(s)`);

  if (signals.length === 0) {
    console.log("[Poller] Nothing to forward");
    return { forwarded: 0, total: 0 };
  }

  let latestTimestamp = state.lastTimestamp;
  let successCount = 0;

  for (const signal of signals) {
    const hecPayload = signalToHecEvent(signal);
    try {
      await sendToHec(hecPayload, hecUrl);
      console.log(
        `[Poller] OK  -> ${signal.id} (${hecPayload.event.severity})`
      );
      successCount++;
    } catch (err) {
      console.error(
        `[Poller] FAIL -> ${signal.id}: ${err.message}`
      );
    }

    const signalTs =
      signal.attributes?.timestamp || state.lastTimestamp;
    const signalTsStr =
      typeof signalTs === "string" ? signalTs : new Date(signalTs).toISOString();
    if (signalTsStr > latestTimestamp) {
      latestTimestamp = signalTsStr;
    }
  }

  if (successCount === signals.length) {
    const nextTimestamp = new Date(
      new Date(latestTimestamp).getTime() + 1
    ).toISOString();
    saveState({ lastTimestamp: nextTimestamp });
    console.log(`[Poller] State updated — next cursor: ${nextTimestamp}`);
  } else {
    console.log(
      `[Poller] Partial failure (${successCount}/${signals.length}) — state NOT updated`
    );
  }

  console.log(`[Poller] Done — ${successCount}/${signals.length} forwarded`);
  return { forwarded: successCount, total: signals.length };
}

if (require.main === module) {
  run();
}

module.exports = { run, signalToHecEvent, sendToHec };
