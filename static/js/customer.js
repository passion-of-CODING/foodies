(function () {
  "use strict";

  const state = {
    config: {
      restaurant_name: "Ember & Oak Steakhouse",
      tagline: "Prime Cuts, Open-Flame Grill & Classic Sides",
      currency: "$",
      tax_rate: 0.085,
      delivery_fee: 4.99,
    },
    categories: [],
    items: [],
    tables: [],
    mode: "dine_in",
    qrTable: "",
    selectedTable: "",
    search: "",
    dietaryTag: "all",
    cart: [],
    tipRate: 0.18,
    checkoutForm: {
      customer_name: "",
      customer_phone: "",
      delivery_address: "",
      pickup_time: "ASAP",
      notes: "",
    },
    activeDish: null,
    activeDishQty: 1,
    activeOrderIds: [],
    trackedOrders: [],
    selectedTrackedOrderId: null,
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function esc(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function money(n) {
    return (state.config.currency || "$") + Number(n || 0).toFixed(2);
  }

  function showToast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function categoryEmblem(catName, itemName) {
    const text = (catName + " " + itemName).toLowerCase();
    if (text.includes("ribeye") || text.includes("filet") || text.includes("strip") || text.includes("sirloin") || text.includes("steak")) return "🥩";
    if (text.includes("burger") || text.includes("sandwich")) return "🍔";
    if (text.includes("rib")) return "🍖";
    if (text.includes("salmon") || text.includes("fish")) return "🐟";
    if (text.includes("shrimp")) return "🍤";
    if (text.includes("salad") || text.includes("wedge")) return "🥗";
    if (text.includes("soup")) return "🍲";
    if (text.includes("onion") || text.includes("fries")) return "🧅";
    if (text.includes("potato") || text.includes("mash")) return "🥔";
    if (text.includes("mac") || text.includes("spinach") || text.includes("asparagus") || text.includes("side")) return "🥘";
    if (text.includes("cake") || text.includes("dessert") || text.includes("pie")) return "🍰";
    if (text.includes("tea") || text.includes("beer") || text.includes("drink") || text.includes("bar") || text.includes("cocktail") || text.includes("smash") || text.includes("fashioned")) return "🥃";
    return "🔥";
  }

  function tagClass(tag) {
    const t = tag.toLowerCase();
    if (t.includes("gluten")) return "tag-gf";
    if (t.includes("veg")) return "tag-veg";
    if (t.includes("spicy")) return "tag-spicy";
    return "tag-pick";
  }

  function loadStorage() {
    try {
      const savedCart = JSON.parse(localStorage.getItem("eo_cart") || "[]");
      if (Array.isArray(savedCart)) state.cart = savedCart;
      const savedOrders = JSON.parse(localStorage.getItem("eo_order_ids") || "[]");
      if (Array.isArray(savedOrders)) state.activeOrderIds = savedOrders;
    } catch (_) {}
  }

  function saveCart() {
    localStorage.setItem("eo_cart", JSON.stringify(state.cart));
  }

  function saveOrderIds() {
    localStorage.setItem("eo_order_ids", JSON.stringify(state.activeOrderIds.slice(0, 10)));
  }

  function parseUrlParams() {
    const params = new URLSearchParams(window.location.search);
    const tbl = (params.get("table") || "").trim();
    const mode = (params.get("mode") || "").trim();
    if (tbl) {
      state.qrTable = tbl;
      state.selectedTable = tbl;
      state.mode = "dine_in";
    } else if (mode === "pickup" || mode === "delivery" || mode === "dine_in") {
      state.mode = mode;
    }
  }

  async function api(path, opts) {
    const res = await fetch(path, opts);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "Request failed");
    return data;
  }

  async function init() {
    loadStorage();
    parseUrlParams();
    bindStaticEvents();

    try {
      const [cfg, menu, tablesRes] = await Promise.all([
        api("/api/config"),
        api("/api/menu"),
        api("/api/tables"),
      ]);
      state.config = cfg;
      state.categories = menu.categories || [];
      state.items = menu.items || [];
      state.tables = tablesRes.tables || [];

      if (!state.selectedTable && state.tables.length > 0) {
        state.selectedTable = state.tables[0].label;
      }

      applyBranding();
      renderModeUI();
      renderCategoryNav();
      renderMenu();
      updateCartBadges();

      if (state.activeOrderIds.length > 0) {
        await refreshTrackedOrders();
      }
    } catch (err) {
      $("#menu-container").innerHTML = `<div class="empty-state">Unable to load menu: ${esc(err.message)}</div>`;
    }

    // Live polling for active orders (3s) & menu availability sync (15s)
    setInterval(() => {
      if (state.activeOrderIds.length > 0) refreshTrackedOrders();
    }, 3000);

    setInterval(async () => {
      try {
        const menu = await api("/api/menu");
        state.categories = menu.categories || [];
        state.items = menu.items || [];
        renderCategoryNav();
        renderMenu();
      } catch (_) {}
    }, 15000);
  }

  function applyBranding() {
    document.title = `${state.config.restaurant_name} — Order Menu`;
    $("#brand-name").textContent = state.config.restaurant_name;
    $("#brand-tagline").textContent = state.config.tagline || "";
    $("#footer-brand").textContent = state.config.restaurant_name;
    $("#footer-address").textContent = [state.config.address, state.config.phone]
      .filter(Boolean)
      .join(" · ");
  }

  function renderModeUI() {
    $$(".mode-pill").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === state.mode);
    });

    const ctx = $("#qr-context-text");
    if (state.mode === "dine_in") {
      if (state.qrTable) {
        ctx.innerHTML = `<strong>QR Verified · Seated at ${esc(state.qrTable)}</strong> — Order right to your table`;
      } else {
        ctx.innerHTML = `<strong>Dine-In Ordering</strong> — Select your table number at checkout`;
      }
    } else if (state.mode === "pickup") {
      ctx.innerHTML = `<strong>Carryout Pickup</strong> — Fresh off the grill, ready at the host stand`;
    } else {
      ctx.innerHTML = `<strong>Local Delivery</strong> — Delivered hot (${money(state.config.delivery_fee)} delivery fee)`;
    }
  }

  function renderCategoryNav() {
    const nav = $("#category-nav");
    if (!state.categories.length) {
      nav.innerHTML = "";
      return;
    }
    nav.innerHTML = state.categories
      .map(
        (c, i) =>
          `<button class="cat-pill ${i === 0 ? "active" : ""}" data-cat-id="${c.id}">${esc(c.name)}</button>`
      )
      .join("");
  }

  function renderMenu() {
    const container = $("#menu-container");
    const q = state.search.trim().toLowerCase();
    const tag = state.dietaryTag;

    if (!state.categories.length) {
      container.innerHTML = `
        <div class="empty-state">
          <h3>Menu Coming Soon</h3>
          <p>No menu items have been published yet. Staff can add dishes in the <a href="/staff" style="color:var(--accent);text-decoration:underline;">Staff Portal</a>.</p>
        </div>`;
      return;
    }

    let html = "";
    let totalShown = 0;

    for (const cat of state.categories) {
      const filtered = (cat.items || []).filter((item) => {
        if (q) {
          const hay = (item.name + " " + item.description + " " + cat.name).toLowerCase();
          if (!hay.includes(q)) return false;
        }
        if (tag !== "all") {
          if (!(item.dietary_tags || []).includes(tag)) return false;
        }
        return true;
      });

      if (!filtered.length) continue;
      totalShown += filtered.length;

      html += `
        <section class="category-section" id="cat-${cat.id}">
          <div class="category-header">
            <h2>${esc(cat.name)}</h2>
            ${cat.description ? `<p>${esc(cat.description)}</p>` : ""}
          </div>
          <div class="menu-grid">
            ${filtered.map((item) => renderDishCard(item, cat.name)).join("")}
          </div>
        </section>`;
    }

    if (totalShown === 0) {
      container.innerHTML = `
        <div class="empty-state">
          <h3>No matching dishes found</h3>
          <p>Try clearing your search or switching dietary filters.</p>
        </div>`;
      return;
    }

    container.innerHTML = html;
  }

  function renderDishCard(item, catName) {
    const soldOut = !item.is_available;
    const hasOptions = (item.option_groups || []).length > 0;
    const mediaHtml = item.image_url
      ? `<img src="${esc(item.image_url)}" alt="${esc(item.name)}" loading="lazy" />`
      : `<div class="dish-placeholder-icon" aria-hidden="true">${categoryEmblem(catName, item.name)}</div>`;

    const badges = [];
    if (soldOut) badges.push(`<span class="tag tag-soldout">Sold Out</span>`);
    else if (item.is_featured) badges.push(`<span class="tag tag-pick">★ Signature</span>`);

    const tagsHtml = (item.dietary_tags || [])
      .map((t) => `<span class="tag ${tagClass(t)}">${esc(t)}</span>`)
      .join("");

    return `
      <article class="dish-card ${soldOut ? "sold-out" : ""}" data-item-id="${item.id}">
        <div class="dish-media">
          ${mediaHtml}
          <div class="dish-media-badge">${badges.join("")}</div>
        </div>
        <div class="dish-body">
          <div class="dish-title-row">
            <h3 class="dish-title">${esc(item.name)}</h3>
            <span class="dish-price">${money(item.price)}</span>
          </div>
          <p class="dish-desc">${esc(item.description || "")}</p>
          <div class="dish-footer">
            <div class="dish-tags">${tagsHtml}</div>
            <button class="btn ${soldOut ? "btn-outline" : "btn-primary"} btn-sm js-open-dish"
              data-item-id="${item.id}" ${soldOut ? "disabled" : ""}>
              ${soldOut ? "Unavailable" : hasOptions ? "Customize +" : "Add +"}
            </button>
          </div>
        </div>
      </article>`;
  }

  /* ---------- Dish Customization Modal ---------- */
  function openDishModal(itemId) {
    const item = state.items.find((i) => i.id === Number(itemId));
    if (!item || !item.is_available) return;

    state.activeDish = item;
    state.activeDishQty = 1;

    $("#dish-modal-title").textContent = item.name;
    $("#dish-modal-subtitle").textContent = `${money(item.price)} · ${item.description || ""}`;
    $("#dish-qty-val").textContent = "1";

    const groups = item.option_groups || [];
    let bodyHtml = "";

    if (item.image_url) {
      bodyHtml += `<div style="margin-bottom:14px;border-radius:12px;overflow:hidden;max-height:190px;">
        <img src="${esc(item.image_url)}" alt="${esc(item.name)}" style="width:100%;height:190px;object-fit:cover;display:block;" />
      </div>`;
    }

    groups.forEach((g, gIdx) => {
      const inputType = g.multi ? "checkbox" : "radio";
      const opts = g.options || [];
      bodyHtml += `
        <div class="opt-group" data-group-idx="${gIdx}">
          <div class="opt-group-head">
            <span class="opt-group-title">${esc(g.name)}</span>
            <span class="opt-req">${g.required ? "Required" : g.multi ? "Optional · Select any" : "Optional"}</span>
          </div>
          ${opts
            .map((opt, oIdx) => {
              // Smart default for required single-choice groups (prefer Medium Rare if present!)
              let checked = false;
              if (g.required && !g.multi) {
                const mrIdx = opts.findIndex((o) => o.label.toLowerCase().includes("medium rare"));
                checked = mrIdx >= 0 ? oIdx === mrIdx : oIdx === 0;
              }
              const priceLabel = Number(opt.price) > 0 ? `+${money(opt.price)}` : "Included";
              return `
                <div class="opt-choice">
                  <label>
                    <input type="${inputType}" name="og-${gIdx}" value="${oIdx}"
                      data-price="${Number(opt.price || 0)}"
                      data-label="${esc(opt.label)}"
                      data-group="${esc(g.name)}"
                      ${checked ? "checked" : ""} />
                    <span>${esc(opt.label)}</span>
                  </label>
                  <span class="opt-price">${priceLabel}</span>
                </div>`;
            })
            .join("")}
        </div>`;
    });

    bodyHtml += `
      <div class="field" style="margin-top:8px;">
        <label for="dish-instructions">Special Instructions (Allergies, sauces on side, etc.)</label>
        <textarea id="dish-instructions" class="textarea" placeholder="e.g., Sauce on the side, light salt, allergy to nuts..."></textarea>
      </div>`;

    $("#dish-modal-body").innerHTML = bodyHtml;
    recalcDishModalPrice();
    $("#dish-modal-backdrop").classList.remove("hidden");
  }

  function recalcDishModalPrice() {
    if (!state.activeDish) return;
    let unit = Number(state.activeDish.price);
    $$("#dish-modal-body input:checked").forEach((inp) => {
      unit += Number(inp.dataset.price || 0);
    });
    const total = unit * state.activeDishQty;
    $("#dish-calc-price").textContent = money(total);
  }

  function addActiveDishToCart() {
    const item = state.activeDish;
    if (!item) return;

    // Validate required option groups
    const groups = item.option_groups || [];
    for (let gIdx = 0; gIdx < groups.length; gIdx++) {
      if (groups[gIdx].required) {
        const chosen = $$(`#dish-modal-body input[name="og-${gIdx}"]:checked`);
        if (chosen.length === 0) {
          showToast(`Please select an option for "${groups[gIdx].name}"`);
          return;
        }
      }
    }

    const selections = [];
    let unitPrice = Number(item.price);
    $$("#dish-modal-body input:checked").forEach((inp) => {
      const p = Number(inp.dataset.price || 0);
      unitPrice += p;
      selections.push({
        group: inp.dataset.group,
        label: inp.dataset.label,
        price: p,
      });
    });

    const instructions = ($("#dish-instructions")?.value || "").trim();

    state.cart.push({
      uid: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      item_id: item.id,
      name: item.name,
      quantity: state.activeDishQty,
      unit_price: Number(unitPrice.toFixed(2)),
      selections,
      instructions,
    });

    saveCart();
    updateCartBadges();
    closeDishModal();
    showToast(`Added ${state.activeDishQty} × ${item.name}`);
  }

  function closeDishModal() {
    $("#dish-modal-backdrop").classList.add("hidden");
    state.activeDish = null;
  }

  /* ---------- Cart & Checkout Drawer ---------- */
  function cartTotals() {
    const subtotal = state.cart.reduce((s, it) => s + it.unit_price * it.quantity, 0);
    const tax = subtotal * Number(state.config.tax_rate || 0);
    const deliveryFee = state.mode === "delivery" && state.cart.length > 0 ? Number(state.config.delivery_fee || 0) : 0;
    const tip = subtotal * state.tipRate;
    const total = subtotal + tax + deliveryFee + tip;
    return { subtotal, tax, deliveryFee, tip, total };
  }

  function updateCartBadges() {
    const count = state.cart.reduce((s, it) => s + it.quantity, 0);
    const { subtotal } = cartTotals();
    $("#top-cart-count").textContent = count;
    $("#float-cart-count").textContent = count;
    $("#float-cart-total").textContent = money(subtotal);
    $("#floating-cart-bar").classList.toggle("hidden", count === 0);
  }

  function openCartDrawer() {
    renderCartDrawer();
    $("#cart-drawer-backdrop").classList.remove("hidden");
  }

  function closeCartDrawer() {
    $("#cart-drawer-backdrop").classList.add("hidden");
  }

  function renderCartDrawer() {
    const body = $("#cart-drawer-body");
    const footer = $("#cart-drawer-footer");

    if (state.cart.length === 0) {
      body.innerHTML = `
        <div class="empty-state">
          <div style="font-size:40px;margin-bottom:8px;">🍽️</div>
          <h3>Your order is empty</h3>
          <p>Browse our prime steaks, sides, and drinks to start building your order.</p>
        </div>`;
      footer.innerHTML = `<button class="btn btn-dark btn-block" id="btn-empty-browse">Browse Menu</button>`;
      $("#btn-empty-browse").addEventListener("click", closeCartDrawer);
      return;
    }

    const itemsHtml = state.cart
      .map((it) => {
        const mods = (it.selections || [])
          .map((s) => `${esc(s.label)}${s.price > 0 ? ` (+${money(s.price)})` : ""}`)
          .join(" · ");
        return `
          <div class="cart-item">
            <div class="cart-item-top">
              <div>
                <strong>${esc(it.name)}</strong>
                ${mods ? `<div class="cart-item-mods">${mods}</div>` : ""}
                ${it.instructions ? `<div class="cart-item-note">Note: ${esc(it.instructions)}</div>` : ""}
              </div>
              <strong>${money(it.unit_price * it.quantity)}</strong>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;margin-top:6px;">
              <div class="qty-stepper">
                <button type="button" class="js-cart-dec" data-uid="${it.uid}">−</button>
                <span>${it.quantity}</span>
                <button type="button" class="js-cart-inc" data-uid="${it.uid}">+</button>
              </div>
              <button type="button" class="btn btn-outline btn-sm js-cart-rem" data-uid="${it.uid}">Remove</button>
            </div>
          </div>`;
      })
      .join("");

    // Mode-specific checkout form
    const tableOptions = state.tables.map((t) => t.label);
    if (state.qrTable && !tableOptions.includes(state.qrTable)) {
      tableOptions.unshift(state.qrTable);
    }

    let modeFieldsHtml = "";
    if (state.mode === "dine_in") {
      modeFieldsHtml = `
        <div class="field">
          <label for="co-table">Table Number</label>
          <select id="co-table" class="select">
            ${tableOptions
              .map(
                (lbl) =>
                  `<option value="${esc(lbl)}" ${lbl === state.selectedTable ? "selected" : ""}>${esc(lbl)}</option>`
              )
              .join("")}
          </select>
        </div>
        <div class="field">
          <label for="co-name">Guest Name (Optional)</label>
          <input id="co-name" class="input" placeholder="e.g., Alex" value="${esc(state.checkoutForm.customer_name)}" />
        </div>`;
    } else if (state.mode === "pickup") {
      modeFieldsHtml = `
        <div class="form-grid-2">
          <div class="field">
            <label for="co-name">Your Name *</label>
            <input id="co-name" class="input" placeholder="Full name" value="${esc(state.checkoutForm.customer_name)}" />
          </div>
          <div class="field">
            <label for="co-phone">Phone Number *</label>
            <input id="co-phone" class="input" placeholder="(555) 123-4567" value="${esc(state.checkoutForm.customer_phone)}" />
          </div>
        </div>
        <div class="field">
          <label for="co-pickup-time">Pickup Time</label>
          <select id="co-pickup-time" class="select">
            ${["ASAP (~20 min)", "In 30 minutes", "In 45 minutes", "In 1 hour"]
              .map(
                (t) =>
                  `<option value="${esc(t)}" ${t === state.checkoutForm.pickup_time ? "selected" : ""}>${esc(t)}</option>`
              )
              .join("")}
          </select>
        </div>`;
    } else {
      modeFieldsHtml = `
        <div class="form-grid-2">
          <div class="field">
            <label for="co-name">Your Name *</label>
            <input id="co-name" class="input" placeholder="Full name" value="${esc(state.checkoutForm.customer_name)}" />
          </div>
          <div class="field">
            <label for="co-phone">Phone Number *</label>
            <input id="co-phone" class="input" placeholder="(555) 123-4567" value="${esc(state.checkoutForm.customer_phone)}" />
          </div>
        </div>
        <div class="field">
          <label for="co-address">Delivery Address *</label>
          <input id="co-address" class="input" placeholder="Street address, Apt/Suite" value="${esc(state.checkoutForm.delivery_address)}" />
        </div>`;
    }

    body.innerHTML = `
      <div style="margin-bottom:16px;">${itemsHtml}</div>

      <div style="margin-bottom:14px;">
        <label style="display:block;font-size:13px;font-weight:700;margin-bottom:6px;">Order Type</label>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;">
          <button type="button" class="tip-btn js-drawer-mode ${state.mode === "dine_in" ? "active" : ""}" data-mode="dine_in">🍽️ Dine-In</button>
          <button type="button" class="tip-btn js-drawer-mode ${state.mode === "pickup" ? "active" : ""}" data-mode="pickup">🛍️ Pickup</button>
          <button type="button" class="tip-btn js-drawer-mode ${state.mode === "delivery" ? "active" : ""}" data-mode="delivery">🚗 Delivery</button>
        </div>
      </div>

      ${modeFieldsHtml}

      <div class="field">
        <label for="co-notes">Order Notes for Kitchen / Runner</label>
        <input id="co-notes" class="input" placeholder="Extra napkins, utensils, gate code..." value="${esc(state.checkoutForm.notes)}" />
      </div>

      <div style="margin-top:10px;">
        <label style="display:block;font-size:13px;font-weight:700;margin-bottom:6px;">Add Tip for Staff</label>
        <div class="tip-row">
          ${[
            { r: 0, l: "No Tip" },
            { r: 0.15, l: "15%" },
            { r: 0.18, l: "18%" },
            { r: 0.2, l: "20%" },
          ]
            .map(
              (t) =>
                `<button type="button" class="tip-btn js-tip-btn ${state.tipRate === t.r ? "active" : ""}" data-rate="${t.r}">${t.l}</button>`
            )
            .join("")}
        </div>
      </div>`;

    const totals = cartTotals();
    footer.innerHTML = `
      <div style="width:100%;margin-bottom:10px;">
        <div class="summary-row"><span>Subtotal</span><span>${money(totals.subtotal)}</span></div>
        <div class="summary-row"><span>Tax (${(Number(state.config.tax_rate) * 100).toFixed(1)}%)</span><span>${money(totals.tax)}</span></div>
        ${state.mode === "delivery" ? `<div class="summary-row"><span>Delivery Fee</span><span>${money(totals.deliveryFee)}</span></div>` : ""}
        <div class="summary-row"><span>Tip (${Math.round(state.tipRate * 100)}%)</span><span>${money(totals.tip)}</span></div>
        <div class="summary-row total"><span>Total</span><span>${money(totals.total)}</span></div>
      </div>
      <button type="button" class="btn btn-primary btn-lg btn-block" id="btn-place-order">
        Place Order · ${money(totals.total)}
      </button>`;

    bindCartDrawerEvents();
  }

  function syncCheckoutInputs() {
    if ($("#co-table")) state.selectedTable = $("#co-table").value;
    if ($("#co-name")) state.checkoutForm.customer_name = $("#co-name").value;
    if ($("#co-phone")) state.checkoutForm.customer_phone = $("#co-phone").value;
    if ($("#co-address")) state.checkoutForm.delivery_address = $("#co-address").value;
    if ($("#co-pickup-time")) state.checkoutForm.pickup_time = $("#co-pickup-time").value;
    if ($("#co-notes")) state.checkoutForm.notes = $("#co-notes").value;
  }

  function bindCartDrawerEvents() {
    $$(".js-cart-inc").forEach((b) =>
      b.addEventListener("click", () => {
        syncCheckoutInputs();
        const it = state.cart.find((x) => x.uid === b.dataset.uid);
        if (it) it.quantity++;
        saveCart();
        updateCartBadges();
        renderCartDrawer();
      })
    );
    $$(".js-cart-dec").forEach((b) =>
      b.addEventListener("click", () => {
        syncCheckoutInputs();
        const idx = state.cart.findIndex((x) => x.uid === b.dataset.uid);
        if (idx >= 0) {
          if (state.cart[idx].quantity > 1) state.cart[idx].quantity--;
          else state.cart.splice(idx, 1);
        }
        saveCart();
        updateCartBadges();
        renderCartDrawer();
      })
    );
    $$(".js-cart-rem").forEach((b) =>
      b.addEventListener("click", () => {
        syncCheckoutInputs();
        state.cart = state.cart.filter((x) => x.uid !== b.dataset.uid);
        saveCart();
        updateCartBadges();
        renderCartDrawer();
      })
    );
    $$(".js-drawer-mode").forEach((b) =>
      b.addEventListener("click", () => {
        syncCheckoutInputs();
        state.mode = b.dataset.mode;
        renderModeUI();
        renderCartDrawer();
      })
    );
    $$(".js-tip-btn").forEach((b) =>
      b.addEventListener("click", () => {
        syncCheckoutInputs();
        state.tipRate = Number(b.dataset.rate);
        renderCartDrawer();
      })
    );

    const placeBtn = $("#btn-place-order");
    if (placeBtn) placeBtn.addEventListener("click", submitOrder);
  }

  async function submitOrder() {
    syncCheckoutInputs();
    const f = state.checkoutForm;

    if (state.mode === "dine_in" && !state.selectedTable) {
      showToast("Please choose your table number");
      return;
    }
    if (state.mode === "pickup" && (!f.customer_name.trim() || !f.customer_phone.trim())) {
      showToast("Please enter your name and phone for pickup");
      return;
    }
    if (
      state.mode === "delivery" &&
      (!f.customer_name.trim() || !f.customer_phone.trim() || !f.delivery_address.trim())
    ) {
      showToast("Please enter name, phone, and delivery address");
      return;
    }

    const totals = cartTotals();
    const payload = {
      mode: state.mode,
      table_label: state.mode === "dine_in" ? state.selectedTable : "",
      customer_name: f.customer_name.trim(),
      customer_phone: f.customer_phone.trim(),
      delivery_address: state.mode === "delivery" ? f.delivery_address.trim() : "",
      pickup_time: state.mode === "pickup" ? f.pickup_time : "ASAP",
      notes: f.notes.trim(),
      tip: Number(totals.tip.toFixed(2)),
      items: state.cart.map((it) => ({
        item_id: it.item_id,
        name: it.name,
        quantity: it.quantity,
        unit_price: it.unit_price,
        selections: it.selections,
        instructions: it.instructions,
      })),
    };

    const btn = $("#btn-place-order");
    btn.disabled = true;
    btn.textContent = "Sending to Kitchen...";

    try {
      const order = await api("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      state.cart = [];
      saveCart();
      updateCartBadges();

      state.activeOrderIds.unshift(order.id);
      saveOrderIds();
      state.selectedTrackedOrderId = order.id;

      closeCartDrawer();
      await refreshTrackedOrders();
      openTrackerModal(order.id);
      showToast(`Order ${order.order_number} sent to the kitchen!`);
    } catch (err) {
      showToast("Order failed: " + err.message);
      btn.disabled = false;
      btn.textContent = `Place Order · ${money(totals.total)}`;
    }
  }

  /* ---------- Live Order Tracker ---------- */
  async function refreshTrackedOrders() {
    const results = [];
    for (const id of state.activeOrderIds) {
      try {
        const o = await api(`/api/orders/${id}`);
        results.push(o);
      } catch (_) {}
    }
    state.trackedOrders = results;

    const btn = $("#btn-track-orders");
    $("#my-orders-count").textContent = results.length;
    btn.style.display = results.length > 0 ? "inline-flex" : "none";

    const strip = $("#active-order-strip");
    const latestActive = results.find((o) => ["received", "preparing", "ready"].includes(o.status)) || results[0];
    if (latestActive) {
      strip.style.display = "flex";
      $("#strip-order-num").textContent = latestActive.order_number;
      const badge = $("#strip-order-status");
      badge.className = `status-badge status-${latestActive.status}`;
      badge.textContent = statusLabel(latestActive.status);
      $("#strip-order-meta").textContent = orderModeSummary(latestActive);
      $("#btn-view-tracker").onclick = () => openTrackerModal(latestActive.id);
    } else {
      strip.style.display = "none";
    }

    if (!$("#tracker-modal-backdrop").classList.contains("hidden")) {
      renderTrackerModalBody();
    }
  }

  function statusLabel(st) {
    return (
      {
        received: "Order Received",
        preparing: "On the Grill / Preparing",
        ready: "Ready!",
        completed: "Completed",
        cancelled: "Cancelled",
      }[st] || st
    );
  }

  function orderModeSummary(o) {
    if (o.mode === "dine_in") return `Dine-In · ${o.table_label || "Table"}`;
    if (o.mode === "pickup") return `Pickup · ${o.pickup_time || "ASAP"}`;
    return `Delivery · ${o.delivery_address || ""}`;
  }

  function openTrackerModal(orderId) {
    state.selectedTrackedOrderId = orderId || (state.trackedOrders[0] && state.trackedOrders[0].id);
    renderTrackerModalBody();
    $("#tracker-modal-backdrop").classList.remove("hidden");
  }

  function renderTrackerModalBody() {
    const body = $("#tracker-modal-body");
    if (!state.trackedOrders.length) {
      body.innerHTML = `<div class="empty-state">No recent orders found on this device.</div>`;
      return;
    }

    const order =
      state.trackedOrders.find((o) => o.id === state.selectedTrackedOrderId) || state.trackedOrders[0];

    $("#tracker-title").textContent = `Order ${order.order_number}`;
    $("#tracker-subtitle").textContent = `${orderModeSummary(order)} · Live kitchen sync`;

    const orderRank = { received: 1, preparing: 2, ready: 3, completed: 4, cancelled: 0 }[order.status] || 1;
    const stepCls = (stepNum) => {
      if (order.status === "cancelled") return "";
      if (orderRank > stepNum) return "done";
      if (orderRank === stepNum) return "current";
      return "";
    };

    const switcher =
      state.trackedOrders.length > 1
        ? `<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px;">
            ${state.trackedOrders
              .map(
                (o) =>
                  `<button class="chip ${o.id === order.id ? "active" : ""} js-switch-track" data-oid="${o.id}">${esc(o.order_number)} (${o.status})</button>`
              )
              .join("")}
          </div>`
        : "";

    const statusBanner =
      order.status === "cancelled"
        ? `<div style="padding:12px;border-radius:10px;background:#fee2e2;color:#991b1b;font-weight:700;margin-bottom:14px;">This order was cancelled by the restaurant.</div>`
        : `<div class="tracker-steps">
            <div class="tracker-step ${stepCls(1)}">1. Received<br/><small>In Kitchen Queue</small></div>
            <div class="tracker-step ${stepCls(2)}">2. Preparing<br/><small>Firing on Grill</small></div>
            <div class="tracker-step ${stepCls(3)}">3. Ready<br/><small>${order.mode === "dine_in" ? "Coming to Table" : order.mode === "pickup" ? "Ready at Counter" : "Out for Delivery"}</small></div>
          </div>`;

    const itemsList = (order.items || [])
      .map((it) => {
        const mods = (it.selections || []).map((s) => esc(s.label)).join(", ");
        return `
          <div style="display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--border);">
            <div>
              <strong>${it.quantity} × ${esc(it.name)}</strong>
              ${mods ? `<div style="font-size:12.5px;color:var(--text-muted);">${mods}</div>` : ""}
              ${it.instructions ? `<div style="font-size:12px;color:var(--accent);">Note: ${esc(it.instructions)}</div>` : ""}
            </div>
            <strong>${money(it.line_total)}</strong>
          </div>`;
      })
      .join("");

    body.innerHTML = `
      ${switcher}
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
        <span class="status-badge status-${order.status}">${statusLabel(order.status)}</span>
        <span style="font-size:12.5px;color:var(--text-muted);">Placed ${new Date(order.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</span>
      </div>
      ${statusBanner}
      <div style="margin-top:12px;">${itemsList}</div>
      <div style="margin-top:12px;">
        <div class="summary-row"><span>Subtotal</span><span>${money(order.subtotal)}</span></div>
        <div class="summary-row"><span>Tax</span><span>${money(order.tax)}</span></div>
        ${order.delivery_fee > 0 ? `<div class="summary-row"><span>Delivery Fee</span><span>${money(order.delivery_fee)}</span></div>` : ""}
        ${order.tip > 0 ? `<div class="summary-row"><span>Tip</span><span>${money(order.tip)}</span></div>` : ""}
        <div class="summary-row total"><span>Total</span><span>${money(order.total)}</span></div>
      </div>`;

    $$(".js-switch-track").forEach((b) =>
      b.addEventListener("click", () => {
        state.selectedTrackedOrderId = Number(b.dataset.oid);
        renderTrackerModalBody();
      })
    );
  }

  /* ---------- Event Wiring ---------- */
  function bindStaticEvents() {
    $$(".mode-pill").forEach((btn) =>
      btn.addEventListener("click", () => {
        state.mode = btn.dataset.mode;
        renderModeUI();
      })
    );

    $("#menu-search").addEventListener("input", (e) => {
      state.search = e.target.value;
      renderMenu();
    });

    $("#dietary-filters").addEventListener("click", (e) => {
      const chip = e.target.closest(".chip");
      if (!chip) return;
      state.dietaryTag = chip.dataset.tag;
      $$("#dietary-filters .chip").forEach((c) => c.classList.toggle("active", c === chip));
      renderMenu();
    });

    $("#category-nav").addEventListener("click", (e) => {
      const pill = e.target.closest(".cat-pill");
      if (!pill) return;
      $$("#category-nav .cat-pill").forEach((p) => p.classList.toggle("active", p === pill));
      const target = $(`#cat-${pill.dataset.catId}`);
      if (target) target.scrollIntoView({ behavior: "smooth", block: "start" });
    });

    $("#menu-container").addEventListener("click", (e) => {
      const btn = e.target.closest(".js-open-dish");
      if (btn) {
        openDishModal(btn.dataset.itemId);
        return;
      }
      const card = e.target.closest(".dish-card");
      if (card && !card.classList.contains("sold-out")) {
        openDishModal(card.dataset.itemId);
      }
    });

    $("#dish-modal-close").addEventListener("click", closeDishModal);
    $("#dish-modal-backdrop").addEventListener("click", (e) => {
      if (e.target === $("#dish-modal-backdrop")) closeDishModal();
    });
    $("#dish-modal-body").addEventListener("change", recalcDishModalPrice);
    $("#dish-qty-minus").addEventListener("click", () => {
      if (state.activeDishQty > 1) {
        state.activeDishQty--;
        $("#dish-qty-val").textContent = state.activeDishQty;
        recalcDishModalPrice();
      }
    });
    $("#dish-qty-plus").addEventListener("click", () => {
      state.activeDishQty++;
      $("#dish-qty-val").textContent = state.activeDishQty;
      recalcDishModalPrice();
    });
    $("#dish-add-btn").addEventListener("click", addActiveDishToCart);

    $("#btn-open-cart-top").addEventListener("click", openCartDrawer);
    $("#floating-cart-bar").addEventListener("click", openCartDrawer);
    $("#cart-drawer-close").addEventListener("click", closeCartDrawer);
    $("#cart-drawer-backdrop").addEventListener("click", (e) => {
      if (e.target === $("#cart-drawer-backdrop")) closeCartDrawer();
    });

    $("#btn-track-orders").addEventListener("click", () => openTrackerModal());
    $("#tracker-modal-close").addEventListener("click", () =>
      $("#tracker-modal-backdrop").classList.add("hidden")
    );
    $("#tracker-done-btn").addEventListener("click", () =>
      $("#tracker-modal-backdrop").classList.add("hidden")
    );
    $("#tracker-order-more").addEventListener("click", () =>
      $("#tracker-modal-backdrop").classList.add("hidden")
    );
    $("#tracker-modal-backdrop").addEventListener("click", (e) => {
      if (e.target === $("#tracker-modal-backdrop")) {
        $("#tracker-modal-backdrop").classList.add("hidden");
      }
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
