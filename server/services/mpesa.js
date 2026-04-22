// Import axios → used to make HTTP requests from Node.js
// Without this, your backend cannot talk to Safaricom’s API
const axios = require("axios");

// Base URL for Safaricom Daraja API (sandbox environment)
// IMPORTANT: All your requests are built on top of this base
// In production, this URL changes → if wrong, ALL requests fail
const DARAJA_BASE_URL = "https://sandbox.safaricom.co.ke";

// Token cache object → stores authentication token temporarily
// Why? To avoid requesting a new token for every API call (inefficient + rate-limited)
let tokenCache = {
  token: null,      // Will store the actual access token string
  expiresAt: 0,     // Timestamp (ms) of when token expires
};

/**
 * Function: getAccessToken
 * Purpose: Authenticate with Safaricom and get a temporary access token
 * This token is REQUIRED for every API request (like a session key)
 */
async function getAccessToken() {
  // Get current time in milliseconds
  // Used to check if token is expired or still valid
  const now = Date.now();

  // If token exists AND is still valid for at least 60 more seconds → reuse it
  // Why 60 seconds buffer? Prevent edge-case where token expires mid-request
  if (tokenCache.token && tokenCache.expiresAt > now + 60000) {
    return tokenCache.token; // Skip API call → faster + efficient
  }

  // Combine Consumer Key and Secret into one string
  // Format: "key:secret"
  // This is required for Basic Authentication
  const auth = Buffer.from(
    `${process.env.MPESA_CONSUMER_KEY}:${process.env.MPESA_CONSUMER_SECRET}`
  ).toString("base64"); // Encode to Base64 → required by HTTP standard

  // Make GET request to Safaricom OAuth endpoint
  // This is where you "log in" your application
  const response = await axios.get(
    `${DARAJA_BASE_URL}/oauth/v1/generate?grant_type=client_credentials`,
    {
      headers: {
        // Authorization header tells Safaricom who you are
        // "Basic" means you're sending encoded key:secret
        Authorization: `Basic ${auth}`,
      },
    }
  );

  // Save token in cache
  // access_token → actual token string
  // expires_in → seconds until expiration (convert to ms)
  tokenCache = {
    token: response.data.access_token,
    expiresAt: now + response.data.expires_in * 1000,
  };

  // Return the token so it can be used in API requests
  return tokenCache.token;
}

/**
 * Function: initiateSTKPush
 * Purpose: Trigger M-Pesa payment prompt on user’s phone
 * This is the core "payment request" function
 */
async function initiateSTKPush(phone, amount, linkId) {
  // Step 1: Get valid access token (auth layer)
  const token = await getAccessToken();

  // Step 2: Generate timestamp in required format
  // This MUST match password generation → otherwise request fails
  const timestamp = generateTimestamp();

  // Get business shortcode (Paybill/Till)
  // This identifies who receives the money
  const shortcode = process.env.MPESA_SHORTCODE;

  // Passkey is a secret provided by Safaricom
  // Used together with shortcode to create secure password
  const passkey = process.env.MPESA_PASSKEY;

  // Create password → critical security requirement
  // Formula: shortcode + passkey + timestamp → then Base64 encode
  // If this is wrong → Safaricom rejects request immediately
  const password = Buffer.from(shortcode + passkey + timestamp).toString(
    "base64"
  );

  // Build request payload → this defines the entire transaction
  const payload = {
    BusinessShortCode: shortcode, // Who receives money

    Password: password,           // Security credential (generated above)

    Timestamp: timestamp,         // Must match password timestamp

    TransactionType: "CustomerPayBillOnline", 
    // Required constant for Paybill payments

    Amount: Math.ceil(amount), 
    // M-Pesa does NOT accept decimals → always round to integer

    PartyA: phone, 
    // Customer phone → gets STK push prompt

    PartyB: shortcode, 
    // Business receiving payment

    PhoneNumber: phone, 
    // Must match PartyA → redundancy required by API

    CallBackURL: process.env.MPESA_CALLBACK_URL,
    // VERY IMPORTANT → where Safaricom sends payment result

    AccountReference: linkId.slice(0, 12), 
    // Max 12 chars → used to identify transaction on user's phone

    TransactionDesc: `Payment for invoice ${linkId.slice(0, 8)}`,
    // Human-readable description → appears in M-Pesa prompt
  };

  // Send POST request to Safaricom STK endpoint
  const response = await axios.post(
    `${DARAJA_BASE_URL}/mpesa/stkpush/v1/processrequest`,
    payload,
    {
      headers: {
        // Bearer token → proves you're authenticated
        Authorization: `Bearer ${token}`,

        // Required format for API
        "Content-Type": "application/json",
      },
    }
  );

  // Return Safaricom response
  // NOTE: This is NOT payment result → only confirms request was received
  return response.data;
}

/**
 * Function: generateTimestamp
 * Purpose: Create timestamp in exact format required by Safaricom
 * Format: YYYYMMDDHHmmss
 */
function generateTimestamp() {
  const now = new Date();

  // Helper function → ensures numbers are always 2 digits
  // Example: 3 → "03"
  const pad = (n) => String(n).padStart(2, "0");

  return (
    now.getFullYear() +          // Year (2026)

    pad(now.getMonth() + 1) +    // Month (0-indexed → +1 fixes it)

    pad(now.getDate()) +         // Day

    pad(now.getHours()) +        // Hour

    pad(now.getMinutes()) +      // Minute

    pad(now.getSeconds())        // Second
  );
}

// Export function so it can be used in routes
module.exports = { initiateSTKPush };