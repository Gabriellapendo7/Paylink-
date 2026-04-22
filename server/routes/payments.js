// Import Express → used to create API routes (HTTP endpoints)
const express = require("express");

// Import database → handles all SQLite queries (reads + writes)
const db = require("../db");

// Import M-Pesa service → handles communication with Safaricom API
const { initiateSTKPush } = require("../services/mpesa");

// Import receipt service → generates PDF after successful payment
const { generateReceipt } = require("../services/receipt");

// Create router instance → allows grouping related routes together
const router = express.Router();


// =======================
// POST /pay
// =======================
// Entry point for initiating a payment (trigger STK push)
router.post("/pay", async (req, res) => {

  // Extract user input from frontend
  // linkId → identifies the payment link
  // phone → optional override for client phone
  const { linkId, phone } = req.body;

  // Query database → check if the link exists
  const link = db.prepare("SELECT * FROM links WHERE id = ?").get(linkId);

  // If no link → invalid request
  if (!link) {
    return res.status(404).json({ error: "Payment link not found" });
  }

  // Prevent duplicate payments
  // Once paid → cannot be paid again
  if (link.status === "paid") {
    return res.status(400).json({ error: "This link has already been paid" });
  }

  // Decide which phone to use:
  // - If provided → clean and format it
  // - Else → use stored phone from DB
  const payPhone = phone
    ? formatPhone(phone)
    : link.client_phone;

  try {
    // IMPORTANT: Insert payment BEFORE calling Safaricom
    // This creates a "pending" record for later matching in callback
    const stmt = db.prepare(`
      INSERT INTO payments (link_id, phone_number, amount, status)
      VALUES (?, ?, ?, 'pending')
    `);

    // Execute insert
    stmt.run(linkId, payPhone, link.amount);

    // Call Safaricom → triggers STK push to user's phone
    const result = await initiateSTKPush(payPhone, link.amount, linkId);

    // ResponseCode "0" = request accepted (NOT payment success)
    if (result.ResponseCode === "0") {
      res.json({
        message: "STK push sent. Check your phone.",
        checkoutRequestId: result.CheckoutRequestID,
      });
    } else {
      // Safaricom rejected request (bad credentials, format, etc.)
      res.status(400).json({
        error: "Failed to initiate payment",
        details: result.ResponseDescription,
      });
    }

  } catch (error) {
    // Log full error internally for debugging
    console.error("STK Push Error:", error.response?.data || error.message);

    // Return safe error to client
    res.status(500).json({ error: "Payment initiation failed" });
  }
});


// =======================
// POST /mpesa/callback
// =======================
// Safaricom sends payment result here (webhook)
router.post("/mpesa/callback", async (req, res) => {

  // CRITICAL: Respond immediately
  // Prevents Safaricom from retrying the same callback
  res.json({ ResultCode: 0, ResultDesc: "Accepted" });

  // Extract callback data safely
  const callback = req.body.Body?.stkCallback;

  // If structure is invalid → log and stop
  if (!callback) {
    console.error("Invalid callback payload:", req.body);
    return;
  }

  // Extract key fields
  const {
    MerchantRequestID,
    CheckoutRequestID,
    ResultCode,
    ResultDesc,
    CallbackMetadata,
  } = callback;

  // Log result → useful for debugging + monitoring
  console.log(`Callback received: ResultCode=${ResultCode}, ${ResultDesc}`);

  // If payment failed → stop processing
  if (ResultCode !== 0) {
    console.log("Payment failed or cancelled:", ResultDesc);
    return;
  }

  // Convert metadata array → object for easy access
  const metadata = {};
  if (CallbackMetadata?.Item) {
    CallbackMetadata.Item.forEach((item) => {
      metadata[item.Name] = item.Value;
    });
  }

  // Extract important values
  const mpesaReceipt = metadata.MpesaReceiptNumber;
  const amount = metadata.Amount;
  const transactionDate = String(metadata.TransactionDate);
  const phoneNumber = String(metadata.PhoneNumber);

  // Find matching pending payment
  // Matching uses phone + amount (API limitation workaround)
  const payment = db
    .prepare(
      `SELECT p.*, l.id as lid FROM payments p
       JOIN links l ON p.link_id = l.id
       WHERE p.phone_number = ? AND p.amount = ? AND p.status = 'pending'
       ORDER BY p.created_at DESC LIMIT 1`
    )
    .get(phoneNumber, amount);

  // If no match → system inconsistency
  if (!payment) {
    console.error("No matching pending payment found:", {
      phoneNumber,
      amount,
    });
    return;
  }

  // Update payment record → mark as completed
  db.prepare(
    `UPDATE payments
     SET mpesa_receipt = ?, transaction_date = ?, status = 'completed',
         raw_callback = ?
     WHERE id = ?`
  ).run(
    mpesaReceipt,
    transactionDate,
    JSON.stringify(req.body), // Save full callback for debugging/auditing
    payment.id
  );

  // Mark link as paid → affects frontend state
  db.prepare("UPDATE links SET status = 'paid' WHERE id = ?").run(
    payment.link_id
  );

  // Fetch link data → needed for receipt
  const link = db.prepare("SELECT * FROM links WHERE id = ?").get(
    payment.link_id
  );

  try {
    // Generate PDF receipt
    await generateReceipt({
      receiptNumber: mpesaReceipt,
      clientName: link.client_name,
      amount: amount,
      phone: phoneNumber,
      description: link.description,
      date: transactionDate,
      linkId: link.id,
    });

    console.log(`Receipt generated for ${mpesaReceipt}`);

  } catch (err) {
    // Receipt failure should NOT break payment flow
    console.error("Receipt generation failed:", err);
  }
});


// =======================
// GET /payment-status/:linkId
// =======================
// Used by frontend polling to check payment status
router.get("/payment-status/:linkId", (req, res) => {

  // Fetch link
  const link = db.prepare("SELECT * FROM links WHERE id = ?").get(
    req.params.linkId
  );

  // If link doesn't exist → error
  if (!link) {
    return res.status(404).json({ error: "Link not found" });
  }

  // Fetch latest payment for this link
  const payment = db
    .prepare(
      "SELECT * FROM payments WHERE link_id = ? ORDER BY created_at DESC LIMIT 1"
    )
    .get(req.params.linkId);

  // Return status to frontend
  res.json({
    linkStatus: link.status,
    payment: payment
      ? {
          status: payment.status,
          mpesaReceipt: payment.mpesa_receipt,
        }
      : null,
  });
});


// =======================
// Helper: Phone Formatter
// =======================
// Ensures phone numbers match required format: 254XXXXXXXXX
function formatPhone(phone) {

  // Remove spaces + invalid characters
  let cleaned = phone.replace(/\s+/g, "").replace(/[^0-9+]/g, "");

  // Convert +254 → 254
  if (cleaned.startsWith("+254")) cleaned = cleaned.slice(1);

  // Convert 07... → 2547...
  else if (cleaned.startsWith("0")) cleaned = "254" + cleaned.slice(1);

  return cleaned;
}


// Export router → used in main server file
module.exports = router;