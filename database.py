import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import time
from datetime import datetime, timezone

DB_PATH = os.environ.get(
    "DB_PATH",
    os.path.join(os.path.dirname(os.path.abspath(__file__)), "steakhouse.db"),
)
SESSION_TIMEOUT_SECONDS = 600  # 10 minutes of inactivity


def get_conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def init_db():
    conn = get_conn()
    cur = conn.cursor()

    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS categories (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            description TEXT DEFAULT '',
            sort_order INTEGER DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS menu_items (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            category_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            description TEXT DEFAULT '',
            price REAL NOT NULL,
            image_url TEXT DEFAULT '',
            dietary_tags TEXT DEFAULT '[]',
            option_groups TEXT DEFAULT '[]',
            is_available INTEGER DEFAULT 1,
            is_featured INTEGER DEFAULT 0,
            sort_order INTEGER DEFAULT 0,
            created_at TEXT NOT NULL,
            FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS dining_tables (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            label TEXT NOT NULL UNIQUE,
            seats INTEGER DEFAULT 4,
            zone TEXT DEFAULT 'Main Dining',
            is_active INTEGER DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            order_number TEXT NOT NULL UNIQUE,
            mode TEXT NOT NULL CHECK(mode IN ('dine_in', 'pickup', 'delivery')),
            table_label TEXT DEFAULT '',
            customer_name TEXT DEFAULT '',
            customer_phone TEXT DEFAULT '',
            delivery_address TEXT DEFAULT '',
            pickup_time TEXT DEFAULT 'ASAP',
            notes TEXT DEFAULT '',
            items_json TEXT NOT NULL,
            subtotal REAL NOT NULL,
            tax REAL NOT NULL,
            delivery_fee REAL DEFAULT 0,
            tip REAL DEFAULT 0,
            total REAL NOT NULL,
            status TEXT NOT NULL DEFAULT 'received'
                CHECK(status IN ('received', 'preparing', 'ready', 'completed', 'cancelled')),
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS staff_auth (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            username TEXT NOT NULL,
            password_salt TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS staff_sessions (
            token TEXT PRIMARY KEY,
            username TEXT NOT NULL,
            last_activity REAL NOT NULL,
            created_at TEXT NOT NULL
        );
        """
    )

    conn.commit()

    # Seed defaults only if database is brand new
    cur.execute("SELECT COUNT(*) AS cnt FROM settings")
    if cur.fetchone()["cnt"] == 0:
        seed_default_settings(conn)

    cur.execute("SELECT COUNT(*) AS cnt FROM categories")
    if cur.fetchone()["cnt"] == 0:
        seed_steakhouse_menu(conn)

    cur.execute("SELECT COUNT(*) AS cnt FROM dining_tables")
    if cur.fetchone()["cnt"] == 0:
        seed_default_tables(conn)

    cur.execute("SELECT COUNT(*) AS cnt FROM staff_auth")
    if cur.fetchone()["cnt"] == 0:
        seed_default_staff_auth(conn)

    conn.close()


def seed_default_settings(conn):
    defaults = {
        "restaurant_name": "Ember & Oak Steakhouse",
        "tagline": "Prime Cuts, Open-Flame Grill & Classic Sides",
        "address": "418 Oakwood Ave, Downtown",
        "phone": "(555) 234-8910",
        "currency": "$",
        "tax_rate": "0.085",
        "delivery_fee": "4.99",
        "base_url": "",
    }
    for k, v in defaults.items():
        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)", (k, str(v))
        )
    conn.commit()


def seed_default_tables(conn):
    tables = [
        ("Table 1", 2, "Main Dining"),
        ("Table 2", 2, "Main Dining"),
        ("Table 3", 4, "Main Dining"),
        ("Table 4", 4, "Main Dining"),
        ("Table 5", 4, "Booths"),
        ("Table 6", 6, "Booths"),
        ("Table 7", 6, "Booths"),
        ("Table 8", 8, "Private Room"),
        ("Bar 1", 2, "Steakhouse Bar"),
        ("Patio 1", 4, "Outdoor Patio"),
    ]
    for label, seats, zone in tables:
        conn.execute(
            "INSERT OR IGNORE INTO dining_tables (label, seats, zone) VALUES (?, ?, ?)",
            (label, seats, zone),
        )
    conn.commit()


def seed_steakhouse_menu(conn):
    cook_temp_group = {
        "name": "Cook Temperature",
        "required": True,
        "multi": False,
        "options": [
            {"label": "Rare (Cool red center)", "price": 0},
            {"label": "Medium Rare (Warm red center)", "price": 0},
            {"label": "Medium (Warm pink center)", "price": 0},
            {"label": "Medium Well (Slightly pink)", "price": 0},
            {"label": "Well Done (No pink)", "price": 0},
        ],
    }

    steak_addons_group = {
        "name": "Steak Toppers & Sauces",
        "required": False,
        "multi": True,
        "options": [
            {"label": "Roasted Garlic Herb Butter", "price": 2.50},
            {"label": "Peppercorn Au Poivre Sauce", "price": 3.00},
            {"label": "Crumbled Bleu Cheese Crust", "price": 4.00},
            {"label": "Sautéed Wild Mushrooms", "price": 4.50},
            {"label": "Grilled Garlic Shrimp Skewer (4pc)", "price": 9.00},
        ],
    }

    steak_side_group = {
        "name": "Included Classic Side",
        "required": True,
        "multi": False,
        "options": [
            {"label": "Loaded Baked Potato", "price": 0},
            {"label": "Yukon Gold Garlic Mash", "price": 0},
            {"label": "Hand-Cut Steak Fries", "price": 0},
            {"label": "Charred Asparagus", "price": 2.00},
            {"label": "Smoked Gouda Mac & Cheese", "price": 3.00},
        ],
    }

    burger_temp_group = {
        "name": "Burger Temperature",
        "required": True,
        "multi": False,
        "options": [
            {"label": "Medium Rare", "price": 0},
            {"label": "Medium", "price": 0},
            {"label": "Medium Well", "price": 0},
            {"label": "Well Done", "price": 0},
        ],
    }

    burger_addons_group = {
        "name": "Add-Ons",
        "required": False,
        "multi": True,
        "options": [
            {"label": "Thick-Cut Applewood Bacon", "price": 2.50},
            {"label": "Caramelized Bourbon Onions", "price": 1.50},
            {"label": "Fried Farm Egg", "price": 2.00},
            {"label": "Extra Aged Cheddar", "price": 1.50},
            {"label": "Gluten-Free Brioche Bun", "price": 2.00},
        ],
    }

    salad_dressing_group = {
        "name": "Dressing",
        "required": True,
        "multi": False,
        "options": [
            {"label": "House Bleu Cheese", "price": 0},
            {"label": "Classic Caesar", "price": 0},
            {"label": "Balsamic Vinaigrette", "price": 0},
            {"label": "Buttermilk Ranch", "price": 0},
        ],
    }

    categories_data = [
        (
            "Starters & Shareables",
            "Warm up the table with steakhouse classics",
            1,
            [
                {
                    "name": "Cast-Iron Seared Shrimp",
                    "description": "Jumbo Gulf shrimp sizzling in lemon garlic butter, charred sourdough toast points.",
                    "price": 16.50,
                    "dietary_tags": ["Chef's Pick"],
                    "option_groups": [
                        {
                            "name": "Spice Level",
                            "required": True,
                            "multi": False,
                            "options": [
                                {"label": "Classic Garlic Butter", "price": 0},
                                {"label": "Cajun Blackened", "price": 0},
                                {"label": "Calabrian Chili Kick", "price": 1.00},
                            ],
                        }
                    ],
                    "is_featured": 1,
                },
                {
                    "name": "Steakhouse Wedge Salad",
                    "description": "Crisp iceberg wedge, smoky bacon lardons, cherry tomatoes, pickled red onion, and bleu cheese crumbles.",
                    "price": 12.00,
                    "dietary_tags": ["Gluten-Free"],
                    "option_groups": [
                        salad_dressing_group,
                        {
                            "name": "Protein Add-On",
                            "required": False,
                            "multi": False,
                            "options": [
                                {"label": "Add Grilled Chicken Breast", "price": 6.00},
                                {"label": "Add Sliced Sirloin (5oz)", "price": 10.00},
                            ],
                        },
                    ],
                    "is_featured": 0,
                },
                {
                    "name": "French Onion Soup Gratinée",
                    "description": "Slow-caramelized sweet onions in rich beef consommé, toasted baguette, melted Gruyère crown.",
                    "price": 11.00,
                    "dietary_tags": [],
                    "option_groups": [],
                    "is_featured": 0,
                },
                {
                    "name": "Crispy Onion Rings Tower",
                    "description": "Beer-battered thick-cut sweet onions stacked high with smoky chipotle ranch & house BBQ.",
                    "price": 10.50,
                    "dietary_tags": ["Vegetarian"],
                    "option_groups": [],
                    "is_featured": 0,
                },
            ],
        ),
        (
            "Signature Steaks & Cuts",
            "28-day aged USDA Prime beef, hand-cut and flame-seared over white oak. Served with your choice of classic side.",
            2,
            [
                {
                    "name": "Prime Ribeye",
                    "description": "Richly marbled, bone-out ribeye grilled over live oak embers and finished with flaky sea salt.",
                    "price": 46.00,
                    "dietary_tags": ["Gluten-Free", "Chef's Pick"],
                    "option_groups": [
                        {
                            "name": "Cut Size",
                            "required": True,
                            "multi": False,
                            "options": [
                                {"label": "12 oz Classic Cut", "price": 0},
                                {"label": "16 oz Butcher's Cut", "price": 10.00},
                                {"label": "20 oz Bone-In Cowboy", "price": 18.00},
                            ],
                        },
                        cook_temp_group,
                        steak_side_group,
                        steak_addons_group,
                    ],
                    "is_featured": 1,
                },
                {
                    "name": "Center-Cut Filet Mignon",
                    "description": "Our most tender lean cut, seared in cast iron and basted with thyme butter.",
                    "price": 48.00,
                    "dietary_tags": ["Gluten-Free", "Chef's Pick"],
                    "option_groups": [
                        {
                            "name": "Cut Size",
                            "required": True,
                            "multi": False,
                            "options": [
                                {"label": "8 oz Center-Cut", "price": 0},
                                {"label": "12 oz Double Cut", "price": 12.00},
                            ],
                        },
                        cook_temp_group,
                        steak_side_group,
                        steak_addons_group,
                    ],
                    "is_featured": 1,
                },
                {
                    "name": "New York Strip",
                    "description": "14 oz bold, beef-forward prime strip with a crisp peppercorn crust and juicy center.",
                    "price": 42.00,
                    "dietary_tags": ["Gluten-Free"],
                    "option_groups": [
                        cook_temp_group,
                        steak_side_group,
                        steak_addons_group,
                    ],
                    "is_featured": 0,
                },
                {
                    "name": "Top Sirloin",
                    "description": "10 oz lean, flavorful center-cut sirloin seasoned with our signature Ember & Oak dry rub.",
                    "price": 31.00,
                    "dietary_tags": ["Gluten-Free"],
                    "option_groups": [
                        cook_temp_group,
                        steak_side_group,
                        steak_addons_group,
                    ],
                    "is_featured": 0,
                },
            ],
        ),
        (
            "Grill & Mains",
            "Fire-grilled burgers, ribs, poultry, and fresh fish",
            3,
            [
                {
                    "name": "Ember Prime Steakburger",
                    "description": "Half-pound ground brisket & chuck patty, aged sharp cheddar, house pickles, lettuce, tomato, and garlic aioli on toasted brioche. Includes steak fries.",
                    "price": 19.50,
                    "dietary_tags": ["Chef's Pick"],
                    "option_groups": [burger_temp_group, burger_addons_group],
                    "is_featured": 1,
                },
                {
                    "name": "Hickory Smoked Baby Back Ribs",
                    "description": "Fall-off-the-bone pork ribs glazed in bourbon-molasses BBQ sauce with slaw and fries.",
                    "price": 26.00,
                    "dietary_tags": [],
                    "option_groups": [
                        {
                            "name": "Rack Size",
                            "required": True,
                            "multi": False,
                            "options": [
                                {"label": "Half Rack", "price": 0},
                                {"label": "Full Rack", "price": 10.00},
                            ],
                        }
                    ],
                    "is_featured": 0,
                },
                {
                    "name": "Cedar-Plank Atlantic Salmon",
                    "description": "8 oz wild-caught fillet glazed with honey-Dijon and roasted lemon, served over charred asparagus.",
                    "price": 29.00,
                    "dietary_tags": ["Gluten-Free"],
                    "option_groups": [],
                    "is_featured": 0,
                },
                {
                    "name": "Nashville Hot Chicken Sandwich",
                    "description": "Crispy buttermilk chicken breast tossed in fiery cayenne glaze, house pickles, and cool ranch slaw.",
                    "price": 18.00,
                    "dietary_tags": ["Spicy"],
                    "option_groups": [
                        {
                            "name": "Heat Level",
                            "required": True,
                            "multi": False,
                            "options": [
                                {"label": "Mild", "price": 0},
                                {"label": "Medium Hot", "price": 0},
                                {"label": "Extra Fiery", "price": 0},
                            ],
                        }
                    ],
                    "is_featured": 0,
                },
            ],
        ),
        (
            "Steakhouse Sides",
            "Generous portions crafted for the table",
            4,
            [
                {
                    "name": "Loaded Baked Potato",
                    "description": "Salt-crusted Idaho russet with whipped butter, sour cream, cheddar, bacon, and chives.",
                    "price": 8.00,
                    "dietary_tags": ["Gluten-Free"],
                    "option_groups": [],
                    "is_featured": 0,
                },
                {
                    "name": "Creamed Spinach Gratin",
                    "description": "Velvety nutmeg-parmesan cream sauce baked golden under crispy herb breadcrumbs.",
                    "price": 9.50,
                    "dietary_tags": ["Vegetarian"],
                    "option_groups": [],
                    "is_featured": 0,
                },
                {
                    "name": "Smoked Gouda Mac & Cheese",
                    "description": "Cavatappi pasta in three-cheese smoked gouda mornay with toasted panko crust.",
                    "price": 11.00,
                    "dietary_tags": ["Vegetarian", "Chef's Pick"],
                    "option_groups": [
                        {
                            "name": "Toppers",
                            "required": False,
                            "multi": True,
                            "options": [
                                {"label": "Applewood Bacon Bits", "price": 2.50},
                                {"label": "Roasted Jalapeños", "price": 1.00},
                            ],
                        }
                    ],
                    "is_featured": 0,
                },
                {
                    "name": "Wood-Grilled Asparagus",
                    "description": "Jumbo spears charred over oak with olive oil, shaved parmesan, and lemon zest.",
                    "price": 9.00,
                    "dietary_tags": ["Gluten-Free", "Vegetarian"],
                    "option_groups": [],
                    "is_featured": 0,
                },
            ],
        ),
        (
            "Desserts",
            "Sweet finishes made fresh in-house",
            5,
            [
                {
                    "name": "Warm Molten Chocolate Cake",
                    "description": "Dark Belgian chocolate lava cake with Madagascar vanilla bean ice cream and espresso fudge.",
                    "price": 11.50,
                    "dietary_tags": ["Vegetarian", "Chef's Pick"],
                    "option_groups": [],
                    "is_featured": 0,
                },
                {
                    "name": "New York Cheesecake",
                    "description": "Classic velvety cheesecake on a graham crust with macerated strawberries.",
                    "price": 10.00,
                    "dietary_tags": ["Vegetarian"],
                    "option_groups": [],
                    "is_featured": 0,
                },
            ],
        ),
        (
            "Drinks & Bar",
            "Craft sodas, mocktails, and steakhouse pours",
            6,
            [
                {
                    "name": "Smoked Oak Old Fashioned (Zero-Proof)",
                    "description": "Oak-smoked spiced botanical spirit, demerara syrup, orange peel, and Luxardo cherry.",
                    "price": 9.00,
                    "dietary_tags": ["Gluten-Free", "Vegetarian"],
                    "option_groups": [],
                    "is_featured": 0,
                },
                {
                    "name": "Blackberry Mint Smash",
                    "description": "Fresh muddled blackberries, garden mint, lime juice, and crisp ginger beer.",
                    "price": 7.50,
                    "dietary_tags": ["Gluten-Free", "Vegetarian"],
                    "option_groups": [],
                    "is_featured": 0,
                },
                {
                    "name": "Fresh-Brewed Iced Tea",
                    "description": "Hand-brewed black tea served over crystal ice with fresh lemon.",
                    "price": 4.00,
                    "dietary_tags": ["Gluten-Free", "Vegetarian"],
                    "option_groups": [
                        {
                            "name": "Sweetness",
                            "required": True,
                            "multi": False,
                            "options": [
                                {"label": "Unsweetened", "price": 0},
                                {"label": "Southern Sweet", "price": 0},
                                {"label": "Half & Half", "price": 0},
                            ],
                        }
                    ],
                    "is_featured": 0,
                },
                {
                    "name": "Craft Root Beer",
                    "description": "Small-batch vanilla bean and sassafras draft root beer in a frosted mug.",
                    "price": 4.50,
                    "dietary_tags": ["Gluten-Free", "Vegetarian"],
                    "option_groups": [],
                    "is_featured": 0,
                },
            ],
        ),
    ]

    ts = now_iso()
    for cat_name, cat_desc, cat_order, items in categories_data:
        cur = conn.execute(
            "INSERT INTO categories (name, description, sort_order) VALUES (?, ?, ?)",
            (cat_name, cat_desc, cat_order),
        )
        cat_id = cur.lastrowid
        for idx, item in enumerate(items):
            conn.execute(
                """
                INSERT INTO menu_items
                (category_id, name, description, price, image_url, dietary_tags, option_groups, is_available, is_featured, sort_order, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
                """,
                (
                    cat_id,
                    item["name"],
                    item["description"],
                    item["price"],
                    item.get("image_url", ""),
                    json.dumps(item.get("dietary_tags", [])),
                    json.dumps(item.get("option_groups", [])),
                    item.get("is_featured", 0),
                    idx + 1,
                    ts,
                ),
            )
    conn.commit()


def reset_menu(mode="steakhouse"):
    conn = get_conn()
    conn.execute("DELETE FROM menu_items")
    conn.execute("DELETE FROM categories")
    conn.commit()
    if mode == "steakhouse":
        seed_steakhouse_menu(conn)
    conn.close()


def get_settings():
    conn = get_conn()
    rows = conn.execute("SELECT key, value FROM settings").fetchall()
    conn.close()
    res = {r["key"]: r["value"] for r in rows}
    res["tax_rate"] = float(res.get("tax_rate", "0.085"))
    res["delivery_fee"] = float(res.get("delivery_fee", "4.99"))
    return res


def update_settings(data):
    conn = get_conn()
    allowed = {
        "restaurant_name",
        "tagline",
        "address",
        "phone",
        "currency",
        "tax_rate",
        "delivery_fee",
        "base_url",
    }
    for k, v in data.items():
        if k in allowed:
            conn.execute(
                "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
                (k, str(v)),
            )
    conn.commit()
    conn.close()
    return get_settings()


def serialize_item(row):
    return {
        "id": row["id"],
        "category_id": row["category_id"],
        "name": row["name"],
        "description": row["description"],
        "price": float(row["price"]),
        "image_url": row["image_url"] or "",
        "dietary_tags": json.loads(row["dietary_tags"] or "[]"),
        "option_groups": json.loads(row["option_groups"] or "[]"),
        "is_available": bool(row["is_available"]),
        "is_featured": bool(row["is_featured"]),
        "sort_order": row["sort_order"],
    }


def get_full_menu():
    conn = get_conn()
    cats = conn.execute(
        "SELECT * FROM categories ORDER BY sort_order ASC, id ASC"
    ).fetchall()
    items = conn.execute(
        "SELECT * FROM menu_items ORDER BY sort_order ASC, id ASC"
    ).fetchall()
    conn.close()

    items_by_cat = {}
    all_items = []
    for r in items:
        s = serialize_item(r)
        all_items.append(s)
        items_by_cat.setdefault(s["category_id"], []).append(s)

    categories = []
    for c in cats:
        categories.append(
            {
                "id": c["id"],
                "name": c["name"],
                "description": c["description"] or "",
                "sort_order": c["sort_order"],
                "items": items_by_cat.get(c["id"], []),
            }
        )
    return {"categories": categories, "items": all_items}


def create_category(name, description="", sort_order=None):
    conn = get_conn()
    if sort_order is None:
        row = conn.execute("SELECT COALESCE(MAX(sort_order), 0) + 1 AS nxt FROM categories").fetchone()
        sort_order = row["nxt"]
    cur = conn.execute(
        "INSERT INTO categories (name, description, sort_order) VALUES (?, ?, ?)",
        (name.strip(), description.strip(), int(sort_order)),
    )
    cat_id = cur.lastrowid
    conn.commit()
    row = conn.execute("SELECT * FROM categories WHERE id = ?", (cat_id,)).fetchone()
    conn.close()
    return dict(row)


def update_category(cat_id, data):
    conn = get_conn()
    existing = conn.execute("SELECT * FROM categories WHERE id = ?", (cat_id,)).fetchone()
    if not existing:
        conn.close()
        return None
    name = data.get("name", existing["name"]).strip()
    description = data.get("description", existing["description"]).strip()
    sort_order = int(data.get("sort_order", existing["sort_order"]))
    conn.execute(
        "UPDATE categories SET name = ?, description = ?, sort_order = ? WHERE id = ?",
        (name, description, sort_order, cat_id),
    )
    conn.commit()
    row = conn.execute("SELECT * FROM categories WHERE id = ?", (cat_id,)).fetchone()
    conn.close()
    return dict(row)


def delete_category(cat_id):
    conn = get_conn()
    cur = conn.execute("DELETE FROM categories WHERE id = ?", (cat_id,))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def create_menu_item(data):
    conn = get_conn()
    cat_id = int(data["category_id"])
    row = conn.execute(
        "SELECT COALESCE(MAX(sort_order), 0) + 1 AS nxt FROM menu_items WHERE category_id = ?",
        (cat_id,),
    ).fetchone()
    sort_order = int(data.get("sort_order", row["nxt"]))
    cur = conn.execute(
        """
        INSERT INTO menu_items
        (category_id, name, description, price, image_url, dietary_tags, option_groups, is_available, is_featured, sort_order, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            cat_id,
            data["name"].strip(),
            data.get("description", "").strip(),
            float(data["price"]),
            data.get("image_url", "").strip(),
            json.dumps(data.get("dietary_tags", [])),
            json.dumps(data.get("option_groups", [])),
            1 if data.get("is_available", True) else 0,
            1 if data.get("is_featured", False) else 0,
            sort_order,
            now_iso(),
        ),
    )
    item_id = cur.lastrowid
    conn.commit()
    item_row = conn.execute("SELECT * FROM menu_items WHERE id = ?", (item_id,)).fetchone()
    conn.close()
    return serialize_item(item_row)


def update_menu_item(item_id, data):
    conn = get_conn()
    existing = conn.execute("SELECT * FROM menu_items WHERE id = ?", (item_id,)).fetchone()
    if not existing:
        conn.close()
        return None
    conn.execute(
        """
        UPDATE menu_items SET
            category_id = ?,
            name = ?,
            description = ?,
            price = ?,
            image_url = ?,
            dietary_tags = ?,
            option_groups = ?,
            is_available = ?,
            is_featured = ?,
            sort_order = ?
        WHERE id = ?
        """,
        (
            int(data.get("category_id", existing["category_id"])),
            data.get("name", existing["name"]).strip(),
            data.get("description", existing["description"]).strip(),
            float(data.get("price", existing["price"])),
            data.get("image_url", existing["image_url"]).strip(),
            json.dumps(data["dietary_tags"]) if "dietary_tags" in data else existing["dietary_tags"],
            json.dumps(data["option_groups"]) if "option_groups" in data else existing["option_groups"],
            1 if data.get("is_available", bool(existing["is_available"])) else 0,
            1 if data.get("is_featured", bool(existing["is_featured"])) else 0,
            int(data.get("sort_order", existing["sort_order"])),
            item_id,
        ),
    )
    conn.commit()
    item_row = conn.execute("SELECT * FROM menu_items WHERE id = ?", (item_id,)).fetchone()
    conn.close()
    return serialize_item(item_row)


def set_item_availability(item_id, is_available):
    conn = get_conn()
    cur = conn.execute(
        "UPDATE menu_items SET is_available = ? WHERE id = ?",
        (1 if is_available else 0, item_id),
    )
    conn.commit()
    if cur.rowcount == 0:
        conn.close()
        return None
    row = conn.execute("SELECT * FROM menu_items WHERE id = ?", (item_id,)).fetchone()
    conn.close()
    return serialize_item(row)


def delete_menu_item(item_id):
    conn = get_conn()
    cur = conn.execute("DELETE FROM menu_items WHERE id = ?", (item_id,))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def get_tables():
    conn = get_conn()
    rows = conn.execute("SELECT * FROM dining_tables ORDER BY id ASC").fetchall()
    conn.close()
    return [dict(r) for r in rows]


def create_table(label, seats=4, zone="Main Dining"):
    conn = get_conn()
    cur = conn.execute(
        "INSERT INTO dining_tables (label, seats, zone) VALUES (?, ?, ?)",
        (label.strip(), int(seats), zone.strip() or "Main Dining"),
    )
    tid = cur.lastrowid
    conn.commit()
    row = conn.execute("SELECT * FROM dining_tables WHERE id = ?", (tid,)).fetchone()
    conn.close()
    return dict(row)


def delete_table(table_id):
    conn = get_conn()
    cur = conn.execute("DELETE FROM dining_tables WHERE id = ?", (table_id,))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


def serialize_order(row):
    return {
        "id": row["id"],
        "order_number": row["order_number"],
        "mode": row["mode"],
        "table_label": row["table_label"],
        "customer_name": row["customer_name"],
        "customer_phone": row["customer_phone"],
        "delivery_address": row["delivery_address"],
        "pickup_time": row["pickup_time"],
        "notes": row["notes"],
        "items": json.loads(row["items_json"] or "[]"),
        "subtotal": round(float(row["subtotal"]), 2),
        "tax": round(float(row["tax"]), 2),
        "delivery_fee": round(float(row["delivery_fee"]), 2),
        "tip": round(float(row["tip"]), 2),
        "total": round(float(row["total"]), 2),
        "status": row["status"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def create_order(data):
    settings = get_settings()
    items = data.get("items", [])
    if not items:
        raise ValueError("Order must contain at least one item")

    mode = data.get("mode", "dine_in")
    if mode not in ("dine_in", "pickup", "delivery"):
        raise ValueError("Invalid order mode")

    subtotal = 0.0
    normalized_items = []
    for item in items:
        qty = max(1, int(item.get("quantity", 1)))
        unit_price = float(item.get("unit_price", item.get("price", 0)))
        line_total = round(unit_price * qty, 2)
        subtotal += line_total
        normalized_items.append(
            {
                "item_id": item.get("item_id"),
                "name": item.get("name", "Menu Item"),
                "quantity": qty,
                "unit_price": round(unit_price, 2),
                "line_total": line_total,
                "selections": item.get("selections", []),
                "instructions": item.get("instructions", "").strip(),
            }
        )

    subtotal = round(subtotal, 2)
    tax = round(subtotal * float(settings["tax_rate"]), 2)
    delivery_fee = round(float(settings["delivery_fee"]), 2) if mode == "delivery" else 0.0
    tip = round(max(0.0, float(data.get("tip", 0))), 2)
    total = round(subtotal + tax + delivery_fee + tip, 2)

    conn = get_conn()
    cur = conn.execute("SELECT COALESCE(MAX(id), 100) + 1 AS nxt FROM orders")
    nxt = cur.fetchone()["nxt"]
    order_number = f"EO-{nxt:04d}"
    ts = now_iso()

    cur = conn.execute(
        """
        INSERT INTO orders
        (order_number, mode, table_label, customer_name, customer_phone, delivery_address,
         pickup_time, notes, items_json, subtotal, tax, delivery_fee, tip, total, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'received', ?, ?)
        """,
        (
            order_number,
            mode,
            data.get("table_label", "").strip(),
            data.get("customer_name", "").strip(),
            data.get("customer_phone", "").strip(),
            data.get("delivery_address", "").strip(),
            data.get("pickup_time", "ASAP").strip() or "ASAP",
            data.get("notes", "").strip(),
            json.dumps(normalized_items),
            subtotal,
            tax,
            delivery_fee,
            tip,
            total,
            ts,
            ts,
        ),
    )
    oid = cur.lastrowid
    conn.commit()
    row = conn.execute("SELECT * FROM orders WHERE id = ?", (oid,)).fetchone()
    conn.close()
    return serialize_order(row)


def get_orders(status=None, mode=None):
    conn = get_conn()
    clauses = []
    params = []
    if status and status != "all":
        if status == "active":
            clauses.append("status IN ('received', 'preparing', 'ready')")
        else:
            clauses.append("status = ?")
            params.append(status)
    if mode and mode != "all":
        clauses.append("mode = ?")
        params.append(mode)

    sql = "SELECT * FROM orders"
    if clauses:
        sql += " WHERE " + " AND ".join(clauses)
    sql += " ORDER BY id DESC"

    rows = conn.execute(sql, params).fetchall()
    conn.close()
    return [serialize_order(r) for r in rows]


def get_order(order_id):
    conn = get_conn()
    row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
    conn.close()
    return serialize_order(row) if row else None


def update_order_status(order_id, status):
    if status not in ("received", "preparing", "ready", "completed", "cancelled"):
        raise ValueError("Invalid order status")
    conn = get_conn()
    cur = conn.execute(
        "UPDATE orders SET status = ?, updated_at = ? WHERE id = ?",
        (status, now_iso(), order_id),
    )
    conn.commit()
    if cur.rowcount == 0:
        conn.close()
        return None
    row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
    conn.close()
    return serialize_order(row)


def get_stats():
    conn = get_conn()
    rows = conn.execute("SELECT * FROM orders ORDER BY id DESC").fetchall()
    items_count = conn.execute("SELECT COUNT(*) AS cnt FROM menu_items").fetchone()["cnt"]
    sold_out_count = conn.execute(
        "SELECT COUNT(*) AS cnt FROM menu_items WHERE is_available = 0"
    ).fetchone()["cnt"]
    conn.close()

    today_prefix = datetime.now(timezone.utc).strftime("%Y-%m-%d")

    total_revenue = 0.0
    today_revenue = 0.0
    valid_orders = 0
    today_orders = 0
    active_orders = 0
    status_counts = {"received": 0, "preparing": 0, "ready": 0, "completed": 0, "cancelled": 0}
    mode_counts = {"dine_in": 0, "pickup": 0, "delivery": 0}
    mode_revenue = {"dine_in": 0.0, "pickup": 0.0, "delivery": 0.0}
    dish_tally = {}

    for r in rows:
        st = r["status"]
        status_counts[st] = status_counts.get(st, 0) + 1
        if st in ("received", "preparing", "ready"):
            active_orders += 1
        if st != "cancelled":
            valid_orders += 1
            amt = float(r["total"])
            total_revenue += amt
            m = r["mode"]
            mode_counts[m] = mode_counts.get(m, 0) + 1
            mode_revenue[m] = round(mode_revenue.get(m, 0.0) + amt, 2)
            if (r["created_at"] or "").startswith(today_prefix):
                today_orders += 1
                today_revenue += amt
            for it in json.loads(r["items_json"] or "[]"):
                name = it.get("name", "Unknown")
                qty = int(it.get("quantity", 1))
                rev = float(it.get("line_total", 0))
                if name not in dish_tally:
                    dish_tally[name] = {"name": name, "quantity": 0, "revenue": 0.0}
                dish_tally[name]["quantity"] += qty
                dish_tally[name]["revenue"] = round(dish_tally[name]["revenue"] + rev, 2)

    top_items = sorted(dish_tally.values(), key=lambda x: (-x["quantity"], -x["revenue"]))[:8]
    avg_ticket = round(total_revenue / valid_orders, 2) if valid_orders > 0 else 0.0

    return {
        "total_revenue": round(total_revenue, 2),
        "today_revenue": round(today_revenue, 2),
        "valid_orders": valid_orders,
        "today_orders": today_orders,
        "active_orders": active_orders,
        "avg_ticket": avg_ticket,
        "status_counts": status_counts,
        "mode_counts": mode_counts,
        "mode_revenue": mode_revenue,
        "top_items": top_items,
        "menu_items_count": items_count,
        "sold_out_count": sold_out_count,
    }


def _hash_password(password, salt_hex=None):
    if salt_hex is None:
        salt_hex = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac(
        "sha256", password.encode("utf-8"), bytes.fromhex(salt_hex), 120000
    )
    return salt_hex, dk.hex()


def _verify_password(password, salt_hex, expected_hash_hex):
    _, computed = _hash_password(password, salt_hex)
    return hmac.compare_digest(computed, expected_hash_hex)


def seed_default_staff_auth(conn):
    salt_hex, hash_hex = _hash_password("adminPW1234")
    conn.execute(
        """
        INSERT OR REPLACE INTO staff_auth (id, username, password_salt, password_hash, updated_at)
        VALUES (1, ?, ?, ?, ?)
        """,
        ("admin", salt_hex, hash_hex, now_iso()),
    )
    conn.commit()


def get_staff_username():
    conn = get_conn()
    row = conn.execute("SELECT username FROM staff_auth WHERE id = 1").fetchone()
    conn.close()
    return row["username"] if row else "admin"


def authenticate_staff(username, password):
    conn = get_conn()
    row = conn.execute("SELECT * FROM staff_auth WHERE id = 1").fetchone()
    if not row:
        seed_default_staff_auth(conn)
        row = conn.execute("SELECT * FROM staff_auth WHERE id = 1").fetchone()

    user_ok = hmac.compare_digest(username.strip(), row["username"])
    pass_ok = _verify_password(password or "", row["password_salt"], row["password_hash"])
    if not (user_ok and pass_ok):
        conn.close()
        return None

    # Prune stale sessions and create a new one
    now = time.time()
    conn.execute("DELETE FROM staff_sessions WHERE ? - last_activity > ?", (now, SESSION_TIMEOUT_SECONDS))
    token = secrets.token_urlsafe(32)
    conn.execute(
        "INSERT INTO staff_sessions (token, username, last_activity, created_at) VALUES (?, ?, ?, ?)",
        (token, row["username"], now, now_iso()),
    )
    conn.commit()
    conn.close()
    return {
        "token": token,
        "username": row["username"],
        "expires_in": SESSION_TIMEOUT_SECONDS,
    }


def validate_session(token, touch=True):
    if not token:
        return None
    conn = get_conn()
    row = conn.execute("SELECT * FROM staff_sessions WHERE token = ?", (token,)).fetchone()
    if not row:
        conn.close()
        return None

    now = time.time()
    elapsed = now - float(row["last_activity"])
    if elapsed > SESSION_TIMEOUT_SECONDS:
        conn.execute("DELETE FROM staff_sessions WHERE token = ?", (token,))
        conn.commit()
        conn.close()
        return None

    if touch:
        conn.execute("UPDATE staff_sessions SET last_activity = ? WHERE token = ?", (now, token))
        conn.commit()
        remaining = SESSION_TIMEOUT_SECONDS
    else:
        remaining = max(0, int(SESSION_TIMEOUT_SECONDS - elapsed))

    username = row["username"]
    conn.close()
    return {"username": username, "expires_in": remaining}


def delete_session(token):
    if not token:
        return
    conn = get_conn()
    conn.execute("DELETE FROM staff_sessions WHERE token = ?", (token,))
    conn.commit()
    conn.close()


def update_staff_credentials(current_password, new_username=None, new_password=None, current_token=None):
    conn = get_conn()
    row = conn.execute("SELECT * FROM staff_auth WHERE id = 1").fetchone()
    if not row:
        conn.close()
        raise ValueError("Staff credentials not initialized")

    if not _verify_password(current_password or "", row["password_salt"], row["password_hash"]):
        conn.close()
        raise ValueError("Current password is incorrect")

    username = (new_username or "").strip() or row["username"]
    if len(username) < 3:
        conn.close()
        raise ValueError("Username must be at least 3 characters")

    salt_hex = row["password_salt"]
    hash_hex = row["password_hash"]
    if new_password is not None and new_password != "":
        if len(new_password) < 6:
            conn.close()
            raise ValueError("New password must be at least 6 characters")
        salt_hex, hash_hex = _hash_password(new_password)

    conn.execute(
        """
        UPDATE staff_auth
        SET username = ?, password_salt = ?, password_hash = ?, updated_at = ?
        WHERE id = 1
        """,
        (username, salt_hex, hash_hex, now_iso()),
    )

    # Keep current session active with updated username; invalidate other sessions
    if current_token:
        conn.execute("DELETE FROM staff_sessions WHERE token != ?", (current_token,))
        conn.execute(
            "UPDATE staff_sessions SET username = ?, last_activity = ? WHERE token = ?",
            (username, time.time(), current_token),
        )
    conn.commit()
    conn.close()
    return {"username": username}
