const express = require("express");
const path = require("path");

const app = express();
const PORT = process.env.PORT || 3000;
const STK_URL = (process.env.AVENPAY_STK_URL || "https://www.avenpay.co.ke/api/stk_push").trim();
const API_KEY = (process.env.AVENPAY_API_KEY || "").trim();
const DELAY_MS = 3000; // 3 seconds between STK Push requests

app.use(express.json({ limit: "10mb" }));
app.use(express.static(path.join(__dirname, "public")));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function maskPhone(phone) {
  const str = String(phone || "");
  if (str.length <= 6) return str;
  return `${str.slice(0, 5)}***${str.slice(-2)}`;
}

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
    console.error("[STK-BATCH] Aborted: AVENPAY_API_KEY is not configured.");
    return res.status(500).json({
      error: "AVENPAY_API_KEY is not configured on the server.",
    });
  }

  const amount = Number(req.body?.amount);
  const phones = normalizePhones(req.body?.phones);

  if (!Number.isFinite(amount) || amount <= 0) {
    console.warn("[STK-BATCH] Rejected: invalid amount", req.body?.amount);
    return res.status(400).json({ error: "Enter a valid amount greater than 0." });
  }

  if (phones.length === 0) {
    console.warn("[STK-BATCH] Rejected: no valid phone numbers found.");
    return res.status(400).json({ error: "Enter at least one phone number." });
  }

  const batchId = `batch_${Date.now()}`;
  const cleanAmount = Math.round(amount);
  let successCount = 0;
  let failCount = 0;

  console.log(
    `[STK-BATCH ${batchId}] Started | total=${phones.length} | amount=${cleanAmount} KES | delay=${DELAY_MS}ms`
  );

  const results = [];

  for (let i = 0; i < phones.length; i++) {
    const phone = phones[i];
    const index = i + 1;

    console.log(
      `[STK-BATCH ${batchId}] [${index}/${phones.length}] Sending STK Push to ${maskPhone(phone)}...`
    );

    const result = await sendStkPush(phone, cleanAmount);
    const entry = {
      index,
      ...result,
      timestamp: new Date().toISOString(),
    };
    results.push(entry);

    if (result.ok) {
      successCount++;
      console.log(
        `[STK-BATCH ${batchId}] [${index}/${phones.length}] SUCCESS | phone=${maskPhone(phone)} | checkout_id=${result.checkout_id || "n/a"} | ok=${successCount} fail=${failCount}`
      );
    } else {
      failCount++;
      console.error(
        `[STK-BATCH ${batchId}] [${index}/${phones.length}] FAILED | phone=${maskPhone(phone)} | http=${result.status} | error=${result.error || JSON.stringify(result.data)} | ok=${successCount} fail=${failCount}`
      );
    }

    if (i < phones.length - 1) {
      console.log(
        `[STK-BATCH ${batchId}] Waiting ${DELAY_MS / 1000}s before next number...`
      );
      await sleep(DELAY_MS);
    }
  }

  console.log(
    `[STK-BATCH ${batchId}] Completed | total=${phones.length} | success=${successCount} | failed=${failCount}`
  );

  return res.json({
    batchId,
    total: phones.length,
    successCount,
    failCount,
    delayMs: DELAY_MS,
    results,
  });
});

app.listen(PORT, () => {
  console.log(
    `[STK-BOT] Listening on port ${PORT} | url=${STK_URL} | hasApiKey=${Boolean(API_KEY)}`
  );
});
