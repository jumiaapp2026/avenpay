const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const AVENPAY_URL = "https://www.avenpay.co.ke/api/stk_push";
const DELAY_MS = 4000;

app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

let stopRequested = false;
let jobState = {
  running: false,
  total: 0,
  completed: 0,
  succeeded: 0,
  failed: 0,
  currentNumber: null,
  logs: [],
};

function addLog(level, message) {
  const iso = new Date().toISOString();
  const timeShort = iso.slice(11, 19);
  const line = `${iso} [${level}] ${message}`;

  // Streams directly to Render Logs
  if (level === "ERROR") {
    console.error(line);
  } else if (level === "WARNING") {
    console.warn(line);
  } else {
    console.log(line);
  }

  jobState.logs.push(`[${timeShort}] [${level}] ${message}`);
  if (jobState.logs.length > 100) {
    jobState.logs = jobState.logs.slice(-100);
  }
}

function sleep(ms) {
  return new Promise((resolve) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (stopRequested || Date.now() - start >= ms) {
        clearInterval(timer);
        resolve();
      }
    }, 200);
  });
}

async function runBatch(phoneNumbers, amount, apiKey) {
  addLog(
    "INFO",
    `Batch started: ${phoneNumbers.length} numbers, amount=${amount}, delay=${DELAY_MS / 1000}s`
  );

  try {
    for (let i = 0; i < phoneNumbers.length; i++) {
      if (stopRequested) {
        addLog("WARNING", `Batch stopped by user before number ${i + 1}/${phoneNumbers.length}.`);
        break;
      }

      const phone = phoneNumbers[i];
      jobState.currentNumber = phone;
      addLog("INFO", `(${i + 1}/${phoneNumbers.length}) Sending STK push to ${phone}...`);

      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 30000);

        const body = new URLSearchParams({
          x_api_key: apiKey,
          phone_number: phone,
          amount: String(amount),
        });

        const response = await fetch(AVENPAY_URL, {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body,
          signal: controller.signal,
        });
        clearTimeout(timeout);

        const text = (await response.text()).replace(/\s+/g, " ").trim().slice(0, 300);

        if (response.ok) {
          addLog("INFO", `SUCCESS ${phone} | HTTP ${response.status} | Response: ${text}`);
          jobState.succeeded += 1;
        } else {
          addLog("ERROR", `FAILED ${phone} | HTTP ${response.status} | Response: ${text}`);
          jobState.failed += 1;
        }
      } catch (err) {
        if (err.name === "AbortError") {
          addLog("ERROR", `TIMEOUT ${phone} | Request exceeded 30s.`);
        } else {
          addLog("ERROR", `REQUEST ERROR ${phone} | ${err.message}`);
        }
        jobState.failed += 1;
      }

      jobState.completed += 1;

      if (i < phoneNumbers.length - 1 && !stopRequested) {
        addLog("INFO", `Waiting ${DELAY_MS / 1000}s before next request...`);
        await sleep(DELAY_MS);
      }
    }

    addLog(
      "INFO",
      `Batch finished. Total: ${jobState.total}, Completed: ${jobState.completed}, Succeeded: ${jobState.succeeded}, Failed: ${jobState.failed}`
    );
  } finally {
    jobState.running = false;
    jobState.currentNumber = null;
    stopRequested = false;
  }
}

app.post("/api/start", (req, res) => {
  const apiKey = (process.env.AVENPAY_API_KEY || "").trim();
  if (!apiKey) {
    console.error(`${new Date().toISOString()} [ERROR] AVENPAY_API_KEY environment variable is missing.`);
    return res.status(500).json({ error: "AVENPAY_API_KEY is not set on the server." });
  }

  if (jobState.running) {
    return res.status(409).json({ error: "A batch is already running. Stop it or wait for it to finish." });
  }

  const rawNumbers = String(req.body?.numbers || "");
  const amount = String(req.body?.amount || "").trim();

  const cleanedNumbers = rawNumbers
    .replace(/,/g, "\n")
    .split(/\r?\n/)
    .map((n) => n.trim())
    .filter(Boolean);

  if (cleanedNumbers.length === 0) {
    return res.status(400).json({ error: "Please enter at least one phone number." });
  }
  if (!amount || isNaN(Number(amount)) || Number(amount) <= 0) {
    return res.status(400).json({ error: "Please enter a valid positive amount." });
  }

  stopRequested = false;
  jobState = {
    running: true,
    total: cleanedNumbers.length,
    completed: 0,
    succeeded: 0,
    failed: 0,
    currentNumber: null,
    logs: [],
  };

  // Run in the background so the HTTP request returns immediately
  runBatch(cleanedNumbers, amount, apiKey);

  return res.json({ message: "Batch started", total: cleanedNumbers.length });
});

app.post("/api/stop", (req, res) => {
  if (!jobState.running) {
    return res.json({ message: "No active batch to stop." });
  }
  stopRequested = true;
  addLog("WARNING", "Stop signal received. Halting after current step...");
  return res.json({ message: "Stopping batch..." });
});

app.get("/api/status", (req, res) => {
  return res.json(jobState);
});

app.listen(PORT, () => {
  console.log(`${new Date().toISOString()} [INFO] STK Push Bot server listening on port ${PORT}`);
});
