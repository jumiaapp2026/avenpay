const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const STK_URL = (process.env.AVENPAY_STK_URL || "https://www.avenpay.co.ke/api/stk_push").trim();
const API_KEY = (process.env.AVENPAY_API_KEY || "").trim();
const BODY_FORMAT = (process.env.AVENPAY_BODY_FORMAT || "json").trim().toLowerCase(); // "json" | "form"
const HEADER_NAME = (process.env.AVENPAY_HEADER_NAME || "X-API-KEY").trim();
const INCLUDE_BODY_KEY = (process.env.AVENPAY_INCLUDE_BODY_KEY || "false").trim().toLowerCase() === "true";
const DELAY_MS = 3000; // 3 seconds between STK Push requests

console.log(
  "Config:",
  JSON.stringify({
    hasApiKey: Boolean(API_KEY),
    keyLength: API_KEY.length,
    bodyFormat: BODY_FORMAT,
    headerName: HEADER_NAME,
    includeBodyKey: INCLUDE_BODY_KEY,
  })
);

app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function normalizePhones(rawInput) {
  const tokens = Array.isArray(rawInput)
    ? rawInput
    : String(rawInput || "").split(/[\s,;]+/);

  const cleaned = tokens
    .map((p) => p.replace(/[^\d]/g, "").trim())
    .filter(Boolean);

  return [...new Set(cleaned)];
}

function buildRequestOptions(phoneNumber, amount) {
  const payload = {
    phone_number: phoneNumber,
    amount: Number(amount),
  };

  if (INCLUDE_BODY_KEY && API_KEY) {
    payload.x_api_key = API_KEY;
  }

  const headers = {
    Accept: "application/json",
  };

  if (API_KEY && HEADER_NAME) {
    headers[HEADER_NAME] = API_KEY;
  }

  if (BODY_FORMAT === "form") {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(payload)) {
      params.append(k, String(v));
    }
    return {
      method: "POST",
      headers,
      body: params.toString(),
    };
  }

  headers["Content-Type"] = "application/json";
  return {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  };
}

async function sendStkPush(phoneNumber, amount) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);

  try {
    const reqOpts = buildRequestOptions(phoneNumber, amount);
    const res = await fetch(STK_URL, {
      ...reqOpts,
      signal: controller.signal,
    });

    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }

    const apiFailed =
      parsed &&
      typeof parsed === "object" &&
      String(parsed.status || "").toLowerCase() === "error";

    return {
      phone_number: phoneNumber,
      ok: res.ok && !apiFailed,
      status: res.status,
      data: parsed,
    };
  } catch (err) {
    return {
      phone_number: phoneNumber,
      ok: false,
      status: 0,
      error: err.name === "AbortError" ? "Request timed out" : err.message,
    };
  } finally {
    clearTimeout(timeout);
  }
}

app.get("/health", (_req, res) => {
  res.json({
    status: "ok",
    hasApiKey: Boolean(API_KEY),
    bodyFormat: BODY_FORMAT,
    headerName: HEADER_NAME,
    includeBodyKey: INCLUDE_BODY_KEY,
  });
});

app.post("/api/send-batch", async (req, res) => {
  if (!API_KEY) {
    return res.status(500).json({
      error: "AVENPAY_API_KEY is not configured on the server.",
    });
  }

  const amount = Number(req.body?.amount);
  const phones = normalizePhones(req.body?.phones);

  if (!Number.isFinite(amount) || amount <= 0) {
    return res.status(400).json({ error: "Enter a valid amount greater than 0." });
  }

  if (phones.length === 0) {
    return res.status(400).json({ error: "Enter at least one phone number." });
  }

  if (phones.length > 200) {
    return res.status(400).json({ error: "Limit batches to 200 numbers at a time." });
  }

  const results = [];

  for (let i = 0; i < phones.length; i++) {
    const phone = phones[i];
    const result = await sendStkPush(phone, amount);
    results.push({
      index: i + 1,
      ...result,
      timestamp: new Date().toISOString(),
    });

    if (i < phones.length - 1) {
      await sleep(DELAY_MS);
    }
  }

  return res.json({
    total: phones.length,
    delayMs: DELAY_MS,
    results,
  });
});

app.listen(PORT, () => {
  console.log(`STK Push bot running on port ${PORT}`);
});
