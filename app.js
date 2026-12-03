/* Contestable Ships Lite — read-only client.
   Fetches ./contestables.json immediately, then may call the public live
   trigger (URL from ./trigger.json — no secrets) for a MagicPort refresh.
   No login, no writes, no logging. PortVIEW (PVT) theme. Public-safe feed only (REQ-005.6). */
(function () {
  "use strict";

  var TZ = "Australia/Melbourne";
  var PORT_LABEL = {
    AUMEL: "Melbourne",
    AUGEX: "Geelong",
    AUWEP: "Westernport"
  };
  var DASH = "—";
  var POLL_MS = 10000;
  var LIVE_TIMEOUT_MS = 12 * 60 * 1000;
  var DEFAULT_COOLDOWN_S = 300;

  var state = {
    feed: null,
    lastChecked: null,
    port: "ALL",
    query: "",
    sort: "eta",
    error: "",
    loading: false,
    live: false,
    liveNote: "",
    triggerUrl: "",
    cooldownS: DEFAULT_COOLDOWN_S,
    pollTimer: null,
    liveStartedAt: null,
    baselineSweepAt: null
  };

  var els = {};

  function $(id) {
    return document.getElementById(id);
  }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;"
      })[ch];
    });
  }

  function fmtInt(value) {
    if (value == null || value === "") return null;
    var number = Number(value);
    if (!isFinite(number)) return String(value);
    return Math.round(number).toLocaleString("en-AU");
  }

  function fmtDim(value) {
    if (value == null || value === "") return null;
    var number = Number(value);
    if (!isFinite(number)) return String(value);
    var rounded = Math.round(number * 100) / 100;
    return String(rounded) + " m";
  }


  function minutesLabel(ms) {
    var mins = Math.max(0, Math.round(ms / 60000));
    if (mins < 1) return "less than a minute";
    if (mins === 1) return "1 min";
    return mins + " min";
  }

  function feedStamp(feed) {
    if (!feed) return null;
    return feed.sweep_at_aedt || feed.generated_at_aedt || null;
  }

  function feedAgeMs(feed) {
    var stamp = feedStamp(feed);
    if (!stamp) return Infinity;
    var date = new Date(stamp);
    if (isNaN(date.getTime())) return Infinity;
    return Date.now() - date.getTime();
  }

  function formatClock(iso) {
    if (!iso) return DASH;
    var date = new Date(iso);
    if (isNaN(date.getTime())) return String(iso);
    var parts = new Intl.DateTimeFormat("en-AU", {
      timeZone: TZ,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZoneName: "short"
    }).formatToParts(date);
    var map = {};
    parts.forEach(function (part) {
      map[part.type] = part.value;
    });
    return map.weekday + " " + map.hour + ":" + map.minute + " " + (map.timeZoneName || "AEDT");
  }

  function failedNote(detail) {
    var note = "Live refresh did not finish \u2014 last sweep " + formatClock(feedStamp(state.feed)) +
      ". Tap Refresh to try again.";
    var msg = String(detail || "");
    if (/MagicPort/i.test(msg) && /(login|sign|session)/i.test(msg)) {
      note += " (MagicPort sign-in needed on the box.)";
    }
    return note;
  }

  function formatStamp(iso) {
    if (!iso) return DASH;
    var date = new Date(iso);
    if (isNaN(date.getTime())) return String(iso);
    var parts = new Intl.DateTimeFormat("en-AU", {
      timeZone: TZ,
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZoneName: "short"
    }).formatToParts(date);
    var map = {};
    parts.forEach(function (part) {
      map[part.type] = part.value;
    });
    return map.weekday + " " + map.day + " " + map.month + " " + map.year + ", " + map.hour + ":" + map.minute + " " + (map.timeZoneName || "AEDT");
  }

  function formatDimensions(ship) {
    var bits = [];
    var loa = fmtDim(ship.loa_m);
    var beam = fmtDim(ship.beam_m);
    var draught = fmtDim(ship.draught_m);
    if (loa && beam) bits.push(loa + " × " + beam);
    else if (loa) bits.push(loa + " LOA");
    else if (beam) bits.push(beam + " beam");
    if (draught) bits.push(draught + " dft");
    var gt = fmtInt(ship.gt);
    var dwt = fmtInt(ship.dwt);
    if (gt) bits.push(gt + " GT");
    if (dwt) bits.push(dwt + " DWT");
    return bits.length ? bits.join(" · ") : DASH;
  }

  function formatTypeFlag(ship) {
    var bits = [];
    if (ship.vessel_type) bits.push(ship.vessel_type);
    if (ship.flag) bits.push(ship.flag);
    return bits.length ? bits.join(" · ") : DASH;
  }

  function displayEta(ship) {
    var eta = ship && ship.eta_aedt;
    if (!eta) return DASH;
    return eta.display || formatStamp(eta.iso) || DASH;
  }

  function statusClass(status) {
    return status === "New" ? "badge badge-new" : "badge badge-open";
  }

  function visibleShips() {
    var ships = (state.feed && state.feed.ships) || [];
    var query = state.query.trim().toLowerCase();
    var filtered = ships.filter(function (ship) {
      if (state.port !== "ALL" && ship.port_code !== state.port) return false;
      if (!query) return true;
      var hay = [
        ship.vessel_name,
        ship.imo,
        ship.agency,
        ship.origin,
        ship.port,
        ship.vessel_type,
        ship.flag
      ].map(function (part) {
        return part == null ? "" : String(part).toLowerCase();
      }).join(" ");
      return hay.indexOf(query) !== -1;
    });
    var portRank = { AUMEL: 1, AUGEX: 2, AUWEP: 3 };
    filtered.sort(function (a, b) {
      if (state.sort === "name") {
        return String(a.vessel_name || "").localeCompare(String(b.vessel_name || ""), "en", { sensitivity: "base" });
      }
      if (state.sort === "port") {
        var byPort = (portRank[a.port_code] || 9) - (portRank[b.port_code] || 9);
        if (byPort) return byPort;
      }
      var aEta = (a.eta_aedt && a.eta_aedt.iso) || "9999";
      var bEta = (b.eta_aedt && b.eta_aedt.iso) || "9999";
      if (aEta !== bEta) return aEta < bEta ? -1 : 1;
      return String(a.vessel_name || "").localeCompare(String(b.vessel_name || ""), "en", { sensitivity: "base" });
    });
    return filtered;
  }

  function renderCounts() {
    var counts = (state.feed && state.feed.counts) || { total: 0, AUMEL: 0, AUGEX: 0, AUWEP: 0, new: 0 };
    var cards = [
      { key: "total", lbl: "Total", val: counts.total, cls: "total" },
      { key: "AUMEL", lbl: "Melbourne", val: counts.AUMEL, cls: "" },
      { key: "AUGEX", lbl: "Geelong", val: counts.AUGEX, cls: "" },
      { key: "AUWEP", lbl: "Westernport", val: counts.AUWEP, cls: "wep" },
      { key: "new", lbl: "New", val: counts.new, cls: "new" }
    ];
    els.counts.innerHTML = cards.map(function (card) {
      var zero = !card.val ? " zero" : "";
      return '<article class="count-card ' + card.cls + zero + '">' +
        '<span class="num">' + esc(card.val == null ? 0 : card.val) + "</span>" +
        '<span class="lbl">' + esc(card.lbl) + "</span>" +
        "</article>";
    }).join("");
  }

  function renderFreshness() {
    var node = els.freshness;
    var busy = state.loading || state.live;
    node.classList.toggle("error", !!state.error && !state.live);
    els.refreshBtn.classList.toggle("is-loading", busy);
    els.refreshBtn.disabled = busy;
    if (state.live) {
      node.textContent = state.liveNote || "Refreshing live from MagicPort… (takes a few minutes)";
      return;
    }
    if (state.loading && !state.feed) {
      node.textContent = "Loading current ships…";
      return;
    }
    if (state.loading) {
      node.textContent = "Checking the latest published sweep…";
      return;
    }
    var lines = [];
    if (state.liveNote) {
      lines.push(state.liveNote);
    }
    if (state.feed) {
      var sweep = formatStamp(state.feed.sweep_at_aedt);
      var sid = state.feed.sweep_id ? " · Sweep " + state.feed.sweep_id : "";
      lines.push("Data from " + sweep + sid);
    }
    if (state.lastChecked) {
      lines.push("Last checked " + formatStamp(state.lastChecked.toISOString()));
    }
    if (state.error) {
      lines.push(state.error);
    }
    node.textContent = lines.join(" · ") || "No data yet. Tap Refresh.";
  }

  function emptyMessage(ships) {
    if (state.error && !state.feed) {
      return '<div class="empty error">' + esc(state.error) + "</div>";
    }
    if (!ships.length) {
      if (state.query || state.port !== "ALL") {
        return '<div class="empty">No contestable ships match this filter.</div>';
      }
      return '<div class="empty">No current contestable ships.</div>';
    }
    return "";
  }

  function renderTable(ships) {
    var empty = emptyMessage(ships);
    if (empty) {
      els.tableView.innerHTML = empty;
      return;
    }
    var rows = ships.map(function (ship) {
      return "<tr>" +
        '<td><span class="vessel">' + esc(ship.vessel_name || DASH) + "</span></td>" +
        '<td class="mono">' + esc(ship.imo || DASH) + "</td>" +
        "<td><span class=\"port-pill\">" + esc(ship.port || PORT_LABEL[ship.port_code] || DASH) + "</span></td>" +
        '<td class="eta">' + esc(displayEta(ship)) + "</td>" +
        '<td class="origin">' + esc(ship.origin || DASH) + "</td>" +
        '<td class="typeflag">' + esc(formatTypeFlag(ship)) + "</td>" +
        '<td class="dims">' + esc(formatDimensions(ship)) + "</td>" +
        "<td>" + esc(ship.agency || DASH) + "</td>" +
        "<td><span class=\"" + statusClass(ship.contestable_status) + "\">" +
          esc(ship.contestable_status || "Unallocated") + "</span></td>" +
        "</tr>";
    }).join("");
    els.tableView.innerHTML =
      '<table class="ships">' +
        "<thead><tr>" +
          "<th>Vessel</th><th>IMO</th><th>Port</th><th>ETA AEDT</th>" +
          "<th>Origin</th><th>Type / Flag</th><th>Dimensions</th><th>Agency</th><th>Status</th>" +
        "</tr></thead>" +
        "<tbody>" + rows + "</tbody>" +
      "</table>";
  }

  function kv(label, value, extraClass) {
    return "<dt>" + esc(label) + "</dt><dd" +
      (extraClass ? ' class="' + extraClass + '"' : "") + ">" +
      value + "</dd>";
  }

  function renderCards(ships) {
    var empty = emptyMessage(ships);
    if (empty) {
      els.cardView.innerHTML = empty;
      return;
    }
    els.cardView.innerHTML = ships.map(function (ship) {
      var port = ship.port || PORT_LABEL[ship.port_code] || DASH;
      return '<article class="ship-card">' +
        '<div class="ship-card-head">' +
          '<div class="titles">' +
            '<div class="vessel">' + esc(ship.vessel_name || DASH) + "</div>" +
            '<div class="muted mono">IMO ' + esc(ship.imo || DASH) + "</div>" +
          "</div>" +
          '<div class="flags">' +
            '<span class="port-pill">' + esc(port) + "</span>" +
            '<span class="' + statusClass(ship.contestable_status) + '">' +
              esc(ship.contestable_status || "Unallocated") + "</span>" +
          "</div>" +
        "</div>" +
        "<dl class=\"kv\">" +
          kv("ETA AEDT", esc(displayEta(ship)), "eta") +
          kv("Origin", esc(ship.origin || DASH)) +
          kv("Type / Flag", esc(formatTypeFlag(ship))) +
          kv("Dimensions", esc(formatDimensions(ship))) +
          kv("Agency", esc(ship.agency || DASH)) +
        "</dl>" +
      "</article>";
    }).join("");
  }

  function renderMeta(ships) {
    var total = ((state.feed && state.feed.ships) || []).length;
    if (!state.feed) {
      els.resultMeta.textContent = "";
      return;
    }
    if (ships.length === total && state.port === "ALL" && !state.query.trim()) {
      els.resultMeta.textContent = total + " current contestable ship" + (total === 1 ? "" : "s");
    } else {
      els.resultMeta.textContent = "Showing " + ships.length + " of " + total + " current contestable ships";
    }
  }

  function render() {
    var ships = visibleShips();
    renderFreshness();
    renderCounts();
    renderMeta(ships);
    renderTable(ships);
    renderCards(ships);
  }

  function setPort(code) {
    state.port = code;
    var pills = els.filters.querySelectorAll(".pill");
    for (var i = 0; i < pills.length; i += 1) {
      var pressed = pills[i].getAttribute("data-port") === code;
      pills[i].setAttribute("aria-pressed", pressed ? "true" : "false");
    }
    render();
  }


  function loadFeed() {
    state.loading = true;
    if (!state.live) state.error = "";
    renderFreshness();
    var url = "./contestables.json?t=" + Date.now();
    return fetch(url, { cache: "no-store" }).then(function (res) {
      if (!res.ok) {
        throw new Error("Could not load contestables.json (" + res.status + ")");
      }
      return res.json();
    }).then(function (data) {
      if (!data || !Array.isArray(data.ships)) {
        throw new Error("contestables.json is missing a ships list.");
      }
      state.feed = data;
      state.lastChecked = new Date();
      state.loading = false;
      if (!state.live) state.error = "";
      render();
      return data;
    }).catch(function (err) {
      state.loading = false;
      state.error = (err && err.message) ? err.message : "Refresh failed.";
      render();
      return null;
    });
  }

  function loadTrigger() {
    return fetch("./trigger.json?t=" + Date.now(), { cache: "no-store" }).then(function (res) {
      if (!res.ok) return null;
      return res.json();
    }).then(function (data) {
      if (!data) return null;
      state.triggerUrl = (data.trigger_url || "").replace(/\/$/, "");
      if (data.cooldown_s) state.cooldownS = Number(data.cooldown_s) || DEFAULT_COOLDOWN_S;
      return data;
    }).catch(function () {
      return null;
    });
  }

  var OFFLINE_NOTE = "Live trigger temporarily offline — showing latest published feed";

  function isTriggerOffline(err) {
    if (!err) return true;
    if (err._offline) return true;
    var http = err._http || 0;
    if (http >= 500) return true;
    var msg = (err && err.message) ? String(err.message) : "";
    if (!msg) return true;
    if (msg.indexOf("Failed to fetch") !== -1) return true;
    if (msg.indexOf("NetworkError") !== -1) return true;
    if (msg.indexOf("Load failed") !== -1) return true;
    if (msg.indexOf("Live trigger is not configured") !== -1) return true;
    if (msg.indexOf("Live trigger temporarily offline") !== -1) return true;
    if (msg.indexOf("Network request failed") !== -1) return true;
    return false;
  }

  function showOfflineFeed() {
    state.live = false;
    state.liveNote = OFFLINE_NOTE;
    state.error = "";
    render();
    return loadFeed();
  }

  function triggerFetch(path, options) {
    if (!state.triggerUrl) {
      return Promise.reject(new Error("Live trigger is not configured."));
    }
    var opts = options || {};
    opts.cache = "no-store";
    opts.mode = "cors";
    return fetch(state.triggerUrl + path, opts).then(function (res) {
      if (res.status >= 500) {
        var offline = new Error("Live trigger temporarily offline.");
        offline._http = res.status;
        offline._offline = true;
        throw offline;
      }
      return res.json().then(function (data) {
        data._http = res.status;
        return data;
      }, function () {
        var bad = new Error(res.ok ? "Live trigger returned an invalid response." : "Live trigger temporarily offline.");
        bad._http = res.status;
        bad._offline = !res.ok;
        throw bad;
      });
    });
  }

  function stopPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function finishLive(note, error) {
    stopPolling();
    state.live = false;
    state.liveNote = note || "";
    if (error) state.error = error;
    state.loading = false;
    render();
  }

  function sweepAdvanced(data) {
    if (!data) return false;
    var next = feedStamp(data);
    if (!next) return false;
    if (!state.baselineSweepAt) return true;
    return next !== state.baselineSweepAt;
  }

  function pollLive() {
    var started = state.liveStartedAt || Date.now();
    if (Date.now() - started > LIVE_TIMEOUT_MS) {
      finishLive(
        "Live refresh timed out after 12 min — showing the last published sweep. Tap Refresh to try again.",
        "Live refresh timed out."
      );
      loadFeed();
      return;
    }
    var statusP = triggerFetch("/status", { method: "GET" }).catch(function () { return null; });
    statusP.then(function (status) {
      if (status && status.last_result === "error") {
        finishLive(failedNote(status.last_error), "");
        loadFeed();
        return;
      }
      return loadFeed().then(function (data) {
        if (sweepAdvanced(data)) {
          finishLive("Live sweep just published.");
        }
      });
    });
  }

  function beginLive(initial) {
    stopPolling();
    state.live = true;
    state.liveNote = "Refreshing live from MagicPort… (takes a few minutes)";
    state.liveStartedAt = Date.now();
    state.baselineSweepAt = feedStamp(state.feed);
    state.error = "";
    render();
    if (initial && initial.state === "error") {
      finishLive(failedNote(initial.last_error), "");
      return;
    }
    state.pollTimer = setInterval(pollLive, POLL_MS);
    setTimeout(pollLive, 2000);
  }

  function requestLiveRefresh(fromOpen) {
    return loadTrigger().then(function () {
      if (!state.triggerUrl) {
        if (!fromOpen) {
          return showOfflineFeed();
        }
        return loadFeed();
      }
      return triggerFetch("/refresh", { method: "POST" }).then(function (data) {
        if (!data) throw new Error("No response from the live trigger.");
        if (data.state === "cooldown") {
          state.live = false;
          if (data.last_result === "error") {
            // Never claim "Up to date" when the last live sweep failed.
            state.liveNote = failedNote(data.last_error);
            state.error = "";
            render();
            return loadFeed();
          }
          var remain = Number(data.cooldown_remaining_s) || 0;
          var age = feedAgeMs(state.feed);
          var swept = isFinite(age) ? minutesLabel(age) : "recently";
          state.liveNote = "Up to date \u2014 swept " + swept + " ago (next live refresh in " + minutesLabel(remain * 1000) + ")";
          state.error = "";
          render();
          return loadFeed();
        }
        if (data.state === "started" || data.state === "running") {
          beginLive(data);
          return data;
        }
        throw new Error("Unexpected trigger state: " + (data.state || "unknown"));
      }).catch(function (err) {
        // Keep the published list visible; always explain why it was not refreshed.
        // (loadFeed clears state.error, so the explanation lives in liveNote.)
        state.live = false;
        state.error = "";
        if (isTriggerOffline(err)) {
          state.liveNote = fromOpen
            ? "Couldn't reach the live refresh service \u2014 showing the latest published sweep (" +
              formatClock(feedStamp(state.feed)) + "). Tap Refresh to try again."
            : OFFLINE_NOTE;
        } else {
          state.liveNote = "Live refresh failed" +
            ((err && err.message) ? " (" + err.message + ")" : "") +
            " \u2014 showing the latest published sweep (" + formatClock(feedStamp(state.feed)) + ").";
        }
        render();
        return loadFeed();
      });
    });
  }

  function maybeAutoRefresh() {
    var cooldownMs = (state.cooldownS || DEFAULT_COOLDOWN_S) * 1000;
    if (feedAgeMs(state.feed) < cooldownMs) {
      return;
    }
    requestLiveRefresh(true);
  }

  function bind() {
    els.freshness = $("freshness");
    els.refreshBtn = $("refreshBtn");
    els.counts = $("counts");
    els.filters = document.querySelector(".filters");
    els.search = $("search");
    els.sort = $("sort");
    els.resultMeta = $("resultMeta");
    els.tableView = $("tableView");
    els.cardView = $("cardView");

    els.refreshBtn.addEventListener("click", function () {
      requestLiveRefresh(false);
    });
    els.filters.addEventListener("click", function (event) {
      var btn = event.target.closest(".pill");
      if (!btn) return;
      setPort(btn.getAttribute("data-port") || "ALL");
    });
    els.search.addEventListener("input", function () {
      state.query = els.search.value || "";
      render();
    });
    els.sort.addEventListener("change", function () {
      state.sort = els.sort.value || "eta";
      render();
    });
  }

  var ready = false;
  var lastResumeAt = 0;
  var RESUME_MIN_GAP_MS = 10000;

  // iOS Home Screen / Safari resume: DOMContentLoaded does not fire again, so
  // re-check the feed and auto-refresh when it is older than the cooldown.
  function onResume() {
    if (!ready) return;
    var now = Date.now();
    if (now - lastResumeAt < RESUME_MIN_GAP_MS) return;
    lastResumeAt = now;
    if (state.live) {
      // Timers are suspended while backgrounded: poll straight away.
      pollLive();
      return;
    }
    if (state.loading) return;
    loadFeed().then(function () {
      maybeAutoRefresh();
    });
  }

  function bindResume() {
    window.addEventListener("pageshow", function (event) {
      if (event && event.persisted) {
        lastResumeAt = 0; // restored from bfcache: always re-check
      }
      onResume();
    });
    document.addEventListener("visibilitychange", function () {
      if (document.visibilityState === "visible") onResume();
    });
  }

  function init() {
    bind();
    bindResume();
    render();
    loadTrigger().then(function () {
      return loadFeed();
    }).then(function () {
      ready = true;
      lastResumeAt = Date.now();
      maybeAutoRefresh();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
