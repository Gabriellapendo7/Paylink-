//Imports (Dependencies)
// mports the Express framework.
// Express is what lets you build APIs like:
// GET /api/links
// POST /api/links

// Think of it as:

// “React for backend routing”
const express = require("express");


//Comes from the uuid library.
//Generates unique IDs like:
//Why needed?

// You don’t want duplicate payment IDs
// Database primary keys must be unique
const { v4: uuidv4 } = require("uuid");


// This is your database connection module
// Likely SQLite (based on .prepare() usage)
// It gives you methods like:
// db.prepare().run() → insert/update
// db.prepare().get() → single row
// db.prepare().all() → multiple rows
const db = require("../db");



// Creating a Router (mini-app inside Express)
// What is a router?

// A router is like a mini Express app.
const router = express.Router();

// POST route/ -- Create a new payment link
// This handles POST requests to /api/links (because index.js mounts this router at /api/links)
router.post("/", (req, res) => {
  //Extracting request data
  // Destructure the fields from the request body
  // This is the same destructuring you learned in Week 3
  const { clientName, clientPhone, amount, description } = req.body;

  // --- Server-side validation ---
  // Always validate on the server, even if the frontend also validates.
  // Someone could bypass your frontend entirely using Postman or curl.
  //so backend must enforce rules
  if (!clientName || !clientPhone || !amount) {
    //response 400=bad requests, stops exceution immediately bc of return
    return res.status(400).json({
      error: "clientName, clientPhone, and amount are required",
    });
  }
//-------Business rule validation
// Meaning:
// Payment cannot be zero or negative
  if (amount <= 0) {
    return res.status(400).json({ error: "Amount must be greater than 0" });
  }
//Data transformation (important logic step)
  // Normalize the phone number to 254XXXXXXXXX format
  const phone = formatPhone(clientPhone);

  // Generate a unique ID for this payment link
//   This becomes:

// Primary key in DB
// URL identifier
// Reference for payments
  const id = uuidv4();

  // Insert into the database using a prepared statement
//   This is a prepared SQL statement.
// Why ? placeholders?
// To prevent:
// SQL Injection attacks
// Instead of directly inserting values into SQL string.
  const stmt = db.prepare(`
    INSERT INTO links (id, client_name, client_phone, amount, description)
    VALUES (?, ?, ?, ?, ?)
  `);
//exceution
// Inserts row into database
// description || null means:
// if description is empty → store NULL
  stmt.run(id, clientName, phone, amount, description || null);

  // Read back the newly created link (to get the created_at timestamp and defaults)
// Why do this?
// Because DB might add:
// created_at
// default values
// triggers
// So you fetch the “final version” of the record.
  const link = db.prepare("SELECT * FROM links WHERE id = ?").get(id);

  //API response
//   201
// Means: Created successfully
// ...link
// Spread operator:
// copies all DB fields into response
// paymentUrl
// Creates a shareable link:
// https://yourapp.com/pay/1234
// Uses:
// process.env.APP_URL
// → environment variable (config outside code)
  res.status(201).json({
    ...link,
    paymentUrl: `${process.env.APP_URL}/pay/${id}`,
  });
});

// GET / -- List all payment links
// This handles GET requests to /api/links
router.get("/", (req, res) => {
  const links = db.prepare(
    "SELECT * FROM links ORDER BY created_at DESC"
  ).all();
  res.json(links);
});

// GET /:id -- Get a single payment link by its ID
// The :id is a URL parameter, like useParams in React Router (Week 8)
// Meaning:
// Fetch all rows
// Sort newest first
// .all() returns an array.
router.get("/:id", (req, res) => {
  const link = db.prepare("SELECT * FROM links WHERE id = ?").get(
    req.params.id
  );
//if not found
  if (!link) {
    return res.status(404).json({ error: "Link not found" });
  }


// Sends array to frontend.
  res.json(link);
});

// Helper function: format any Kenyan phone number to 254XXXXXXXXX
// M-Pesa requires this exact format -- no plus sign, no leading zero
function formatPhone(phone) {
  // Remove spaces and non-numeric characters (except +)
  let cleaned = phone.replace(/\s+/g, "").replace(/[^0-9+]/g, "");

  if (cleaned.startsWith("+254")) {
    cleaned = cleaned.slice(1); // Remove the + sign, keep 254...
  } else if (cleaned.startsWith("0")) {
    cleaned = "254" + cleaned.slice(1); // Replace leading 0 with 254
  }

  return cleaned;
}
//exporting the module- reusable in another file
module.exports = router;