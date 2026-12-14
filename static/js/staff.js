(function () {
  "use strict";

  const state = {
    tab: "kds",
    config: {
      restaurant_name: "Ember & Oak Steakhouse",
      tagline: "",
      address: "",
      phone: "",
      currency: "$",
      tax_rate: 0.085,
      delivery_fee: 4.99,
      base_url: "",
      detected_lan_url: window.location.origin,
      local_url: window.location.origin,
    },
    categories: [],
    items: [],
    tables: [],
    orders: [],
    stats: null,
    kdsStatus: "active",
    kdsMode: "all",
    menuSearch: "",
    menuCatFilter: "all",
    soundEnabled: true,
    knownOrderIds: null,
    editingOptionGroups: [],
    authenticated: false,
    username: "admin",
    timeoutSeconds: 600,
    expiresAtMs: 0,
    lastPingMs: 0,
    pollTimer: null,
    kdsClockTimer: null,
    countdownTimer: null,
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

  function playKitchenChime() {
    if (!state.soundEnabled) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const notes = [659.25, 880.0];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "triangle";
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.14, ctx.currentTime + i * 0.14);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * 0.14 + 0.35);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + i * 0.14);
        osc.stop(ctx.currentTime + i * 0.14 + 0.36);
      });
    } catch (_) {}
  }

  function showAuthAlert(msg, kind) {
    const el = $("#auth-alert");
    if (!el) return;
    if (!msg) {
      el.style.display = "none";
      el.textContent = "";
      return;
    }
    el.className = `auth-alert ${kind === "info" ? "auth-alert-info" : "auth-alert-error"}`;
    el.textContent = msg;
    el.style.display = "block";
  }

  function formatCountdown(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function resetClientInactivity(seconds) {
    const sec = Number(seconds || state.timeoutSeconds || 600);
    state.expiresAtMs = Date.now() + sec * 1000;
    const cd = $("#session-countdown");
    if (cd) cd.textContent = formatCountdown(state.expiresAtMs - Date.now());
  }

  function lockStaffPortal(message, alertKind) {
    state.authenticated = false;
    clearInterval(state.pollTimer);
    clearInterval(state.kdsClockTimer);
    clearInterval(state.countdownTimer);
    state.pollTimer = null;
    state.kdsClockTimer = null;
    state.countdownTimer = null;

    $("#staff-app-shell").style.display = "none";
    $("#staff-auth-gate").classList.remove("hidden");
    $("#login-password").value = "";
    showAuthAlert(message || "", alertKind || "info");
    setTimeout(() => {
      const inp = $("#login-username");
      if (inp) inp.focus();
    }, 40);
  }

  async function logoutStaff(message) {
    try {
      await fetch("/api/staff/logout", { method: "POST", credentials: "same-origin" });
    } catch (_) {}
    lockStaffPortal(message || "You have been signed out.", "info");
  }

  async function unlockStaffPortal(sessionInfo) {
    state.authenticated = true;
    state.username = sessionInfo.username || "admin";
    state.timeoutSeconds = Number(sessionInfo.timeout_seconds || 600);
    resetClientInactivity(sessionInfo.expires_in || state.timeoutSeconds);
    state.lastPingMs = Date.now();

    $("#session-username").textContent = state.username;
    if ($("#cred-username")) $("#cred-username").value = state.username;

    showAuthAlert("");
    $("#staff-auth-gate").classList.add("hidden");
    $("#staff-app-shell").style.display = "flex";

    await loadAllData();

    // Start live polling (background poll header ensures polling doesn't extend inactivity)
    clearInterval(state.pollTimer);
    state.pollTimer = setInterval(async () => {
      if (!state.authenticated) return;
      try {
        await loadOrdersAndStats(true);
      } catch (_) {}
    }, 3000);

    clearInterval(state.kdsClockTimer);
    state.kdsClockTimer = setInterval(() => {
      if (state.authenticated && state.tab === "kds") renderKDS();
    }, 30000);

    clearInterval(state.countdownTimer);
    state.countdownTimer = setInterval(() => {
      if (!state.authenticated) return;
      const remaining = state.expiresAtMs - Date.now();
      const cd = $("#session-countdown");
      if (cd) cd.textContent = formatCountdown(remaining);
      if (remaining <= 0) {
        logoutStaff("Signed out automatically after 10 minutes of inactivity.");
      }
    }, 1000);
  }

  function recordUserActivity() {
    if (!state.authenticated) return;
    resetClientInactivity(state.timeoutSeconds);
    const now = Date.now();
    // Throttled server ping at most once every 45 seconds of real user activity
    if (now - state.lastPingMs >= 45000) {
      state.lastPingMs = now;
      fetch("/api/staff/ping", { method: "POST", credentials: "same-origin" })
        .then((res) => {
          if (res.status === 401) {
            lockStaffPortal("Session expired after 10 minutes of inactivity. Please sign in again.", "info");
          }
        })
        .catch(() => {});
    }
  }

  async function api(path, opts) {
    const merged = Object.assign({ credentials: "same-origin" }, opts || {});
    const res = await fetch(path, merged);
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== "/api/staff/login") {
      lockStaffPortal("Session expired after 10 minutes of inactivity. Please sign in again.", "info");
      throw new Error("Session expired");
    }
    if (!res.ok) throw new Error(data.error || "Request failed");
    const isPoll = merged.headers && merged.headers["X-Background-Poll"] === "1";
    if (state.authenticated && !isPoll) {
      resetClientInactivity(state.timeoutSeconds);
      state.lastPingMs = Date.now();
    }
    return data;
  }

  async function init() {
    bindEvents();

    // Track genuine user interaction for 10-minute inactivity timeout
    ["pointerdown", "keydown", "touchstart", "scroll"].forEach((evt) => {
      window.addEventListener(evt, recordUserActivity, { passive: true });
    });

    // Fetch public branding for the login screen
    try {
      const cfg = await fetch("/api/config").then((r) => r.json());
      if (cfg && cfg.restaurant_name) {
        state.config = cfg;
        $("#auth-brand-name").textContent = `${cfg.restaurant_name} — Staff`;
        document.title = `Staff Portal — ${cfg.restaurant_name}`;
      }
    } catch (_) {}

    // Check existing session cookie
    try {
      const sess = await fetch("/api/staff/session", { credentials: "same-origin" }).then((r) =>
        r.json()
      );
      if (sess && sess.authenticated) {
        await unlockStaffPortal(sess);
      } else {
        lockStaffPortal("");
      }
    } catch (_) {
      lockStaffPortal("");
    }
  }

  async function loadAllData() {
    const [cfg, menu, tablesRes, ordersRes, stats] = await Promise.all([
      api("/api/config"),
      api("/api/menu"),
      api("/api/tables"),
      api("/api/orders"),
      api("/api/stats"),
    ]);

    state.config = cfg;
    state.categories = menu.categories || [];
    state.items = menu.items || [];
    state.tables = tablesRes.tables || [];
    state.orders = ordersRes.orders || [];
    state.stats = stats;

    state.knownOrderIds = new Set(state.orders.map((o) => o.id));

    applyBranding();
    updateNavBadges();
    renderKDS();
    renderMenuManager();
    renderTablesQR();
    renderStats();
    populateSettingsForm();
  }

  async function loadOrdersAndStats(checkNewSound) {
    const pollOpts = checkNewSound ? { headers: { "X-Background-Poll": "1" } } : undefined;
    const [ordersRes, stats] = await Promise.all([
      api("/api/orders", pollOpts),
      api("/api/stats", pollOpts),
    ]);
    const incoming = ordersRes.orders || [];

    if (checkNewSound && state.knownOrderIds) {
      const hasNewReceived = incoming.some(
        (o) => !state.knownOrderIds.has(o.id) && o.status === "received"
      );
      if (hasNewReceived) {
        playKitchenChime();
        showToast("🔔 New order received in kitchen!");
      }
    }
    state.knownOrderIds = new Set(incoming.map((o) => o.id));
    state.orders = incoming;
    state.stats = stats;

    updateNavBadges();
    if (state.tab === "kds") renderKDS();
    if (state.tab === "stats") renderStats();
  }

  async function reloadMenu() {
    const menu = await api("/api/menu");
    state.categories = menu.categories || [];
    state.items = menu.items || [];
    updateNavBadges();
    renderMenuManager();
  }

  async function reloadTables() {
    const res = await api("/api/tables");
    state.tables = res.tables || [];
    updateNavBadges();
    renderTablesQR();
  }

  function applyBranding() {
    $("#staff-brand-name").textContent = state.config.restaurant_name;
    document.title = `Staff Portal — ${state.config.restaurant_name}`;
    const qrInput = $("#qr-base-url");
    if (qrInput && !qrInput.value) {
      qrInput.value = state.config.base_url || state.config.detected_lan_url || window.location.origin;
    }
  }

  function updateNavBadges() {
    const activeCount = state.orders.filter((o) =>
      ["received", "preparing", "ready"].includes(o.status)
    ).length;
    $("#nav-kds-count").textContent = activeCount;
    $("#nav-menu-count").textContent = state.items.length;
    $("#nav-tables-count").textContent = state.tables.length;
  }

  /* =========================================================
     1. KITCHEN DISPLAY SYSTEM (KDS)
     ========================================================= */
  function elapsedMinutes(isoStr) {
    const diff = Date.now() - new Date(isoStr).getTime();
    return Math.max(0, Math.floor(diff / 60000));
  }

  function renderKDS() {
    const grid = $("#kds-grid");
    const filtered = state.orders.filter((o) => {
      if (state.kdsStatus === "active") {
        if (!["received", "preparing", "ready"].includes(o.status)) return false;
      } else if (state.kdsStatus !== "all") {
        if (o.status !== state.kdsStatus) return false;
      }
      if (state.kdsMode !== "all" && o.mode !== state.kdsMode) return false;
      return true;
    });

    // Oldest active tickets first for kitchen FIFO fairness; newest first for completed/all
    if (state.kdsStatus === "active" || state.kdsStatus === "received" || state.kdsStatus === "preparing") {
      filtered.sort((a, b) => a.id - b.id);
    }

    if (!filtered.length) {
      grid.innerHTML = `
        <div class="empty-state" style="grid-column:1/-1;color:var(--text-dark-muted);">
          <div style="font-size:38px;margin-bottom:8px;">🔥</div>
          <h3 style="color:#fff;margin:0 0 6px;">Kitchen Queue Clear</h3>
          <p style="margin:0;">New dine-in QR, pickup, and delivery tickets will appear here automatically.</p>
        </div>`;
      return;
    }

    grid.innerHTML = filtered
      .map((o) => {
        const mins = elapsedMinutes(o.created_at);
        const isActive = ["received", "preparing", "ready"].includes(o.status);
        const timerCls = isActive && mins >= 20 ? "urgent" : isActive && mins >= 10 ? "warn" : "";
        const modeLabel =
          o.mode === "dine_in"
            ? `🍽️ ${o.table_label || "Dine-In"}`
            : o.mode === "pickup"
            ? `🛍️ Pickup · ${o.pickup_time || "ASAP"}`
            : `🚗 Delivery`;

        const itemsHtml = (o.items || [])
          .map((it) => {
            const mods = (it.selections || []).map((s) => esc(s.label)).join(" · ");
            return `
              <div class="kds-item-row">
                <div class="kds-item-title">${it.quantity} × ${esc(it.name)}</div>
                ${mods ? `<div class="kds-item-mods">${mods}</div>` : ""}
                ${it.instructions ? `<div class="kds-item-note">⚠ ${esc(it.instructions)}</div>` : ""}
              </div>`;
          })
          .join("");

        let actionBtns = "";
        if (o.status === "received") {
          actionBtns = `
            <button class="btn btn-primary btn-sm js-kds-status" data-id="${o.id}" data-status="preparing" style="flex:1;">
              🔥 Start Preparing
            </button>
            <button class="btn btn-outline-light btn-sm js-kds-status" data-id="${o.id}" data-status="cancelled">Cancel</button>`;
        } else if (o.status === "preparing") {
          actionBtns = `
            <button class="btn btn-success btn-sm js-kds-status" data-id="${o.id}" data-status="ready" style="flex:1;">
              ✓ Mark Ready
            </button>
            <button class="btn btn-outline-light btn-sm js-kds-status" data-id="${o.id}" data-status="received">Back</button>`;
        } else if (o.status === "ready") {
          actionBtns = `
            <button class="btn btn-dark btn-sm js-kds-status" data-id="${o.id}" data-status="completed" style="flex:1;border-color:rgba(255,255,255,0.2);">
              ✓ Complete / Served
            </button>`;
        } else {
          actionBtns = `<span style="font-size:12.5px;color:var(--text-dark-muted);">Ticket closed (${esc(o.status)})</span>`;
        }

        return `
          <article class="kds-ticket status-${o.status}">
            <div class="kds-ticket-head">
              <div>
                <div class="kds-order-num">${esc(o.order_number)}</div>
                <div style="font-size:12px;color:var(--text-dark-muted);margin-top:2px;">
                  ${new Date(o.created_at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })} · ${money(o.total)}
                </div>
              </div>
              <div style="display:flex;flex-direction:column;align-items:flex-end;gap:5px;">
                <span class="status-badge status-${o.status}">${esc(o.status)}</span>
                <span class="kds-timer ${timerCls}">${mins}m ago</span>
              </div>
            </div>

            <div class="kds-meta">
              <span class="kds-mode-tag">${esc(modeLabel)}</span>
              ${o.customer_name ? `<span>👤 ${esc(o.customer_name)}</span>` : ""}
              ${o.customer_phone ? `<span>📞 ${esc(o.customer_phone)}</span>` : ""}
              ${o.delivery_address ? `<div style="width:100%;color:#fde68a;">📍 ${esc(o.delivery_address)}</div>` : ""}
              ${o.notes ? `<div style="width:100%;color:#fed7aa;">📝 ${esc(o.notes)}</div>` : ""}
            </div>

            <div class="kds-items">${itemsHtml}</div>
            <div class="kds-actions">${actionBtns}</div>
          </article>`;
      })
      .join("");
  }

  /* =========================================================
     2. MENU BUILDER (USER-DEFINED MENU)
     ========================================================= */
  function renderMenuManager() {
    // Categories chips
    const catList = $("#admin-categories-list");
    if (!state.categories.length) {
      catList.innerHTML = `<span style="font-size:13px;color:var(--text-muted);">No categories yet. Click "+ Add Category" to create your menu structure.</span>`;
    } else {
      catList.innerHTML = state.categories
        .map(
          (c) => `
          <div style="display:inline-flex;align-items:center;gap:6px;background:var(--bg-subtle);border:1px solid var(--border);padding:6px 10px;border-radius:10px;">
            <strong style="font-size:13.5px;">${esc(c.name)}</strong>
            <span style="font-size:12px;color:var(--text-muted);">(${(c.items || []).length})</span>
            <button class="btn btn-outline btn-sm js-edit-cat" data-id="${c.id}" style="padding:2px 7px;font-size:11.5px;">Edit</button>
            <button class="btn btn-outline btn-sm js-del-cat" data-id="${c.id}" style="padding:2px 7px;font-size:11.5px;color:#b91c1c;">×</button>
          </div>`
        )
        .join("");
    }

    // Category filter dropdown
    const filterSel = $("#admin-menu-cat-filter");
    const curVal = state.menuCatFilter;
    filterSel.innerHTML =
      `<option value="all">All Categories</option>` +
      state.categories
        .map(
          (c) =>
            `<option value="${c.id}" ${String(c.id) === String(curVal) ? "selected" : ""}>${esc(c.name)}</option>`
        )
        .join("");

    // Items table
    const catNameById = Object.fromEntries(state.categories.map((c) => [c.id, c.name]));
    const q = state.menuSearch.trim().toLowerCase();
    const filtered = state.items.filter((it) => {
      if (state.menuCatFilter !== "all" && String(it.category_id) !== String(state.menuCatFilter)) {
        return false;
      }
      if (q && !(it.name + " " + it.description).toLowerCase().includes(q)) return false;
      return true;
    });

    const tbody = $("#admin-items-tbody");
    if (!filtered.length) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:28px;color:var(--text-muted);">No dishes found. Click "+ Add New Dish" to build your menu.</td></tr>`;
      return;
    }

    tbody.innerHTML = filtered
      .map((it) => {
        const ogSummary = (it.option_groups || []).map((g) => g.name).join(", ");
        const tags = (it.dietary_tags || [])
          .map((t) => `<span class="tag tag-pick" style="font-size:10px;">${esc(t)}</span>`)
          .join(" ");
        return `
          <tr>
            <td>
              <div style="display:flex;align-items:center;gap:10px;">
                ${
                  it.image_url
                    ? `<img src="${esc(it.image_url)}" alt="" style="width:42px;height:42px;border-radius:8px;object-fit:cover;border:1px solid var(--border);" />`
                    : ""
                }
                <div>
                  <strong>${esc(it.name)}</strong> ${it.is_featured ? "★" : ""}
                  <div style="font-size:12px;color:var(--text-muted);max-width:300px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(it.description)}</div>
                  <div style="margin-top:3px;">${tags}</div>
                </div>
              </div>
            </td>
            <td>${esc(catNameById[it.category_id] || "—")}</td>
            <td><strong>${money(it.price)}</strong></td>
            <td style="font-size:12.5px;color:var(--text-muted);max-width:200px;">${esc(ogSummary || "None")}</td>
            <td>
              <div style="display:flex;align-items:center;gap:8px;">
                <label class="switch">
                  <input type="checkbox" class="js-toggle-avail" data-id="${it.id}" ${it.is_available ? "checked" : ""} />
                  <span class="slider"></span>
                </label>
                <span style="font-size:12px;font-weight:700;color:${it.is_available ? "#15803d" : "#b91c1c"};">
                  ${it.is_available ? "In Stock" : "Sold Out"}
                </span>
              </div>
            </td>
            <td style="text-align:right;white-space:nowrap;">
              <button class="btn btn-outline btn-sm js-edit-item" data-id="${it.id}">Edit</button>
              <button class="btn btn-outline btn-sm js-del-item" data-id="${it.id}" style="color:#b91c1c;">Delete</button>
            </td>
          </tr>`;
      })
      .join("");
  }

  function openCategoryModal(cat) {
    $("#cat-modal-title").textContent = cat ? "Edit Category" : "Add Category";
    $("#edit-cat-id").value = cat ? cat.id : "";
    $("#edit-cat-name").value = cat ? cat.name : "";
    $("#edit-cat-desc").value = cat ? cat.description : "";
    $("#cat-modal-backdrop").classList.remove("hidden");
  }

  function openItemModal(item) {
    if (!state.categories.length) {
      showToast("Please create at least one category first!");
      openCategoryModal(null);
      return;
    }

    $("#item-modal-title").textContent = item ? `Edit Dish — ${item.name}` : "Add New Dish";
    $("#edit-item-id").value = item ? item.id : "";
    $("#edit-item-name").value = item ? item.name : "";
    $("#edit-item-price").value = item ? Number(item.price).toFixed(2) : "";
    $("#edit-item-desc").value = item ? item.description : "";
    $("#edit-item-img").value = item ? item.image_url : "";
    $("#edit-item-avail").checked = item ? Boolean(item.is_available) : true;
    $("#edit-item-featured").checked = item ? Boolean(item.is_featured) : false;

    const catSel = $("#edit-item-cat");
    catSel.innerHTML = state.categories
      .map(
        (c) =>
          `<option value="${c.id}" ${item && item.category_id === c.id ? "selected" : ""}>${esc(c.name)}</option>`
      )
      .join("");

    const itemTags = new Set(item ? item.dietary_tags || [] : []);
    $$("#edit-dietary-boxes input[type=checkbox]").forEach((cb) => {
      cb.checked = itemTags.has(cb.value);
    });

    renderImgPreview(item ? item.image_url : "");

    state.editingOptionGroups = item
      ? JSON.parse(JSON.stringify(item.option_groups || []))
      : [];
    renderOptionGroupsEditor();

    $("#item-modal-backdrop").classList.remove("hidden");
  }

  function renderImgPreview(url) {
    const box = $("#edit-img-preview");
    if (!url) {
      box.innerHTML = "";
      return;
    }
    box.innerHTML = `<img src="${esc(url)}" alt="Preview" style="max-height:110px;border-radius:8px;border:1px solid var(--border);" />`;
  }

  function renderOptionGroupsEditor() {
    const list = $("#edit-option-groups-list");
    if (!state.editingOptionGroups.length) {
      list.innerHTML = `<div style="font-size:13px;color:var(--text-muted);padding:10px;border:1px dashed var(--border);border-radius:8px;text-align:center;">No customization groups yet (optional). Add cook temperature, sizes, or add-ons above.</div>`;
      return;
    }

    list.innerHTML = state.editingOptionGroups
      .map((g, gIdx) => {
        const optsHtml = (g.options || [])
          .map(
            (opt, oIdx) => `
            <div class="og-option-row">
              <input class="input js-og-opt-label" data-g="${gIdx}" data-o="${oIdx}" value="${esc(opt.label)}" placeholder="Option label (e.g. Medium Rare)" />
              <input class="input js-og-opt-price" type="number" step="0.25" min="0" data-g="${gIdx}" data-o="${oIdx}" value="${Number(opt.price || 0)}" placeholder="+Price" />
              <button type="button" class="btn btn-outline btn-sm js-og-opt-del" data-g="${gIdx}" data-o="${oIdx}" style="color:#b91c1c;">×</button>
            </div>`
          )
          .join("");

        return `
          <div class="og-editor-box">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:10px;">
              <input class="input js-og-name" data-g="${gIdx}" value="${esc(g.name)}" placeholder="Group name (e.g. Cook Temperature)" style="flex:1;min-width:170px;" />
              <label style="font-size:12.5px;display:flex;align-items:center;gap:4px;">
                <input type="checkbox" class="js-og-req" data-g="${gIdx}" ${g.required ? "checked" : ""} /> Required
              </label>
              <label style="font-size:12.5px;display:flex;align-items:center;gap:4px;">
                <input type="checkbox" class="js-og-multi" data-g="${gIdx}" ${g.multi ? "checked" : ""} /> Multi-select
              </label>
              <button type="button" class="btn btn-outline btn-sm js-og-del" data-g="${gIdx}" style="color:#b91c1c;">Remove</button>
            </div>
            <div>${optsHtml}</div>
            <button type="button" class="btn btn-outline btn-sm js-og-opt-add" data-g="${gIdx}" style="margin-top:4px;">+ Add Choice</button>
          </div>`;
      })
      .join("");
  }

  function syncOptionGroupsFromDOM() {
    $$(".js-og-name").forEach((inp) => {
      state.editingOptionGroups[Number(inp.dataset.g)].name = inp.value;
    });
    $$(".js-og-req").forEach((cb) => {
      state.editingOptionGroups[Number(cb.dataset.g)].required = cb.checked;
    });
    $$(".js-og-multi").forEach((cb) => {
      state.editingOptionGroups[Number(cb.dataset.g)].multi = cb.checked;
    });
    $$(".js-og-opt-label").forEach((inp) => {
      state.editingOptionGroups[Number(inp.dataset.g)].options[Number(inp.dataset.o)].label = inp.value;
    });
    $$(".js-og-opt-price").forEach((inp) => {
      state.editingOptionGroups[Number(inp.dataset.g)].options[Number(inp.dataset.o)].price =
        Number(inp.value) || 0;
    });
  }

  async function saveDishFromModal() {
    syncOptionGroupsFromDOM();

    const id = $("#edit-item-id").value;
    const name = $("#edit-item-name").value.trim();
    const category_id = Number($("#edit-item-cat").value);
    const price = Number($("#edit-item-price").value);

    if (!name || isNaN(price)) {
      showToast("Please enter a valid dish name and price");
      return;
    }

    const dietary_tags = $$("#edit-dietary-boxes input:checked").map((c) => c.value);
    const cleanGroups = state.editingOptionGroups
      .filter((g) => g.name && g.name.trim())
      .map((g) => ({
        name: g.name.trim(),
        required: Boolean(g.required),
        multi: Boolean(g.multi),
        options: (g.options || [])
          .filter((o) => o.label && o.label.trim())
          .map((o) => ({ label: o.label.trim(), price: Number(o.price || 0) })),
      }))
      .filter((g) => g.options.length > 0);

    const payload = {
      name,
      category_id,
      price,
      description: $("#edit-item-desc").value.trim(),
      image_url: $("#edit-item-img").value.trim(),
      is_available: $("#edit-item-avail").checked,
      is_featured: $("#edit-item-featured").checked,
      dietary_tags,
      option_groups: cleanGroups,
    };

    try {
      if (id) {
        await api(`/api/items/${id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        showToast(`Updated "${name}"`);
      } else {
        await api("/api/items", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        showToast(`Added "${name}" to menu`);
      }
      $("#item-modal-backdrop").classList.add("hidden");
      await reloadMenu();
    } catch (err) {
      showToast("Error: " + err.message);
    }
  }

  /* =========================================================
     3. TABLES & QR CODES STUDIO
     ========================================================= */
  function getActiveQrBaseUrl() {
    const raw = ($("#qr-base-url").value || state.config.base_url || state.config.detected_lan_url || window.location.origin).trim();
    return raw.replace(/\/+$/, "");
  }

  function renderTablesQR() {
    const grid = $("#qr-grid");
    const base = getActiveQrBaseUrl();
    const brand = state.config.restaurant_name;

    const cards = [];

    // General Takeout & Delivery Storefront QR Card
    const takeoutUrl = `${base}/?mode=pickup`;
    const takeoutSvg = window.SteakhouseQR.toSVG(takeoutUrl, { size: 176, margin: 3 });
    cards.push(`
      <div class="qr-card" style="border-color:var(--gold);">
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:var(--accent);font-weight:700;">${esc(brand)}</div>
        <h3 style="margin:4px 0 2px;font-size:20px;">Pickup &amp; Delivery</h3>
        <div style="font-size:12.5px;color:var(--text-muted);">Storefront / Window QR</div>
        <div class="qr-frame">${takeoutSvg}</div>
        <div style="font-size:12px;font-weight:600;margin-bottom:4px;">Scan to Order Takeout or Delivery</div>
        <div class="qr-url-preview no-print">${esc(takeoutUrl)}</div>
        <div class="no-print" style="display:flex;gap:6px;flex-wrap:wrap;justify-content:center;">
          <a href="/?mode=pickup" target="_blank" class="btn btn-dark btn-sm">Test Link ↗</a>
          <button class="btn btn-outline btn-sm js-dl-qr" data-label="pickup-delivery" data-url="${esc(takeoutUrl)}">Download SVG</button>
        </div>
      </div>`);

    // Dining Table QR Cards
    for (const t of state.tables) {
      const tableUrl = `${base}/?table=${encodeURIComponent(t.label)}`;
      const localTestUrl = `/?table=${encodeURIComponent(t.label)}`;
      const svg = window.SteakhouseQR.toSVG(tableUrl, { size: 176, margin: 3 });
      cards.push(`
        <div class="qr-card">
          <div style="font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:var(--accent);font-weight:700;">${esc(brand)}</div>
          <h3 style="margin:4px 0 2px;font-size:20px;">${esc(t.label)}</h3>
          <div style="font-size:12.5px;color:var(--text-muted);">${esc(t.zone)} · ${t.seats} Seats</div>
          <div class="qr-frame">${svg}</div>
          <div style="font-size:12px;font-weight:600;margin-bottom:4px;">Scan with Camera to Order at Your Table</div>
          <div class="qr-url-preview no-print">${esc(tableUrl)}</div>
          <div class="no-print" style="display:flex;gap:6px;flex-wrap:wrap;justify-content:center;">
            <a href="${localTestUrl}" target="_blank" class="btn btn-primary btn-sm">Open Menu ↗</a>
            <button class="btn btn-outline btn-sm js-dl-qr" data-label="${esc(t.label)}" data-url="${esc(tableUrl)}">SVG</button>
            <button class="btn btn-outline btn-sm js-del-table" data-id="${t.id}" style="color:#b91c1c;">Delete</button>
          </div>
        </div>`);
    }

    grid.innerHTML = cards.join("");
  }

  /* =========================================================
     4. SALES & ANALYTICS
     ========================================================= */
  function renderStats() {
    const s = state.stats;
    if (!s) return;

    $("#stats-kpi-grid").innerHTML = `
      <div class="kpi-card">
        <div class="kpi-label">Today's Revenue</div>
        <div class="kpi-value">${money(s.today_revenue)}</div>
        <div class="kpi-sub">${s.today_orders} order(s) today</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Total Revenue</div>
        <div class="kpi-value">${money(s.total_revenue)}</div>
        <div class="kpi-sub">${s.valid_orders} completed/active orders</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Average Ticket</div>
        <div class="kpi-value">${money(s.avg_ticket)}</div>
        <div class="kpi-sub">${s.active_orders} currently in kitchen</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">Menu Health</div>
        <div class="kpi-value">${s.menu_items_count - s.sold_out_count} / ${s.menu_items_count}</div>
        <div class="kpi-sub">${s.sold_out_count} marked sold out</div>
      </div>`;

    // Top Selling Dishes
    const topBox = $("#stats-top-items");
    if (!s.top_items || !s.top_items.length) {
      topBox.innerHTML = `<div style="color:var(--text-muted);font-size:13.5px;">Place an order from the customer menu to see top sellers here.</div>`;
    } else {
      const maxQty = Math.max(...s.top_items.map((x) => x.quantity), 1);
      topBox.innerHTML = s.top_items
        .map(
          (it) => `
          <div class="bar-row">
            <div class="bar-meta">
              <span>${esc(it.name)}</span>
              <span>${it.quantity} sold · ${money(it.revenue)}</span>
            </div>
            <div class="bar-track">
              <div class="bar-fill" style="width:${Math.round((it.quantity / maxQty) * 100)}%;"></div>
            </div>
          </div>`
        )
        .join("");
    }

    // Mode Breakdown
    const modeBox = $("#stats-mode-breakdown");
    const totalRev = Math.max(s.total_revenue, 1);
    const modes = [
      { key: "dine_in", label: "🍽️ Dine-In (Table QR)" },
      { key: "pickup", label: "🛍️ Pickup" },
      { key: "delivery", label: "🚗 Delivery" },
    ];
    modeBox.innerHTML = modes
      .map((m) => {
        const cnt = (s.mode_counts && s.mode_counts[m.key]) || 0;
        const rev = (s.mode_revenue && s.mode_revenue[m.key]) || 0;
        const pct = s.total_revenue > 0 ? Math.round((rev / totalRev) * 100) : 0;
        return `
          <div class="bar-row">
            <div class="bar-meta">
              <span>${m.label}</span>
              <span>${cnt} orders · ${money(rev)} (${pct}%)</span>
            </div>
            <div class="bar-track">
              <div class="bar-fill" style="width:${pct}%;"></div>
            </div>
          </div>`;
      })
      .join("");

    // Order History Table
    const tbody = $("#stats-orders-tbody");
    if (!state.orders.length) {
      tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:24px;color:var(--text-muted);">No orders placed yet.</td></tr>`;
    } else {
      tbody.innerHTML = state.orders
        .map((o) => {
          const summary = (o.items || []).map((i) => `${i.quantity}× ${i.name}`).join(", ");
          const modeTxt =
            o.mode === "dine_in"
              ? `Dine-In (${o.table_label || "Table"})`
              : o.mode === "pickup"
              ? `Pickup (${o.customer_name || ""})`
              : `Delivery (${o.customer_name || ""})`;
          return `
            <tr>
              <td><strong>${esc(o.order_number)}</strong></td>
              <td>${new Date(o.created_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</td>
              <td>${esc(modeTxt)}</td>
              <td style="max-width:280px;">${esc(summary)}</td>
              <td><strong>${money(o.total)}</strong></td>
              <td><span class="status-badge status-${o.status}">${esc(o.status)}</span></td>
            </tr>`;
        })
        .join("");
    }
  }

  /* =========================================================
     5. SETTINGS
     ========================================================= */
  function populateSettingsForm() {
    $("#set-name").value = state.config.restaurant_name || "";
    $("#set-tagline").value = state.config.tagline || "";
    $("#set-address").value = state.config.address || "";
    $("#set-phone").value = state.config.phone || "";
    $("#set-currency").value = state.config.currency || "$";
    $("#set-tax").value = (Number(state.config.tax_rate || 0) * 100).toFixed(2);
    $("#set-delivery-fee").value = Number(state.config.delivery_fee || 0).toFixed(2);
    $("#set-base-url").value = state.config.base_url || "";
    if ($("#cred-username")) $("#cred-username").value = state.username || "admin";
  }

  /* =========================================================
     EVENT WIRING
     ========================================================= */
  function bindEvents() {
    // Staff Login Form
    $("#form-staff-login").addEventListener("submit", async (e) => {
      e.preventDefault();
      const username = $("#login-username").value.trim();
      const password = $("#login-password").value;
      const btn = $("#btn-login-submit");
      btn.disabled = true;
      btn.textContent = "Signing in...";
      showAuthAlert("");
      try {
        const res = await api("/api/staff/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username, password }),
        });
        await unlockStaffPortal(res);
      } catch (err) {
        showAuthAlert(err.message || "Invalid username or password", "error");
      } finally {
        btn.disabled = false;
        btn.textContent = "Sign In to Staff Portal";
      }
    });

    // Staff Logout Button
    $("#btn-staff-logout").addEventListener("click", () => {
      logoutStaff("Signed out successfully.");
    });
    // Sidebar tab switch
    $$(".nav-item").forEach((btn) =>
      btn.addEventListener("click", () => {
        const tab = btn.dataset.tab;
        state.tab = tab;
        $$(".nav-item").forEach((b) => b.classList.toggle("active", b === btn));
        $$(".staff-panel").forEach((p) => p.classList.add("hidden"));
        $(`#panel-${tab}`).classList.remove("hidden");

        const titles = {
          kds: "Kitchen Display System",
          menu: "User-Defined Menu Builder",
          tables: "Dining Tables & Customer QR Codes",
          stats: "Sales & Order History",
          settings: "Restaurant Settings",
        };
        $("#staff-page-title").textContent = titles[tab] || "Staff Portal";

        if (tab === "tables") renderTablesQR();
        if (tab === "stats") renderStats();
      })
    );

    $("#btn-sound-toggle").addEventListener("click", () => {
      state.soundEnabled = !state.soundEnabled;
      $("#btn-sound-toggle").textContent = state.soundEnabled ? "🔔 Chime: ON" : "🔕 Chime: OFF";
      if (state.soundEnabled) playKitchenChime();
    });

    $("#btn-manual-refresh").addEventListener("click", async () => {
      await loadAllData();
      showToast("Data refreshed");
    });

    // KDS Filters & Ticket Status Actions
    $("#kds-status-filters").addEventListener("click", (e) => {
      const chip = e.target.closest(".chip");
      if (!chip) return;
      state.kdsStatus = chip.dataset.kdsStatus;
      $$("#kds-status-filters .chip").forEach((c) => c.classList.toggle("active", c === chip));
      renderKDS();
    });

    $("#kds-mode-filter").addEventListener("change", (e) => {
      state.kdsMode = e.target.value;
      renderKDS();
    });

    $("#kds-grid").addEventListener("click", async (e) => {
      const btn = e.target.closest(".js-kds-status");
      if (!btn) return;
      const id = btn.dataset.id;
      const status = btn.dataset.status;
      btn.disabled = true;
      try {
        await api(`/api/orders/${id}/status`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ status }),
        });
        await loadOrdersAndStats(false);
        showToast(`Order marked ${status}`);
      } catch (err) {
        showToast("Failed: " + err.message);
        btn.disabled = false;
      }
    });

    // Menu Manager Events
    $("#btn-add-category").addEventListener("click", () => openCategoryModal(null));
    $("#cat-modal-close").addEventListener("click", () => $("#cat-modal-backdrop").classList.add("hidden"));
    $("#cat-modal-cancel").addEventListener("click", () => $("#cat-modal-backdrop").classList.add("hidden"));
    $("#cat-modal-save").addEventListener("click", async () => {
      const id = $("#edit-cat-id").value;
      const name = $("#edit-cat-name").value.trim();
      const description = $("#edit-cat-desc").value.trim();
      if (!name) return showToast("Category name is required");
      try {
        if (id) {
          await api(`/api/categories/${id}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, description }),
          });
          showToast("Category updated");
        } else {
          await api("/api/categories", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, description }),
          });
          showToast("Category created");
        }
        $("#cat-modal-backdrop").classList.add("hidden");
        await reloadMenu();
      } catch (err) {
        showToast(err.message);
      }
    });

    $("#admin-categories-list").addEventListener("click", async (e) => {
      const editBtn = e.target.closest(".js-edit-cat");
      if (editBtn) {
        const cat = state.categories.find((c) => c.id === Number(editBtn.dataset.id));
        if (cat) openCategoryModal(cat);
        return;
      }
      const delBtn = e.target.closest(".js-del-cat");
      if (delBtn) {
        const cat = state.categories.find((c) => c.id === Number(delBtn.dataset.id));
        if (cat && confirm(`Delete category "${cat.name}" and all its dishes?`)) {
          await api(`/api/categories/${cat.id}`, { method: "DELETE" });
          await reloadMenu();
          showToast("Category deleted");
        }
      }
    });

    $("#btn-clear-menu").addEventListener("click", async () => {
      if (!confirm("Clear all categories and dishes so you can build your own menu from scratch?")) return;
      await api("/api/menu/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "blank" }),
      });
      await reloadMenu();
      showToast("Menu cleared — ready for your custom dishes");
    });

    $("#btn-seed-menu").addEventListener("click", async () => {
      if (!confirm("Replace current menu with the sample Ember & Oak Steakhouse menu?")) return;
      await api("/api/menu/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "steakhouse" }),
      });
      await reloadMenu();
      showToast("Sample steakhouse menu loaded");
    });

    $("#admin-menu-search").addEventListener("input", (e) => {
      state.menuSearch = e.target.value;
      renderMenuManager();
    });

    $("#admin-menu-cat-filter").addEventListener("change", (e) => {
      state.menuCatFilter = e.target.value;
      renderMenuManager();
    });

    $("#btn-add-item").addEventListener("click", () => openItemModal(null));
    $("#item-modal-close").addEventListener("click", () => $("#item-modal-backdrop").classList.add("hidden"));
    $("#item-modal-cancel").addEventListener("click", () => $("#item-modal-backdrop").classList.add("hidden"));
    $("#item-modal-save").addEventListener("click", saveDishFromModal);

    $("#edit-item-img").addEventListener("input", (e) => renderImgPreview(e.target.value.trim()));
    $("#edit-item-file").addEventListener("change", (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        try {
          const res = await api("/api/upload", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ data_url: reader.result }),
          });
          $("#edit-item-img").value = res.url;
          renderImgPreview(res.url);
          showToast("Photo uploaded");
        } catch (err) {
          showToast("Upload failed: " + err.message);
        }
      };
      reader.readAsDataURL(file);
    });

    $("#btn-add-temp-preset").addEventListener("click", () => {
      syncOptionGroupsFromDOM();
      state.editingOptionGroups.push({
        name: "Cook Temperature",
        required: true,
        multi: false,
        options: [
          { label: "Rare", price: 0 },
          { label: "Medium Rare", price: 0 },
          { label: "Medium", price: 0 },
          { label: "Medium Well", price: 0 },
          { label: "Well Done", price: 0 },
        ],
      });
      renderOptionGroupsEditor();
    });

    $("#btn-add-opt-group").addEventListener("click", () => {
      syncOptionGroupsFromDOM();
      state.editingOptionGroups.push({
        name: "Add-Ons",
        required: false,
        multi: true,
        options: [{ label: "Extra Sauce", price: 2.0 }],
      });
      renderOptionGroupsEditor();
    });

    $("#edit-option-groups-list").addEventListener("click", (e) => {
      const delGrp = e.target.closest(".js-og-del");
      if (delGrp) {
        syncOptionGroupsFromDOM();
        state.editingOptionGroups.splice(Number(delGrp.dataset.g), 1);
        renderOptionGroupsEditor();
        return;
      }
      const addOpt = e.target.closest(".js-og-opt-add");
      if (addOpt) {
        syncOptionGroupsFromDOM();
        state.editingOptionGroups[Number(addOpt.dataset.g)].options.push({ label: "", price: 0 });
        renderOptionGroupsEditor();
        return;
      }
      const delOpt = e.target.closest(".js-og-opt-del");
      if (delOpt) {
        syncOptionGroupsFromDOM();
        state.editingOptionGroups[Number(delOpt.dataset.g)].options.splice(Number(delOpt.dataset.o), 1);
        renderOptionGroupsEditor();
      }
    });

    $("#admin-items-tbody").addEventListener("change", async (e) => {
      const sw = e.target.closest(".js-toggle-avail");
      if (!sw) return;
      try {
        await api(`/api/items/${sw.dataset.id}/availability`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ is_available: sw.checked }),
        });
        await reloadMenu();
        showToast(sw.checked ? "Marked In Stock" : "Marked Sold Out");
      } catch (err) {
        showToast(err.message);
      }
    });

    $("#admin-items-tbody").addEventListener("click", async (e) => {
      const editBtn = e.target.closest(".js-edit-item");
      if (editBtn) {
        const it = state.items.find((x) => x.id === Number(editBtn.dataset.id));
        if (it) openItemModal(it);
        return;
      }
      const delBtn = e.target.closest(".js-del-item");
      if (delBtn) {
        const it = state.items.find((x) => x.id === Number(delBtn.dataset.id));
        if (it && confirm(`Delete dish "${it.name}"?`)) {
          await api(`/api/items/${it.id}`, { method: "DELETE" });
          await reloadMenu();
          showToast("Dish deleted");
        }
      }
    });

    // Tables & QR Studio Events
    $("#btn-use-lan").addEventListener("click", () => {
      $("#qr-base-url").value = state.config.detected_lan_url || window.location.origin;
      renderTablesQR();
    });
    $("#btn-use-local").addEventListener("click", () => {
      $("#qr-base-url").value = state.config.local_url || window.location.origin;
      renderTablesQR();
    });
    $("#btn-save-qr-url").addEventListener("click", async () => {
      const base_url = getActiveQrBaseUrl();
      await api("/api/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ base_url }),
      });
      state.config.base_url = base_url;
      renderTablesQR();
      showToast("QR Base URL updated");
    });
    $("#btn-print-qrs").addEventListener("click", () => window.print());

    $("#form-add-table").addEventListener("submit", async (e) => {
      e.preventDefault();
      const label = $("#new-table-label").value.trim();
      const seats = Number($("#new-table-seats").value || 4);
      const zone = $("#new-table-zone").value.trim() || "Main Dining";
      if (!label) return;
      try {
        await api("/api/tables", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ label, seats, zone }),
        });
        $("#new-table-label").value = "";
        await reloadTables();
        showToast(`Added ${label} & generated QR code`);
      } catch (err) {
        showToast(err.message);
      }
    });

    $("#qr-grid").addEventListener("click", async (e) => {
      const delBtn = e.target.closest(".js-del-table");
      if (delBtn) {
        if (confirm("Remove this dining table and its QR card?")) {
          await api(`/api/tables/${delBtn.dataset.id}`, { method: "DELETE" });
          await reloadTables();
          showToast("Table removed");
        }
        return;
      }
      const dlBtn = e.target.closest(".js-dl-qr");
      if (dlBtn) {
        const svg = window.SteakhouseQR.toSVG(dlBtn.dataset.url, { size: 512, margin: 4 });
        const blob = new Blob([svg], { type: "image/svg+xml" });
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = `qr-${dlBtn.dataset.label.toLowerCase().replace(/\s+/g, "-")}.svg`;
        a.click();
        URL.revokeObjectURL(a.href);
      }
    });

    // Settings Form
    $("#form-settings").addEventListener("submit", async (e) => {
      e.preventDefault();
      const payload = {
        restaurant_name: $("#set-name").value.trim() || "Ember & Oak Steakhouse",
        tagline: $("#set-tagline").value.trim(),
        address: $("#set-address").value.trim(),
        phone: $("#set-phone").value.trim(),
        currency: $("#set-currency").value.trim() || "$",
        tax_rate: (Number($("#set-tax").value || 0) / 100).toFixed(4),
        delivery_fee: Number($("#set-delivery-fee").value || 0).toFixed(2),
        base_url: $("#set-base-url").value.trim(),
      };
      try {
        const updated = await api("/api/config", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        state.config = Object.assign({}, state.config, updated);
        applyBranding();
        if (payload.base_url) $("#qr-base-url").value = payload.base_url;
        renderTablesQR();
        showToast("Settings saved");
      } catch (err) {
        showToast(err.message);
      }
    });

    // Staff Credentials Update Form
    $("#form-staff-credentials").addEventListener("submit", async (e) => {
      e.preventDefault();
      const new_username = $("#cred-username").value.trim();
      const current_password = $("#cred-current-pw").value;
      const new_password = $("#cred-new-pw").value;
      const confirm_password = $("#cred-confirm-pw").value;

      if (new_password && new_password !== confirm_password) {
        showToast("New password and confirmation do not match");
        return;
      }

      try {
        const res = await api("/api/staff/credentials", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            current_password,
            new_username,
            new_password,
          }),
        });
        state.username = res.username;
        $("#session-username").textContent = res.username;
        $("#cred-current-pw").value = "";
        $("#cred-new-pw").value = "";
        $("#cred-confirm-pw").value = "";
        showToast("Staff login credentials updated");
      } catch (err) {
        showToast(err.message);
      }
    });
  }

  document.addEventListener("DOMContentLoaded", init);
})();
