require("dotenv").config({ path: require("path").resolve(__dirname, "../.env") });

const axios = require("axios");
const chalk = require("chalk");
const { start: startHec } = require("./mock-hec");

const results = [];

function pass(name, detail) {
  results.push({ name, passed: true });
  console.log(`  ${chalk.green("PASS")} ${name}${detail ? chalk.gray(" — " + detail) : ""}`);
}

function fail(name, detail) {
  results.push({ name, passed: false });
  console.log(`  ${chalk.red("FAIL")} ${name}${detail ? chalk.gray(" — " + detail) : ""}`);
}

async function getEvents(baseUrl) {
  const res = await axios.get(`${baseUrl}/events`);
  return res.data;
}

async function clearEvents(baseUrl) {
  await axios.delete(`${baseUrl}/events`);
}

async function testWorkflowSimulator(baseUrl) {
  console.log(chalk.cyan("\n--- Option B: Workflow Simulator ---"));

  const { run } = require("./workflow-simulator");

  const criticalResult = await run({
    hecUrl: baseUrl,
    overrides: {
      id: "test-wf-critical",
      severity: "critical",
      message: "Impossible Travel: admin from US and RU",
    },
  });

  if (criticalResult.success && criticalResult.hecResponse?.code === 0) {
    pass("Workflow simulator sends critical signal", "code=0");
  } else {
    fail("Workflow simulator sends critical signal", JSON.stringify(criticalResult));
  }
}

async function testPollerDryRun(baseUrl) {
  console.log(chalk.cyan("\n--- Option A: Poller (dry run) ---"));

  const originalEnv = process.env.DD_DRY_RUN;
  process.env.DD_DRY_RUN = "true";

  const { run } = require("./poller");
  const result = await run({ hecUrl: baseUrl, dryRun: true });

  process.env.DD_DRY_RUN = originalEnv || "";

  if (result.forwarded === 3 && result.total === 3) {
    pass("Poller forwards all 3 fixture signals", `${result.forwarded}/${result.total}`);
  } else {
    fail("Poller forwards all 3 fixture signals", `${result.forwarded}/${result.total}`);
  }
}

async function testAuthRejection(baseUrl) {
  console.log(chalk.cyan("\n--- Auth Validation ---"));

  try {
    await axios.post(
      `${baseUrl}/services/collector/event`,
      { event: { test: true } },
      { headers: { Authorization: "Bearer wrong-format" } }
    );
    fail("HEC rejects Bearer auth", "expected 401");
  } catch (err) {
    if (err.response?.status === 401) {
      pass("HEC rejects Bearer auth", "401 returned");
    } else {
      fail("HEC rejects Bearer auth", `status=${err.response?.status}`);
    }
  }
}

async function testEventVerification(baseUrl) {
  console.log(chalk.cyan("\n--- HEC Event Verification ---"));

  const { count, events } = await getEvents(baseUrl);

  // 3 from poller (fixtures) + 1 from workflow simulator
  if (count >= 4) {
    pass(`HEC received >= 4 events`, `count=${count}`);
  } else {
    fail(`HEC received >= 4 events`, `count=${count}`);
  }

  const severities = events.map((e) => {
    const evt = e.payload?.event;
    return evt?.severity;
  });
  const allValid = severities.every(
    (s) => s && (s.includes("critical") || s.includes("high") || s.includes("security:attack"))
  );
  if (allValid) {
    pass("All events have critical or high severity", severities.join(", "));
  } else {
    fail("All events have critical or high severity", severities.join(", "));
  }

  const sourcetypes = events.map((e) => e.payload?.sourcetype);
  const allCorrectSourcetype = sourcetypes.every(
    (st) => st === "datadog:security:signal"
  );
  if (allCorrectSourcetype) {
    pass("All events have correct sourcetype", "datadog:security:signal");
  } else {
    fail("All events have correct sourcetype", sourcetypes.join(", "));
  }

  console.log(chalk.gray("\n  Received events:"));
  for (const entry of events) {
    const evt = entry.payload?.event;
    if (evt) {
      console.log(
        chalk.gray(
          `    -> id=${evt.signal_id} severity=${evt.severity} title="${evt.title}"`
        )
      );
    }
  }
}

async function main() {
  console.log(chalk.bold("\n========================================"));
  console.log(chalk.bold("  dd-splunk-lab — Integration Tests"));
  console.log(chalk.bold("========================================"));

  const server = await startHec(0);
  const port = server.address().port;
  const baseUrl = `http://localhost:${port}`;
  console.log(chalk.gray(`\n  Mock HEC started on port ${port}`));

  try {
    await clearEvents(baseUrl);
    await testWorkflowSimulator(baseUrl);
    await testPollerDryRun(baseUrl);
    await testAuthRejection(baseUrl);
    await testEventVerification(baseUrl);
  } finally {
    server.close();
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.filter((r) => !r.passed).length;

  console.log(chalk.bold("\n========================================"));
  console.log(
    chalk.bold(
      `  Resumen: ${chalk.green(passed + " passed")}, ${failed > 0 ? chalk.red(failed + " failed") : "0 failed"}`
    )
  );
  console.log(chalk.bold("========================================\n"));

  process.exit(failed > 0 ? 1 : 0);
}

main();
