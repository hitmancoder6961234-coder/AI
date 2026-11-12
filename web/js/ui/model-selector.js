window.Darkness = window.Darkness || {};

/**
 * Model selector.
 *
 * The list always comes from GET /api/models, which is backed by the server
 * model registry (env-configured models + the signed-in user's saved models).
 * There is no client-side fallback list: if the request fails the selector
 * reports the real error instead of inventing a model.
 */
window.Darkness.modelSelector = {
  _models: [],
  _active: null,
  _error: null,
  _containers: [],

  reset() {
    this._models = [];
    this._active = null;
    this._error = null;
  },

  async load() {
    try {
      const data = await window.Darkness.api.get("/api/models");
      this._models = data.models || [];
      this._active = data.active || null;
      this._error = null;
    } catch (err) {
      this._models = [];
      this._active = null;
      this._error = err.message || "Could not load models";
    }
    // Keep the chat's selection in step with the backend's stored selection.
    if (window.Darkness.uiChat) window.Darkness.uiChat.setModel(this._active, { persist: false });
    this._updateAllContainers();
    if (window.Darkness.uiTopbar) window.Darkness.uiTopbar.updateModelChip();
    this._syncComposerButton();
    return this._models;
  },

  all() {
    return this._models.slice();
  },

  error() {
    return this._error;
  },

  activeId() {
    return this._active;
  },

  getActive() {
    return this._models.find((m) => m.id === this._active) || null;
  },

  getModel(modelId) {
    return this._models.find((m) => m.id === modelId) || null;
  },

  /** Models the user may actually pick right now. */
  selectable() {
    return this._models.filter((m) => m.enabled !== false);
  },

  getCapabilities(modelId) {
    const model = this.getModel(modelId);
    return (model && model.capabilities) || {};
  },

  canHandle(modelId, capability) {
    return this.getCapabilities(modelId)[capability] === true;
  },

  async select(modelId) {
    if (!modelId) return false;
    const target = this.getModel(modelId);
    if (!target) {
      window.Darkness.toast.show("That model is no longer available", "danger");
      return false;
    }
    if (target.enabled === false) {
      window.Darkness.toast.show("Cannot select a disabled model", "danger");
      return false;
    }
    try {
      await window.Darkness.api.post("/api/models/set-active", { model_id: modelId });
    } catch (err) {
      window.Darkness.toast.show("Failed to select model: " + (err.message || ""), "danger");
      return false;
    }
    this._active = modelId;
    if (window.Darkness.uiChat) window.Darkness.uiChat.setModel(modelId);
    this._updateAllContainers();
    if (window.Darkness.uiTopbar) window.Darkness.uiTopbar.updateModelChip();
    this._syncComposerButton();
    window.Darkness.toast.show("Model switched to " + (target.name || modelId), "success");
    return true;
  },

  register(container) {
    if (container && !this._containers.includes(container)) {
      this._containers.push(container);
    }
  },

  renderChip(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    const active = this.getActive();
    const escape = window.Darkness.utils.escapeHtml;

    if (!active) {
      const message = this._error ? "Models unavailable" : "Select a model";
      container.innerHTML =
        '<span class="model-chip__dot" style="background:var(--ink-faint);" aria-hidden="true"></span>' +
        '<span class="model-chip__name" id="modelChipLabel">' + escape(message) + '</span>' +
        '<svg class="model-chip__chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
      container.setAttribute("title", this._error || "No model selected");
      return;
    }

    const dotColor = active.status === "available" ? "#10b981"
      : active.status === "unavailable" ? "#ef4444"
      : "#f59e0b";
    container.innerHTML =
      '<span class="model-chip__dot" style="background:' + dotColor + ';" aria-hidden="true"></span>' +
      '<span class="model-chip__name" id="modelChipLabel">' + escape(active.name) + '</span>' +
      '<svg class="model-chip__chevron" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';
    container.setAttribute("title", active.name + " — " + (active.provider || "custom"));
  },

  renderDropdown(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;
    this.register(container);
    this._renderInto(container);
  },

  _updateAllContainers() {
    this._containers = this._containers.filter(c => document.body.contains(c));
    const dropdown = document.getElementById("modelSelectorDropdown");
    if (dropdown && !this._containers.includes(dropdown)) {
      this._containers.push(dropdown);
    }
    this._containers.forEach((c) => this._renderInto(c));
  },

  // Picker view state (search text and the All / Text / Image tab). Only changes what is shown, never which model is active.
  _query: "",
  _tab: "all",

  /** "2M", "128K", or a dash when the model does not say. */
  _fmtContext(n) {
    n = Number(n);
    if (!n || !isFinite(n)) return "—";
    if (n >= 1e6) return (Math.round(n / 1e5) / 10).toString().replace(/\.0$/, "") + "M";
    if (n >= 1e3) return Math.round(n / 1e3) + "K";
    return String(n);
  },

  /** The price per 1M tokens the user typed on the Usage page (kept in this browser only); null when none was entered. */
  _price(id) {
    try {
      const all = JSON.parse(localStorage.getItem("darkness_model_prices") || "{}") || {};
      return typeof all[id] === "number" ? all[id] : null;
    } catch (e) {
      return null;
    }
  },

  _matchesTab(m) {
    const c = m.capabilities || {};
    if (this._tab === "text") return !!c.text;
    if (this._tab === "image") return !!(c.imageGeneration || c.vision);
    return true;
  },

  _renderInto(container) {
    if (!container) return;
    const escape = window.Darkness.utils.escapeHtml;
    // The picker holds a search box and tabs, so the container is a dialog; the list inside it is the listbox.
    container.setAttribute("role", "dialog");
    container.setAttribute("aria-label", "Choose your AI model");

    if (this._error) {
      container.innerHTML =
        '<div class="model-empty">' + escape(this._error) +
        '<a class="model-empty__link" href="#/model">Open Model Management</a></div>';
      return;
    }

    const models = this.selectable();
    if (models.length === 0) {
      container.innerHTML =
        '<div class="model-empty">No enabled models yet.' +
        '<a class="model-empty__link" href="#/model">Add a model</a></div>';
      return;
    }

    const active = this.getActive();
    const tabs = [["all", "All models"], ["text", "Text"], ["image", "Image"]];
    container.innerHTML =
      '<div class="msel">' +
      '<div class="msel__head"><div><h2 class="msel__title">Choose your AI model</h2>' +
      '<p class="msel__sub">Currently using: <strong>' + escape(active ? active.name : "none") + "</strong></p></div>" +
      '<button type="button" class="msel__close" data-msel-close aria-label="Close model picker"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button></div>' +
      '<div class="msel__tools"><label class="msel__search"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>' +
      '<input type="search" id="mselSearch" placeholder="Search models by name or provider…" aria-label="Search models" autocomplete="off" value="' + escape(this._query) + '"></label>' +
      '<div class="msel__tabs" role="tablist" aria-label="Model type">' +
      tabs.map((t) => '<button type="button" role="tab" class="msel__tab" data-msel-tab="' + t[0] + '" aria-selected="' + (this._tab === t[0]) + '">' + t[1] + "</button>").join("") +
      "</div></div>" +
      '<div class="msel__cols" aria-hidden="true"><span>Model</span><span>Context</span><span title="The price per 1M tokens you entered on the Usage page">Cost / 1M</span></div>' +
      '<div class="msel__list" role="listbox" aria-label="Models"></div>' +
      '<p class="msel__foot">Cost shows only the price you entered on the <a href="#/usage">Usage</a> page, as an estimate. <a href="#/model">Manage models</a></p>' +
      "</div>";

    const list = container.querySelector(".msel__list");
    const paintList = () => {
      const q = this._query.trim().toLowerCase();
      const shown = models.filter((m) => this._matchesTab(m) &&
        (!q || (m.name || "").toLowerCase().includes(q) || (m.provider || "").toLowerCase().includes(q) || (m.id || "").toLowerCase().includes(q)));
      if (!shown.length) {
        list.innerHTML = '<div class="model-empty">No models match.</div>';
        return;
      }
      const groups = new Map();
      shown.forEach((m) => {
        const name = this._groupName(m);
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(m);
      });
      const parts = [];
      ["Text", "Vision", "Code", "Image Generation", "Other"].forEach((group) => {
        const items = groups.get(group);
        if (!items || items.length === 0) return;
        parts.push('<div class="model-group-label" role="presentation">' + group + "</div>");
        items.forEach((m) => {
          const caps = [];
          if (m.capabilities?.text) caps.push("text");
          if (m.capabilities?.vision) caps.push("vision");
          if (m.capabilities?.codeGeneration) caps.push("code");
          if (m.capabilities?.imageGeneration) caps.push("image-gen");
          if (m.capabilities?.fileAnalysis) caps.push("files");
          const capsHtml = caps.length
            ? '<div class="model-caps">' + caps.map((c) => '<span class="tag tag--xxs">' + c + "</span>").join("") + "</div>"
            : "";
          const price = this._price(m.id);
          const statusDot = m.status === "available" ? "ok" : m.status === "unavailable" ? "bad" : "warn";
          parts.push(
            '<div class="model-option ' + (m.id === this._active ? "is-active" : "") + '" role="option" tabindex="0"' +
            ' aria-selected="' + (m.id === this._active) + '" data-model-id="' + escape(m.id) + '">' +
            '<span class="msel__avatar" aria-hidden="true">' + escape((m.provider || m.name || "?").trim().charAt(0).toUpperCase()) + "</span>" +
            '<div class="model-option__main">' +
            '<span class="model-option__name">' + escape(m.name) + (m.id === this._active ? ' <span class="msel__dot" aria-hidden="true"></span>' : "") + "</span>" +
            '<div class="model-option__sub"><span class="msel__status msel__status--' + statusDot + '" aria-hidden="true"></span>' + escape(m.provider || "custom") +
            (m.status && m.status !== "available" ? " • " + escape(m.status) : "") + "</div>" +
            capsHtml +
            "</div>" +
            '<span class="msel__ctx" title="Context window">' + escape(this._fmtContext(m.contextWindow)) + "</span>" +
            '<span class="msel__cost">' + (price != null ? '<span class="msel__pill" title="Your price per 1M tokens (estimate)">' + escape(String(price)) + "</span>" : '<span class="msel__none" title="No price entered">—</span>') + "</span>" +
            "</div>"
          );
        });
      });
      list.innerHTML = parts.join("");
      list.querySelectorAll("[data-model-id]").forEach((el) => {
        const choose = () => {
          this.select(el.getAttribute("data-model-id"));
          this._closeDropdown();
        };
        el.addEventListener("click", choose);
        el.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            choose();
          }
        });
      });
    };
    paintList();

    const search = container.querySelector("#mselSearch");
    if (search) {
      search.addEventListener("input", () => { this._query = search.value || ""; paintList(); });
      search.addEventListener("keydown", (e) => {
        if (e.key === "ArrowDown") { const first = list.querySelector("[data-model-id]"); if (first) { e.preventDefault(); first.focus(); } }
      });
    }
    container.querySelectorAll("[data-msel-tab]").forEach((b) => {
      b.addEventListener("click", (e) => {
        e.stopPropagation();
        this._tab = b.getAttribute("data-msel-tab");
        container.querySelectorAll("[data-msel-tab]").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
        paintList();
      });
    });
    const closeBtn = container.querySelector("[data-msel-close]");
    if (closeBtn) closeBtn.addEventListener("click", (e) => { e.stopPropagation(); this._closeDropdown(); });
    if (!this._escBound) {
      this._escBound = true;
      document.addEventListener("keydown", (e) => {
        const el = document.getElementById("modelSelectorDropdown");
        if (e.key === "Escape" && el && !el.hidden) {
          this._closeDropdown();
          const back = document.getElementById("composerModel") || document.getElementById("modelChip");
          if (back) back.focus();
        }
      });
    }
  },

  _groupName(model) {
    const caps = model.capabilities || {};
    if (caps.imageGeneration) return "Image Generation";
    if (caps.vision) return "Vision";
    if (caps.codeGeneration) return "Code";
    if (caps.text) return "Text";
    return "Other";
  },

  _closeDropdown() {
    const el = document.getElementById("modelSelectorDropdown");
    if (el) {
      el.hidden = true;
      el.classList.remove("is-open");
    }
    const btn = document.getElementById("composerModel");
    if (btn) btn.setAttribute("aria-expanded", "false");
  },

  /**
   * Opens the "Choose your AI model" picker (used by the model button in the chat composer). Picking a model calls the same
   * select() -> POST /api/models/set-active as the Models page, so nothing about how a model is chosen changes.
   */
  openPicker() {
    let d = document.getElementById("modelSelectorDropdown");
    if (!d) {
      d = document.createElement("div");
      d.id = "modelSelectorDropdown";
      d.className = "dropdown__menu";
      d.hidden = true;
      document.body.appendChild(d);
    }
    this.register(d);
    this._renderInto(d);
    d.hidden = false;
    d.classList.add("is-open");
    const btn = document.getElementById("composerModel");
    if (btn) btn.setAttribute("aria-expanded", "true");
    const search = d.querySelector("#mselSearch");
    if (search && window.matchMedia && window.matchMedia("(min-width: 768px)").matches) search.focus();
    else { const first = d.querySelector("[data-model-id], [data-msel-close]"); if (first) first.focus(); }
    if (!this._outsideBound) {
      // A click anywhere outside the picker (including the dimmed backdrop) closes it, like the old dropdown did.
      this._outsideBound = true;
      document.addEventListener("click", (e) => {
        const el = document.getElementById("modelSelectorDropdown");
        if (!el || el.hidden || el.contains(e.target)) return;
        if (e.target.closest && e.target.closest("#composerModel, #modelChip")) return;
        this._closeDropdown();
      });
    }
  },

  /** Keeps the composer's model button label in step with the active model. */
  _syncComposerButton() {
    const btn = document.getElementById("composerModel");
    if (!btn) return;
    const active = this.getActive();
    const label = active ? active.name : this._error ? "Models unavailable" : this._models.length ? "Choose model" : "No models";
    const name = btn.querySelector(".composer-model__name");
    if (name) name.textContent = label;
    const dot = btn.querySelector(".composer-model__dot");
    if (dot) dot.setAttribute("data-status", active ? (active.status === "available" ? "ok" : active.status === "unavailable" ? "bad" : "warn") : "none");
    btn.setAttribute("aria-label", "Model: " + label + ". Choose a different model");
    btn.title = active ? active.name + " — " + (active.provider || "custom") : "Choose a model";
  },
};

