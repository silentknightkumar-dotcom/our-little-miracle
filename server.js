require("dotenv").config();
const express = require("express");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const crypto = require("crypto");
const Razorpay = require("razorpay");
const OpenAI = require("openai");
const path = require("path");

const app = express();
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(express.json({ limit: "1mb" }));
app.use(express.static(path.join(__dirname, "public")));
app.use("/api/", rateLimit({ windowMs: 15 * 60 * 1000, limit: 20 }));

const PORT = process.env.PORT || 3000;
const PRICE_PAISE = 9900;
const memoryStorage = multer.memoryStorage();
const upload = multer({
  storage: memoryStorage,
  limits: { fileSize: 8 * 1024 * 1024, files: 2 },
  fileFilter: (_req, file, cb) => {
    if (!["image/jpeg", "image/png", "image/webp"].includes(file.mimetype)) {
      return cb(new Error("Please upload JPG, PNG or WEBP images only."));
    }
    cb(null, true);
  }
});

let razorpay = null;
let openai = null;
if (process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET) {
  razorpay = new Razorpay({ key_id: process.env.RAZORPAY_KEY_ID, key_secret: process.env.RAZORPAY_KEY_SECRET });
}
if (process.env.OPENAI_API_KEY) openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

// Demo-only in-memory protection. Replace with a persistent database before public launch.
const usedPayments = new Set();

app.get("/api/config", (_req, res) => {
  res.json({
    ready: Boolean(razorpay && openai && process.env.RAZORPAY_KEY_ID),
    razorpayKeyId: process.env.RAZORPAY_KEY_ID || null,
    priceRupees: 99
  });
});

app.post("/api/create-order", async (_req, res) => {
  try {
    if (!razorpay) return res.status(503).json({ error: "Payment gateway is not configured yet." });
    const order = await razorpay.orders.create({
      amount: PRICE_PAISE, currency: "INR",
      receipt: "olm_" + Date.now(),
      notes: { service: "Our Little Miracle - AI artistic baby imagination" }
    });
    res.json({ orderId: order.id, amount: order.amount, currency: order.currency, keyId: process.env.RAZORPAY_KEY_ID });
  } catch (e) {
    console.error("order_error", e.message);
    res.status(500).json({ error: "Could not create payment order. Please try again." });
  }
});

app.post("/api/generate", upload.array("photos", 2), async (req, res) => {
  try {
    if (!openai) return res.status(503).json({ error: "AI image generation is not configured yet." });
    if (!razorpay) return res.status(503).json({ error: "Payment gateway is not configured yet." });
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature, style, childPreference, consent } = req.body;
    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ error: "Payment details are missing." });
    }
    if (consent !== "yes") return res.status(400).json({ error: "Please confirm that you have permission to use both photos." });
    if (!req.files || req.files.length !== 2) return res.status(400).json({ error: "Please upload two photos." });
    if (usedPayments.has(razorpay_payment_id)) return res.status(409).json({ error: "This payment has already been used." });

    const expected = crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET)
      .update(razorpay_order_id + "|" + razorpay_payment_id).digest("hex");
    const a = Buffer.from(expected);
    const b = Buffer.from(razorpay_signature);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return res.status(402).json({ error: "Payment verification failed. No image was generated." });
    }

    usedPayments.add(razorpay_payment_id);
    const preference = ["surprise", "girl", "boy"].includes(childPreference) ? childPreference : "surprise";
    const styles = {
      realistic: "a gentle photorealistic artistic concept portrait",
      storybook: "a charming premium storybook illustration",
      soft: "a soft dreamy pastel portrait"
    };
    const styleText = styles[style] || styles.realistic;
    const prefText = preference === "surprise" ? "an infant with a natural, unspecified appearance" :
      `an infant imagined with a ${preference}-coded styling preference; do not imply biological sex prediction`;
    const prompt = `Create a respectful, fictional AI artistic imagination of a possible future baby using the two provided adult portrait photos only as loose visual inspiration. Make ${styleText}. ${prefText}. The result must look like a standalone infant portrait, warm natural lighting, tasteful neutral background, fully clothed, non-sexual, no text, no watermark. This is creative fiction, not a genetic or scientific prediction. Do not claim certainty or infer medical/genetic traits.`;

    const FormData = require("form-data");
    const form = new FormData();
    form.append("model", process.env.OPENAI_IMAGE_MODEL || "gpt-image-1");
    form.append("prompt", prompt);
    form.append("size", "1024x1024");
    form.append("quality", "medium");
    req.files.forEach((f, i) => form.append("image[]", f.buffer, {
      filename: `parent-${i + 1}.${f.mimetype.split("/")[1]}`,
      contentType: f.mimetype
    }));
    const apiResponse = await fetch("https://api.openai.com/v1/images/edits", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, ...form.getHeaders() },
      body: form
    });
    const data = await apiResponse.json();
    if (!apiResponse.ok) {
      console.error("image_api_error", data?.error?.message || apiResponse.status);
      return res.status(502).json({ error: "Image generation could not be completed. Please contact support with your payment ID." });
    }
    const b64 = data?.data?.[0]?.b64_json;
    if (!b64) return res.status(502).json({ error: "No image was returned. Please contact support with your payment ID." });
    res.json({ image: `data:image/png;base64,${b64}`, message: "Your AI artistic imagination is ready." });
  } catch (e) {
    console.error("generation_error", e.message);
    res.status(500).json({ error: "Something went wrong. Please contact support if payment was deducted." });
  }
});

app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));
app.listen(PORT, () => console.log(`Our Little Miracle running on port ${PORT}`));
