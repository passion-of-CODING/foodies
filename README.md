# Ember & Oak Steakhouse — Ordering & Kitchen Display App

A full-stack restaurant ordering web application with a **Staff Portal** (Kitchen Display System, User-Defined Menu Builder, Table QR Studio, Sales Dashboard) and a **Customer QR Ordering App** (mobile-first menu with dish customization, Dine-In / Pickup / Delivery checkout, and live order tracking).

Built with zero external dependencies using Python 3 standard library (`http.server` + `sqlite3`) and vanilla HTML/CSS/JavaScript.

## Quick Start

```bash
python3 server.py
```

By default the server listens on port `8080` (override with `PORT=3000 python3 server.py` or `python3 server.py 3000`):

- **Customer Ordering Menu:** `http://localhost:8080/`
- **Customer Table QR Example:** `http://localhost:8080/?table=Table%204`
- **Staff Portal (Kitchen + Admin):** `http://localhost:8080/staff`

## Key Features

### Customer QR Ordering (`/`)
- **Automatic Table Detection:** Scanning a table QR code (`/?table=Table%204`) automatically locks in Dine-In mode for that table.
- **Dine-In, Pickup & Delivery:** Switch seamlessly between table service, carryout pickup, and local delivery.
- **Dish Customization:** Required cook temperatures (Rare → Well Done), cut sizes, included sides, optional toppers/sauces with live pricing, and per-item special instructions.
- **Dietary Filters & Search:** Instant search and filter chips (`Chef's Pick`, `Gluten-Free`, `Vegetarian`, `Spicy`).
- **Live Order Tracker:** Auto-syncs every 3 seconds as the kitchen moves orders through `Received → Preparing → Ready`.

### Staff Web App (`/staff`)
- **Kitchen Display System (KDS):** Dark-mode ticket board with auto-polling, optional chime notification on new orders, elapsed timers, highlighted cook temps & special notes, and 1-click status progression.
- **User-Defined Menu Builder:** Add, edit, or delete categories and dishes, upload custom dish photos, create custom option groups (or insert a Steak Cook Temp preset), toggle **In Stock / Sold Out** in 1 click, or clear the sample menu to start from scratch.
- **Tables & QR Code Studio:** Manage dining tables, generate crisp offline-capable SVG QR codes, switch Base URL to your Mac's local Wi-Fi IP so phones on the same network can scan them live, download SVGs, or print formatted table tent cards.
- **Sales & Analytics:** Daily & all-time revenue, average ticket, order mode breakdown, top-selling dishes chart, and order history.
- **Restaurant Settings:** Customize restaurant name, tagline, address, phone, currency, tax rate, and delivery fee.
