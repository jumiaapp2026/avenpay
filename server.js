const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const STK_URL = (process.env.AVENPAY_STK_URL || "https://www.avenpay.co.ke/api/stk_push").trim();
const API_KEY = (process.env.AVENPAY_API_KEY || "").trim();
const DELAY_MS = 3000; // 3 seconds between STK Push requests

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

async function sendStkPush(phoneNumber, amount) {
  const params = new URLSearchParams();
  params.append("x_api_key", API_KEY);
  params.append("phone_number", phoneNumber);
  params.append("amount", String(Math.round(Number(amount))));

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 25000);

  try {
    const res = await fetch(STK_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
      },
      body: params.toString(),
      signal: controller.signal,
    });

    const text = await res.text();
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }

    const initiated =
      res.ok &&
      parsed &&
      typeof parsed === "object" &&
      String(parsed.status || "").toLowerCase() === "success";

    return {
      phone_number: phoneNumber,
      ok: initiated,
      checkout_id: parsed && typeof parsed === "object" ? parsed.checkout_id || null : null,
      status: res.status,
      data: parsed,
    };
  } catch (err) {
    return {
      phone_number: phoneNumber,
      ok: false,
      checkout_id: null,
      status: 0,
      error: err.name === "AbortError" ? "Request timed out" : err.message,
    };
  } finally {
    clearTimeout(timeout);
  }
}

app.get("/health", (_req, res) => {
  res.json({ status: "ok", hasApiKey: Boolean(API_KEY) });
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
