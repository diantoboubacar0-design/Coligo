(function () {
  var cfg = window.COLIGO_CONFIG || {};
  var base = (cfg.SUPABASE_URL || "").replace(/\/$/, "");
  var endpoint = base ? base + "/functions/v1/coligo-finance-config" : "";
  function $(id) { return document.getElementById(id); }
  var statusEl = $("fin-status");

  function setStatus(message, ok) {
    if (!statusEl) return;
    statusEl.textContent = message || "";
    statusEl.style.color = ok ? "#0a7" : "#b00020";
  }

  function token() {
    return (($("fin-token") && $("fin-token").value) || "").trim();
  }

  function numberOrNull(id) {
    var el = $(id);
    if (!el || el.value === "") return null;
    return Number(el.value);
  }

  function payload() {
    return {
      actor: "admin-ui",
      coligo_commission_percent: Number($("fin-commission").value),
      saspay_fee_client_percent: Number($("fin-client").value),
      saspay_fee_merchant_percent: Number($("fin-merchant").value),
      saspay_fee_mode: $("fin-mode").value,
      saspay_fee_fixed_xof: numberOrNull("fin-fixed"),
      saspay_fee_max_xof: numberOrNull("fin-max")
    };
  }

  async function request(method, body) {
    if (!endpoint) throw new Error("SUPABASE_URL absent de assets/config.js");
    var anon = cfg.SUPABASE_ANON_KEY || "";
    if (!anon) throw new Error("SUPABASE_ANON_KEY absent de assets/config.js");
    var adminToken = token();
    if (!adminToken) throw new Error("Jeton admin requis.");
    var res = await fetch(endpoint, {
      method: method,
      headers: {
        "content-type": "application/json",
        "Authorization": "Bearer " + anon,
        "apikey": anon,
        "x-coligo-admin-token": adminToken
      },
      body: body ? JSON.stringify(body) : undefined
    });
    var data = await res.json().catch(function () { return {}; });
    if (!res.ok || data.success === false) {
      throw new Error(data.error || ("HTTP " + res.status));
    }
    return data.data;
  }

  function fill(data) {
    if (!data) return;
    $("fin-commission").value = data.coligo_commission_percent == null ? "" : data.coligo_commission_percent;
    $("fin-client").value = data.saspay_fee_client_percent == null ? "" : data.saspay_fee_client_percent;
    $("fin-merchant").value = data.saspay_fee_merchant_percent == null ? "" : data.saspay_fee_merchant_percent;
    $("fin-mode").value = data.saspay_fee_mode || "reported_by_saspay";
    $("fin-fixed").value = data.saspay_fee_fixed_xof == null ? "" : data.saspay_fee_fixed_xof;
    $("fin-max").value = data.saspay_fee_max_xof == null ? "" : data.saspay_fee_max_xof;
  }

  var loadBtn = $("fin-load");
  if (loadBtn) loadBtn.addEventListener("click", async function () {
    try {
      setStatus("Chargement...", true);
      fill(await request("GET"));
      setStatus("Configuration chargée.", true);
    } catch (err) {
      setStatus(err.message, false);
    }
  });

  var saveBtn = $("fin-save");
  if (saveBtn) saveBtn.addEventListener("click", async function () {
    try {
      var data = payload();
      var total = Math.round((data.saspay_fee_client_percent + data.saspay_fee_merchant_percent) * 100) / 100;
      if (total !== 100) throw new Error("Part client + commerçant doit être égale à 100%.");
      setStatus("Enregistrement...", true);
      fill(await request("POST", data));
      setStatus("Configuration enregistrée et auditée.", true);
    } catch (err) {
      setStatus(err.message, false);
    }
  });
})();
