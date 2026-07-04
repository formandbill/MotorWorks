(function(){
  const APP_CONFIG = {
    appName: "MotorWorks",
    webAppUrl: "https://script.google.com/macros/s/AKfycbzI8z7QKBYc3XX2io011jQTTw3CW_W9YbHSjZYMzC8Vxnk4JHaSm8Novd5421_s_bJ6rw/exec"
  };
  const PUBLIC_PAGES = ["login.html", "register.html"];
  const SYNC_BADGE_ID = "mwSyncStatusBadge";
  const CURRENT_GARAGE_KEY = "mw_current_garage_id";
  const CACHE_RESET_FLAG = "mw_cache_reset_v2";
  const OWNER_STORAGE_KEYS = {
    mw_vehicles: true,
    mw_job_cards: true,
    mw_bills: true,
    mw_job_card: true,
    mw_bill_draft: true,
    mw_active_bill_for_payment: true,
    mw_active_job_for_bill: true,
    mw_vehicle_info: true,
    mw_feeder_summary: true
  };
  const RAW_GET_ITEM = typeof Storage !== "undefined" && Storage.prototype ? Storage.prototype.getItem : null;
  const RAW_SET_ITEM = typeof Storage !== "undefined" && Storage.prototype ? Storage.prototype.setItem : null;
  const page = (location.pathname.split("/").pop() || "index.html").toLowerCase();
  const isPublic = PUBLIC_PAGES.includes(page);

  function read(key, fallback){
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_err) {
      return fallback;
    }
  }

  function write(key, value){
    localStorage.setItem(key, JSON.stringify(value));
  }

  function normalizeOwnerId(value){
    return String(value || "").trim().toUpperCase();
  }

  function normalizeLoginId(value){
    return String(value || "").trim().toLowerCase();
  }

  function getCurrentGarageId(){
    return normalizeOwnerId(localStorage.getItem(CURRENT_GARAGE_KEY) || "");
  }

  function getLoginId(){
    return String(localStorage.getItem("mw_login_id") || "").trim();
  }

  function setCurrentGarageId(value){
    const garageId = normalizeOwnerId(value);
    if(garageId){
      localStorage.setItem(CURRENT_GARAGE_KEY, garageId);
    }else{
      localStorage.removeItem(CURRENT_GARAGE_KEY);
    }
    refreshSyncBadge();
    return garageId;
  }

  function readRawJsonArray(key){
    if(!RAW_GET_ITEM) return [];
    try {
      const raw = RAW_GET_ITEM.call(localStorage, key);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch (_err) {
      return [];
    }
  }

  function writeRawItem(key, value){
    if(RAW_SET_ITEM){
      return RAW_SET_ITEM.call(localStorage, key, value);
    }
    return localStorage.setItem(key, value);
  }

  function recordOwnerValue(record){
    if(!record || typeof record !== "object") return "";
    return normalizeOwnerId(record.garageId || record.ownerId || record.userId || record.createdBy || record.loginId || "");
  }

  function shouldScopeKey(key){
    return !!OWNER_STORAGE_KEYS[key];
  }

  function stampOwnerOnRecord(record){
    if(!record || typeof record !== "object") return record;
    const garageId = getCurrentGarageId();
    if(!garageId) return record;
    const output = Object.assign({}, record);
    if(!output.garageId) output.garageId = garageId;
    if(!output.ownerId) output.ownerId = garageId;
    return output;
  }

  function stampOwnerOnValue(key, value){
    if(!shouldScopeKey(key) || !getCurrentGarageId()) return value;
    try {
      const parsed = JSON.parse(value);
      if(Array.isArray(parsed)){
        return JSON.stringify(parsed.map(stampOwnerOnRecord));
      }
      if(parsed && typeof parsed === "object"){
        return JSON.stringify(stampOwnerOnRecord(parsed));
      }
    } catch (_err) {}
    return value;
  }

  function patchStorageAccess(){
    if(typeof Storage === "undefined" || !Storage.prototype || Storage.prototype.__mwPatched) return;
    const originalGet = Storage.prototype.getItem;
    const originalSet = Storage.prototype.setItem;
    const originalRemove = Storage.prototype.removeItem;
    const storageKey = function(key){
      return shouldScopeKey(key) ? (key + "__" + (getCurrentGarageId() || "GUEST")) : key;
    };

    Storage.prototype.getItem = function(key){
      return originalGet.call(this, storageKey(key));
    };

    Storage.prototype.setItem = function(key, value){
      if(typeof value === "string" && shouldScopeKey(key)){
        value = stampOwnerOnValue(key, value);
      }
      return originalSet.call(this, storageKey(key), value);
    };

    Storage.prototype.removeItem = function(key){
      return originalRemove.call(this, storageKey(key));
    };

    Storage.prototype.__mwPatched = true;
  }

  patchStorageAccess();

  function nowIso(){
    return new Date().toISOString();
  }

  function scopedKey(base){
    const garageId = getCurrentGarageId() || "GUEST";
    return base + "__" + garageId;
  }

  function getSyncQueue(){
    return read(scopedKey("mw_sync_queue"), []);
  }

  function setSyncQueue(queue){
    const safeQueue = Array.isArray(queue) ? queue.slice(-200) : [];
    write(scopedKey("mw_sync_queue"), safeQueue);
    localStorage.setItem(scopedKey("mw_pending_sync_count"), String(safeQueue.length));
    refreshSyncBadge();
    return safeQueue;
  }

  function stampPayload(payload){
    const output = Object.assign({}, payload || {});
    output.garageId = output.garageId || getCurrentGarageId();
    output.clientSavedAt = output.clientSavedAt || nowIso();
    output.clientTimezone = output.clientTimezone || (Intl.DateTimeFormat().resolvedOptions().timeZone || "");
    output.syncQueuedAt = output.syncQueuedAt || nowIso();
    return output;
  }

  function buildQueueEntry(action, payload){
    const stampedPayload = stampPayload(payload);
    return {
      id: action + "-" + Date.now() + "-" + Math.random().toString(16).slice(2, 8),
      action: action,
      payload: stampedPayload,
      queuedAt: stampedPayload.syncQueuedAt,
      attempts: 0,
      lastAttemptAt: "",
      lastResult: "PENDING"
    };
  }

  function sendSyncRequest(action, payload){
    if(!APP_CONFIG.webAppUrl) return Promise.resolve(false);
    const body = JSON.stringify(Object.assign({ action: action }, payload || {}));
    return fetch(APP_CONFIG.webAppUrl, {
      method: "POST",
      mode: "no-cors",
      headers: {"Content-Type":"text/plain;charset=UTF-8"},
      body: body
    });
  }

  function lookupSheetRecord(action, params){
    if(!APP_CONFIG.webAppUrl) return Promise.resolve(null);
    console.info("[MotorWorks] lookup request:", action, params || {});
    return new Promise(function(resolve){
      const callbackName = "__mwLookup_" + Date.now() + "_" + Math.random().toString(36).slice(2);
      const script = document.createElement("script");
      const url = new URL(APP_CONFIG.webAppUrl);
      url.searchParams.set("action", action);
      url.searchParams.set("callback", callbackName);
      Object.keys(params || {}).forEach(function(key){
        if(params[key] !== undefined && params[key] !== null && params[key] !== ""){
          url.searchParams.set(key, params[key]);
        }
      });

      let timer = setTimeout(function(){
        cleanup();
        resolve(null);
      }, 8000);

      function cleanup(){
        if(timer){
          clearTimeout(timer);
          timer = null;
        }
        if(script.parentNode){
          script.parentNode.removeChild(script);
        }
        try{ delete window[callbackName]; }catch(_err){ window[callbackName] = undefined; }
      }

      window[callbackName] = function(payload){
        cleanup();
        console.info("[MotorWorks] lookup response:", action, payload && payload.ok, payload);
        resolve(payload || null);
      };

      script.src = url.toString();
      script.onerror = function(){
        cleanup();
        console.warn("[MotorWorks] lookup failed:", action, url.toString());
        resolve(null);
      };
      document.head.appendChild(script);
    });
  }

  function fetchSheetList(action, params){
    console.info("[MotorWorks] list request:", action, params || {});
    return lookupSheetRecord(action, params).then(function(result){
      if(!result || !result.ok){
        console.warn("[MotorWorks] list empty or failed:", action, result);
        return [];
      }
      if(Array.isArray(result.users)) return result.users;
      if(Array.isArray(result.vehicles)) return result.vehicles;
      if(Array.isArray(result.jobCards)) return result.jobCards;
      if(Array.isArray(result.bills)) return result.bills;
      console.warn("[MotorWorks] list response had no array payload:", action, result);
      return [];
    });
  }

  function fetchSheetArray(action, params, fieldName){
    console.info("[MotorWorks] array request:", action, params || {});
    return lookupSheetRecord(action, params).then(function(result){
      if(!result || !result.ok){
        console.warn("[MotorWorks] array request failed:", action, result);
        return null;
      }
      if(Array.isArray(result[fieldName])) return result[fieldName];
      console.warn("[MotorWorks] array response had no payload:", action, result);
      return null;
    });
  }

  function updateLastSyncStatus(status, entry){
    localStorage.setItem(scopedKey("mw_last_sync_status"), JSON.stringify({
      status: status,
      action: entry && entry.action ? entry.action : "",
      id: entry && entry.id ? entry.id : "",
      updatedAt: nowIso()
    }));
    refreshSyncBadge();
  }

  function ensureSyncBadge(){
    let badge = document.getElementById(SYNC_BADGE_ID);
    if(badge) return badge;
    badge = document.createElement("div");
    badge.id = SYNC_BADGE_ID;
    badge.setAttribute("aria-live", "polite");
    badge.style.position = "fixed";
    badge.style.right = "12px";
    badge.style.bottom = "12px";
    badge.style.zIndex = "9999";
    badge.style.minWidth = "78px";
    badge.style.maxWidth = "180px";
    badge.style.padding = "6px 10px";
    badge.style.borderRadius = "999px";
    badge.style.border = "1px solid rgba(255,255,255,.22)";
    badge.style.background = "rgba(3,18,40,.88)";
    badge.style.color = "#fff";
    badge.style.fontSize = "11px";
    badge.style.fontWeight = "800";
    badge.style.letterSpacing = "0";
    badge.style.boxShadow = "0 6px 18px rgba(0,0,0,.22)";
    badge.style.pointerEvents = "none";
    badge.style.display = "none";
    document.body.appendChild(badge);
    return badge;
  }

  function refreshSyncBadge(){
    if(typeof document === "undefined" || !document.body) return;
    const badge = ensureSyncBadge();
    const queue = getSyncQueue();
    const pending = queue.length;
    let status = "";
    try {
      const stored = JSON.parse(localStorage.getItem(scopedKey("mw_last_sync_status")) || "null");
      status = stored && stored.status ? String(stored.status).toUpperCase() : "";
    } catch (_err) {}

    if(!pending && (!status || status === "SYNCED")){
      badge.style.display = "none";
      badge.textContent = "";
      return;
    }

    badge.style.display = "block";
    if(typeof navigator !== "undefined" && navigator.onLine === false){
      badge.style.background = "rgba(180,83,9,.92)";
      badge.textContent = pending ? ("OFFLINE - " + pending + " PENDING") : "OFFLINE";
      return;
    }

    if(status === "FAILED"){
      badge.style.background = "rgba(185,28,28,.92)";
      badge.textContent = pending ? ("SYNC FAILED - " + pending) : "SYNC FAILED";
      return;
    }

    badge.style.background = "rgba(3,18,40,.88)";
    badge.textContent = pending ? (pending + " PENDING") : "SYNCING";
  }

  function flushSyncQueue(){
    const existing = getSyncQueue();
    if(!existing.length) return Promise.resolve(true);
    if(typeof navigator !== "undefined" && navigator.onLine === false){
      console.info("[MotorWorks] sync paused: offline,", existing.length, "queued");
      updateLastSyncStatus("OFFLINE", existing[0]);
      return Promise.resolve(false);
    }

    let queue = existing.slice();
    let chain = Promise.resolve(true);

    queue.forEach(function(entry){
      chain = chain.then(function(){
        entry.attempts = Number(entry.attempts || 0) + 1;
        entry.lastAttemptAt = nowIso();
        entry.lastResult = "SENDING";
        setSyncQueue(queue);
        return sendSyncRequest(entry.action, entry.payload).then(function(){
          queue = queue.filter(function(item){
            return item.id !== entry.id;
          });
          setSyncQueue(queue);
          updateLastSyncStatus("SYNCED", entry);
          console.info("[MotorWorks] sync sent:", entry.action, entry.id);
          return true;
        }).catch(function(error){
          entry.lastResult = "FAILED";
          entry.lastError = String(error && error.message ? error.message : error || "NETWORK_ERROR");
          setSyncQueue(queue);
          updateLastSyncStatus("FAILED", entry);
          console.warn("[MotorWorks] sync failed:", entry.action, entry.id, entry.lastError);
          return false;
        });
      });
    });

    return chain;
  }

  function syncToSheet(action, payload){
    const queueEntry = buildQueueEntry(action, payload);
    const queue = getSyncQueue();
    queue.push(queueEntry);
    setSyncQueue(queue);
    console.info("[MotorWorks] sync queued:", queueEntry.action, queueEntry.id, queueEntry.payload);
    return flushSyncQueue();
  }

  function cleanText(value){
    return String(value || "").trim().toUpperCase();
  }

  function parseBool(value){
    if(value === true || value === false) return value;
    const text = String(value || "").trim().toUpperCase();
    return ["TRUE","YES","Y","1"].includes(text);
  }

  function cleanData(value, key){
    if(Array.isArray(value)) return value.map(cleanData);
    if(value && typeof value === "object"){
      const output = {};
      Object.keys(value).forEach(function(key){
        output[key] = cleanData(value[key], key);
      });
      return output;
    }
    if(typeof value !== "string") return value;
    const fieldKey = String(key || "");
    const preserveSpaces = ["garageName", "mechanicName", "address", "customerName", "receivedBy"].includes(fieldKey);
    const preserveCase = ["password", "passwordHash", "confirmPassword"].includes(fieldKey);
    if(preserveCase) return String(value || "");
    return preserveSpaces ? String(value || "").toUpperCase() : cleanText(value);
  }

  function normalizeVehicleRecord(vehicle){
    if(!vehicle || typeof vehicle !== "object") return vehicle;
    return {
      vehicleKey: vehicle.vehicleKey || vehicle.VehicleKey || "",
      garageId: vehicle.garageId || vehicle.GarageId || "",
      vehicleNumber: vehicle.vehicleNumber || vehicle.VehicleNumber || "",
      customerName: vehicle.customerName || vehicle.CustomerName || "",
      customerContact: vehicle.customerContact || vehicle.CustomerContact || "",
      tyreNeedReplacement: vehicle.tyreNeedReplacement || vehicle.TyreNeedReplacement || "NO",
      insurance: vehicle.insurance || vehicle.Insurance || "NO",
      lastServiceDate: vehicle.lastServiceDate || vehicle.LastServiceDate || "",
      lastBillDate: vehicle.lastBillDate || vehicle.LastBillDate || "",
      pendingBill: vehicle.pendingBill || vehicle.PendingBill || "0",
      latestJobCardId: vehicle.latestJobCardId || vehicle.LatestJobCardId || "",
      latestBillId: vehicle.latestBillId || vehicle.LatestBillId || "",
      clientSavedAt: vehicle.clientSavedAt || vehicle.ClientSavedAt || "",
      clientTimezone: vehicle.clientTimezone || vehicle.ClientTimezone || "",
      createdAt: vehicle.createdAt || vehicle.CreatedAt || "",
      updatedAt: vehicle.updatedAt || vehicle.UpdatedAt || ""
    };
  }

  function normalizeJobCardRecord(jobCard){
    if(!jobCard || typeof jobCard !== "object") return jobCard;
    const output = {
      jobCardId: jobCard.jobCardId || jobCard.JobCardId || "",
      garageId: jobCard.garageId || jobCard.GarageId || "",
      jobDate: jobCard.jobDate || jobCard.JobDate || "",
      vehicleKey: jobCard.vehicleKey || jobCard.VehicleKey || "",
      vehicleNumber: jobCard.vehicleNumber || jobCard.VehicleNumber || "",
      customerName: jobCard.customerName || jobCard.CustomerName || "",
      customerContact: jobCard.customerContact || jobCard.CustomerContact || "",
      estimatedExpense: jobCard.estimatedExpense || jobCard.EstimatedExpense || "0",
      previousBalance: jobCard.previousBalance || jobCard.PreviousBalance || "0",
      billGenerated: parseBool(jobCard.billGenerated || jobCard.BillGenerated),
      billNumber: jobCard.billNumber || jobCard.BillNumber || "",
      clientSavedAt: jobCard.clientSavedAt || jobCard.ClientSavedAt || "",
      clientTimezone: jobCard.clientTimezone || jobCard.ClientTimezone || "",
      createdAt: jobCard.createdAt || jobCard.CreatedAt || "",
      updatedAt: jobCard.updatedAt || jobCard.UpdatedAt || ""
    };
    if(Array.isArray(jobCard.services)){
      const seen = new Set();
      output.services = jobCard.services.map(function(service){
        return {
          rowId: service.rowId || service.RowId || "",
          category: service.category || service.Category || "",
          label: service.label || service.ServiceLabel || "",
          value: service.value || service.ServiceValue || "",
          amount: service.amount || service.Amount || "0"
        };
      }).filter(function(service){
        const key = String(service.category || "").trim().toUpperCase() + "|" + String(service.value || "").trim().toUpperCase();
        if(seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    return output;
  }

  function normalizeBillRecord(bill){
    if(!bill || typeof bill !== "object") return bill;
    const vehicleInfo = bill.vehicleInfo && typeof bill.vehicleInfo === "object" ? bill.vehicleInfo : {};
    const output = {
      billNumber: bill.billNumber || bill.BillNumber || "",
      garageId: bill.garageId || bill.GarageId || "",
      billDate: bill.billDate || bill.BillDate || "",
      jobCardId: bill.jobCardId || bill.JobCardId || "",
      vehicleKey: bill.vehicleKey || bill.VehicleKey || "",
      vehicleNumber: bill.vehicleNumber || bill.VehicleNumber || vehicleInfo.vehicleNumber || "",
      vehicleInfo: {
        vehicleNumber: vehicleInfo.vehicleNumber || bill.vehicleNumber || bill.VehicleNumber || "",
        customerName: vehicleInfo.customerName || bill.customerName || bill.CustomerName || "",
        customerContact: vehicleInfo.customerContact || bill.customerContact || bill.CustomerContact || ""
      },
      amount: bill.amount || bill.Amount || "0",
      total: bill.total || bill.Total || "0",
      mechanicCharges: bill.mechanicCharges || bill.MechanicCharges || "0",
      paymentReceived: parseBool(bill.paymentReceived || bill.PaymentReceived),
      clientSavedAt: bill.clientSavedAt || bill.ClientSavedAt || "",
      clientTimezone: bill.clientTimezone || bill.ClientTimezone || "",
      createdAt: bill.createdAt || bill.CreatedAt || "",
      updatedAt: bill.updatedAt || bill.UpdatedAt || ""
    };
    if(Array.isArray(bill.items)){
      const seen = new Set();
      output.items = bill.items.map(function(item){
        return {
          rowId: item.rowId || item.RowId || "",
          category: item.category || item.Category || "",
          label: item.label || item.ItemLabel || "",
          value: item.value || item.ItemValue || "",
          amount: item.amount || item.Amount || "0"
        };
      }).filter(function(item){
        const key = String(item.category || "").trim().toUpperCase() + "|" + String(item.value || "").trim().toUpperCase();
        if(seen.has(key)) return false;
        seen.add(key);
        return isRealBillingItem(item);
      });
    }
    if(Array.isArray(bill.payments)){
      output.payments = bill.payments.map(function(payment){
        return {
          paymentId: payment.paymentId || payment.PaymentId || "",
          billNumber: payment.billNumber || payment.BillNumber || "",
          paymentDate: payment.paymentDate || payment.PaymentDate || "",
          amount: payment.amount || payment.Amount || "0",
          paymentType: payment.paymentType || payment.PaymentType || "",
          transactionId: payment.transactionId || payment.TransactionId || "",
          receivedBy: payment.receivedBy || payment.ReceivedBy || ""
        };
      });
    }
    return output;
  }

  function normalizeVehicleNumber(value){
    return String(value || "").replace(/\s+/g, "").toUpperCase();
  }

  const BILLING_CATEGORY_KEYS = new Set([
    "SERVICING",
    "ENGINE",
    "FUEL_EXHAUST",
    "COOLING_SYSTEM",
    "GEARBOX_TRANSMISSION",
    "CLUTCH",
    "BRAKES",
    "STEERING",
    "SUSPENSION",
    "WHEELS_TYRES",
    "AC_HEATING",
    "ELECTRICAL_BATTERY",
    "LIGHTS",
    "BODY_EXTERIOR",
    "INTERIOR",
    "GLASS_WIPERS",
    "DIAGNOSTICS"
  ]);

  function isRealBillingItem(item){
    const key = String(item && (item.value || item.category || item.label || ""))
      .trim()
      .replace(/\s+/g, "_")
      .replace(/-+/g, "_")
      .toUpperCase();
    if(!key) return false;
    if(key === "MECHANIC_CHARGES") return true;
    return Array.from(BILLING_CATEGORY_KEYS).some(function(categoryKey){
      return key.indexOf(categoryKey + "_") === 0;
    });
  }

  function getBillPaidAmount(bill){
    if(!bill || !Array.isArray(bill.payments)) return 0;
    return bill.payments.reduce(function(sum, payment){
      return sum + Number(payment && payment.amount || 0);
    }, 0);
  }

  function getBillBalance(bill){
    const total = Number(bill && (bill.total || bill.amount || 0));
    return Math.max(total - getBillPaidAmount(bill), 0);
  }

  function upsertBy(list, key, item){
    const value = item && item[key];
    if(!value) return list;
    const index = list.findIndex(existing => existing && existing[key] === value);
    if(index >= 0) list[index] = Object.assign({}, list[index], item);
    else list.unshift(item);
    return list;
  }

  function getFeederSummary(){
    return read("mw_feeder_summary", []);
  }

  function saveFeederSummary(list){
    const safeList = Array.isArray(list) ? list : [];
    write("mw_feeder_summary", safeList);
    return safeList;
  }

  function queueFeederSummarySync(){
    const dataMap = getFeederSummary();
    void syncToSheet("saveFeederSummary", {
      updatedAt: nowIso(),
      dataMap: JSON.stringify(dataMap)
    });
  }

  function upsertFeederSummary(summary){
    const list = getFeederSummary();
    const key = normalizeVehicleNumber(summary && (summary.VehicleKey || summary.vehicleKey || summary.VehicleNumber || summary.vehicleNumber || ""));
    if(!key) return null;
    const next = Object.assign({
      VehicleKey: key,
      VehicleNumber: "",
      CustomerName: "",
      CustomerContact: "",
      LastServiceDate: "",
      LastBillDate: "",
      PaymentPending: 0,
      LatestJobCardId: "",
      LatestBillId: ""
    }, summary || {}, {VehicleKey: key});
    const index = list.findIndex(function(item){
      return normalizeVehicleNumber(item && (item.VehicleKey || item.vehicleKey || item.VehicleNumber || item.vehicleNumber || "")) === key;
    });
    function hasValue(value){
      return value === 0 || value === false || (value !== "" && value !== null && value !== undefined);
    }
    if(index >= 0){
      const merged = Object.assign({}, list[index]);
      Object.keys(next).forEach(function(field){
        if(field === "VehicleKey" || hasValue(next[field])){
          merged[field] = next[field];
        }
      });
      list[index] = merged;
    }else{
      list.unshift(next);
    }
    saveFeederSummary(list);
    queueFeederSummarySync();
    return next;
  }

  function updateFeederFromVehicle(vehicle){
    if(!vehicle) return null;
    const summary = {
      VehicleKey: normalizeVehicleNumber(vehicle.vehicleKey || vehicle.VehicleKey || vehicle.vehicleNumber || vehicle.VehicleNumber || ""),
      VehicleNumber: vehicle.vehicleNumber || vehicle.VehicleNumber || "",
      CustomerName: vehicle.customerName || vehicle.CustomerName || "",
      CustomerContact: vehicle.customerContact || vehicle.CustomerContact || "",
      LastServiceDate: vehicle.lastServiceDate || vehicle.LastServiceDate || "",
      LastBillDate: vehicle.lastBillDate || vehicle.LastBillDate || "",
      PaymentPending: Number(vehicle.pendingBill || vehicle.PendingBill || 0),
      LatestJobCardId: vehicle.latestJobCardId || vehicle.LatestJobCardId || "",
      LatestBillId: vehicle.latestBillId || vehicle.LatestBillId || ""
    };
    return upsertFeederSummary(summary);
  }

  function updateFeederFromJobCard(jobCard){
    if(!jobCard) return null;
    const v = jobCard.vehicleInfo || {};
    const summary = {
      VehicleKey: normalizeVehicleNumber(jobCard.vehicleKey || jobCard.VehicleKey || jobCard.vehicleNumber || jobCard.VehicleNumber || v.vehicleNumber || ""),
      VehicleNumber: v.vehicleNumber || jobCard.vehicleNumber || jobCard.VehicleNumber || "",
      CustomerName: v.customerName || jobCard.customerName || jobCard.CustomerName || "",
      CustomerContact: v.customerContact || jobCard.customerContact || jobCard.CustomerContact || "",
      LastServiceDate: jobCard.jobDate || jobCard.JobDate || "",
      PaymentPending: Number(jobCard.previousBalance || jobCard.PreviousBalance || 0),
      LatestJobCardId: jobCard.jobCardId || jobCard.JobCardId || "",
      LatestBillId: jobCard.billNumber || jobCard.BillNumber || ""
    };
    return upsertFeederSummary(summary);
  }

  function updateFeederFromBill(bill){
    if(!bill) return null;
    const v = bill.vehicleInfo || {};
    const summary = {
      VehicleKey: normalizeVehicleNumber(bill.vehicleKey || bill.VehicleKey || bill.vehicleNumber || bill.VehicleNumber || v.vehicleNumber || ""),
      VehicleNumber: v.vehicleNumber || bill.vehicleNumber || bill.VehicleNumber || "",
      CustomerName: v.customerName || bill.customerName || bill.CustomerName || "",
      CustomerContact: v.customerContact || bill.customerContact || bill.CustomerContact || "",
      LastBillDate: bill.billDate || bill.BillDate || "",
      PaymentPending: bill.paymentReceived ? 0 : getBillBalance(bill),
      LatestBillId: bill.billNumber || bill.BillNumber || "",
      LatestJobCardId: bill.jobCardId || bill.JobCardId || ""
    };
    return upsertFeederSummary(summary);
  }

  function getVehicles(){
    return read("mw_vehicles", []);
  }

  function getUsers(){
    return read("mw_users", []);
  }

  function getAllUsers(){
    return readRawJsonArray("mw_users");
  }

  function findUserByLoginId(loginId){
    const key = normalizeLoginId(loginId);
    if(!key) return null;
    return getAllUsers().find(function(user){
      const loginValue = normalizeLoginId(user.email || user.contact || user.userId || "");
      return loginValue === key;
    }) || null;
  }

  function lookupUserByLoginId(loginId){
    const key = normalizeLoginId(loginId);
    if(!key) return Promise.resolve(null);
    return lookupSheetRecord("lookupUser", { loginId: key }).then(function(result){
      return result && result.ok ? (result.user || null) : null;
    });
  }

  function saveUser(user){
    user = cleanData(user || {});
    if(!user || !user.userId) return user;
    const stored = stampOwnerOnRecord(user);
    const localStored = Object.assign({}, stored);
    delete localStored.passwordHash;
    delete localStored.PasswordHash;
    setCurrentGarageId(stored.garageId || stored.userId);
    void syncToSheet("saveUser", stored);
    return localStored;
  }

  function saveVehicle(vehicle){
    vehicle = cleanData(vehicle || {});
    const key = normalizeVehicleNumber(vehicle && vehicle.vehicleNumber);
    if(!key) return vehicle;
    const stored = stampOwnerOnRecord(Object.assign({}, vehicle, { vehicleKey: key }));
    const localVehicles = read("mw_vehicles", []);
    upsertBy(localVehicles, "vehicleKey", normalizeVehicleRecord(stored));
    write("mw_vehicles", localVehicles);
    updateFeederFromVehicle(stored);
    void syncToSheet("saveVehicle", stored);
    return stored;
  }

  function findVehicle(vehicleNumber){
    const key = normalizeVehicleNumber(vehicleNumber);
    const localMatch = getVehicles().find(vehicle => vehicle.vehicleKey === key || normalizeVehicleNumber(vehicle.vehicleNumber) === key) || null;
    if(localMatch) return normalizeVehicleRecord(localMatch);
    const rawMatch = readRawJsonArray("mw_vehicles").find(vehicle => {
      const scopedKey = normalizeVehicleNumber(vehicle && (vehicle.vehicleNumber || vehicle.vehicleKey || ""));
      return scopedKey === key;
    }) || null;
    return rawMatch ? normalizeVehicleRecord(rawMatch) : null;
  }

  function lookupVehicleByNumber(vehicleNumber){
    const key = normalizeVehicleNumber(vehicleNumber);
    if(!key) return Promise.resolve(null);
    const localMatch = findVehicle(key);
    if(localMatch) return Promise.resolve(localMatch);
    const garageId = getCurrentGarageId();
    return lookupSheetRecord("lookupVehicle", { vehicleNumber: key, garageId: garageId, loginId: getLoginId() }).then(function(result){
      if(result && result.ok && result.vehicle){
        const normalized = normalizeVehicleRecord(result.vehicle);
        const localVehicles = read("mw_vehicles", []);
        upsertBy(localVehicles, "vehicleKey", normalized);
        write("mw_vehicles", localVehicles);
        updateFeederFromVehicle(normalized);
        return normalized;
      }
      return null;
    });
  }

  function lookupJobCardById(jobCardId){
    const key = normalizeOwnerId(jobCardId);
    if(!key) return Promise.resolve(null);
    const localMatch = getJobCards().find(function(job){
      return normalizeOwnerId(job.jobCardId || job.JobCardId || "") === key;
    }) || read("mw_job_card", null);
    if(localMatch && normalizeOwnerId(localMatch.jobCardId || localMatch.JobCardId || "") === key){
      return Promise.resolve(normalizeJobCardRecord(localMatch));
    }
    const garageId = getCurrentGarageId();
    return lookupSheetRecord("lookupJobCard", { jobCardId: key, garageId: garageId, loginId: getLoginId() }).then(function(result){
      if(result && result.ok && result.jobCard){
        const normalized = normalizeJobCardRecord(result.jobCard);
        const localJobs = read("mw_job_cards", []);
        upsertBy(localJobs, "jobCardId", normalized);
        write("mw_job_cards", localJobs);
        write("mw_job_card", normalized);
        localStorage.setItem("mw_active_job_for_bill", JSON.stringify(normalized));
        updateFeederFromJobCard(normalized);
        return normalized;
      }
      return null;
    });
  }

  function lookupBillByNumber(billNumber){
    const key = normalizeOwnerId(billNumber);
    if(!key) return Promise.resolve(null);
    const localMatch = getBills().find(function(bill){
      return normalizeOwnerId(bill.billNumber || bill.BillNumber || "") === key;
    }) || read("mw_bill_draft", null) || read("mw_active_bill_for_payment", null);
    if(localMatch && normalizeOwnerId(localMatch.billNumber || localMatch.BillNumber || "") === key){
      return Promise.resolve(normalizeBillRecord(localMatch));
    }
    const garageId = getCurrentGarageId();
    return lookupSheetRecord("lookupBill", { billNumber: key, garageId: garageId, loginId: getLoginId() }).then(function(result){
      if(result && result.ok && result.bill){
        const normalized = normalizeBillRecord(result.bill);
        const localBills = read("mw_bills", []);
        upsertBy(localBills, "billNumber", normalized);
        write("mw_bills", localBills);
        write("mw_active_bill_for_payment", normalized);
        updateFeederFromBill(normalized);
        return normalized;
      }
      return null;
    });
  }

  function getJobCards(){
    return read("mw_job_cards", []);
  }

  function saveJobCard(jobCard){
    jobCard = cleanData(jobCard || {});
    if(!jobCard || !jobCard.jobCardId) return jobCard;
    const stored = stampOwnerOnRecord(jobCard);
    const cached = normalizeJobCardRecord(stored);
    const localJobs = read("mw_job_cards", []);
    upsertBy(localJobs, "jobCardId", cached);
    write("mw_job_cards", localJobs);
    write("mw_job_card", cached);
    localStorage.setItem("mw_active_job_for_bill", JSON.stringify(cached));
    updateFeederFromJobCard(cached);
    void syncToSheet("saveJobCard", stored);
    return stored;
  }

  function getBills(){
    return read("mw_bills", []);
  }

  function saveBill(bill){
    bill = cleanData(bill || {});
    if(!bill || !bill.billNumber) return bill;
    const stored = stampOwnerOnRecord(bill);
    const cached = normalizeBillRecord(stored);
    const localBills = read("mw_bills", []);
    upsertBy(localBills, "billNumber", cached);
    write("mw_bills", localBills);
    write("mw_active_bill_for_payment", cached);
    updateFeederFromBill(cached);
    void syncToSheet("saveBill", stored);
    return stored;
  }

  function savePayment(payment){
    payment = cleanData(payment || {});
    if(!payment || !payment.paymentId) return payment;
    const stored = stampOwnerOnRecord(payment);
    const billNumber = normalizeOwnerId(stored.billNumber || stored.BillNumber || "");
    if(billNumber){
      const localBills = read("mw_bills", []);
      const cachedBill = localBills.find(function(bill){
        return normalizeOwnerId(bill.billNumber || bill.BillNumber || "") === billNumber;
      }) || read("mw_active_bill_for_payment", null) || null;
      if(cachedBill){
        cachedBill.payments = Array.isArray(cachedBill.payments) ? cachedBill.payments.slice() : [];
        cachedBill.payments.push(stored);
        cachedBill.amountReceived = getBillPaidAmount(cachedBill);
        cachedBill.paymentReceived = getBillBalance(cachedBill) === 0;
        cachedBill.updatedAt = nowIso();
        upsertBy(localBills, "billNumber", normalizeBillRecord(cachedBill));
        write("mw_bills", localBills);
        write("mw_active_bill_for_payment", normalizeBillRecord(cachedBill));
        updateFeederFromBill(cachedBill);
      }
    }
    void syncToSheet("savePayment", stored);
    return stored;
  }

  function refreshGarageCacheFromServer(options){
    const garageId = normalizeOwnerId((options && options.garageId) || getCurrentGarageId());
    const loginId = String((options && options.loginId) || getLoginId() || "").trim();
    if(!garageId || !APP_CONFIG.webAppUrl){
      return Promise.resolve(false);
    }
    const params = { garageId: garageId, loginId: loginId };
    return Promise.all([
      fetchSheetArray("listJobCards", params, "jobCards"),
      fetchSheetArray("listBills", params, "bills")
    ]).then(function(results){
      let refreshed = false;
      const jobCards = results[0];
      const bills = results[1];
      if(jobCards !== null){
        write("mw_job_cards", jobCards.map(normalizeJobCardRecord));
        refreshed = true;
      }
      if(bills !== null){
        write("mw_bills", bills.map(normalizeBillRecord));
        refreshed = true;
      }
      if(refreshed){
        updateLastSyncStatus("SYNCED", { action: "refreshGarageCacheFromServer", id: garageId });
      }
      return refreshed;
    }).catch(function(error){
      console.warn("[MotorWorks] refreshGarageCacheFromServer failed:", error);
      updateLastSyncStatus("FAILED", { action: "refreshGarageCacheFromServer", id: garageId });
      return false;
    });
  }

  function logout(){
    if(!confirm("Are you sure you want to logout?")) return;
    localStorage.removeItem("mw_logged_in");
    localStorage.removeItem("mw_login_id");
    localStorage.removeItem("mw_active_job_for_bill");
    localStorage.removeItem("mw_vehicle_info");
    localStorage.removeItem("mw_job_card");
    localStorage.removeItem("mw_bill_draft");
    localStorage.removeItem("mw_active_bill_for_payment");
    localStorage.removeItem("mw_feeder_summary");
    localStorage.removeItem(CURRENT_GARAGE_KEY);
    window.location.replace("login.html");
  }

  function seedStarterData(){
    if(localStorage.getItem(CACHE_RESET_FLAG) === "YES") return;
    [
      "mw_seeded_starter_data",
      "mw_garage_profile",
      "mw_users",
      "mw_vehicles",
      "mw_job_cards",
      "mw_bills",
      "mw_vehicle_info",
      "mw_job_card",
      "mw_bill_draft",
      "mw_active_bill_for_payment",
      "mw_active_job_for_bill",
      "mw_feeder_summary",
      "mw_last_sync_status",
      "mw_logged_in",
      "mw_login_id",
      CURRENT_GARAGE_KEY
    ].forEach(function(key){
      localStorage.removeItem(key);
    });
    try {
      localStorage.removeItem(scopedKey("mw_sync_queue"));
      localStorage.removeItem(scopedKey("mw_pending_sync_count"));
      localStorage.removeItem(scopedKey("mw_last_sync_status"));
    } catch (_err) {}
    localStorage.setItem(CACHE_RESET_FLAG, "YES");
  }

  window.MWApp = {
    read,
    write,
    getCurrentGarageId,
    getLoginId,
    setCurrentGarageId,
    getSyncQueue,
    setSyncQueue,
    flushSyncQueue,
    syncToSheet,
    saveUser,
    getAllUsers,
    findUserByLoginId,
    cleanText,
    cleanData,
    normalizeVehicleNumber,
    getVehicles,
    saveVehicle,
    findVehicle,
    getJobCards,
    saveJobCard,
    getBills,
    saveBill,
    savePayment,
    refreshGarageCacheFromServer,
    seedStarterData,
    lookupUserByLoginId,
    lookupVehicleByNumber,
    lookupJobCardById,
    lookupBillByNumber,
    fetchSheetList,
    normalizeVehicleRecord,
    normalizeJobCardRecord,
    normalizeBillRecord,
    getFeederSummary,
    upsertFeederSummary,
    updateFeederFromVehicle,
    updateFeederFromJobCard,
    updateFeederFromBill,
    parseBool,
    logout
  };
  window.APP_CONFIG = APP_CONFIG;

  seedStarterData();
  if(typeof document !== "undefined"){
    document.addEventListener("DOMContentLoaded", function(){
      refreshSyncBadge();
    });
  }
  if(typeof navigator !== "undefined" && navigator.serviceWorker && location.protocol !== "file:"){
    window.addEventListener("load", function(){
      navigator.serviceWorker.register("sw.js").catch(function(error){
        console.warn("[MotorWorks] service worker registration failed:", error);
      });
    });
  }
  setTimeout(function(){
    flushSyncQueue();
  }, 700);

  window.addEventListener("online", function(){
    flushSyncQueue();
  });

  if(!isPublic && localStorage.getItem("mw_logged_in") !== "YES"){
    window.location.replace("login.html");
    return;
  }

  if(typeof window.logout !== "function"){
    window.logout = logout;
  }

  document.addEventListener("DOMContentLoaded", function(){
    if(isPublic) return;
    document.querySelectorAll(".menu[href='#']").forEach(function(menu){
      menu.addEventListener("click", function(event){
        event.preventDefault();
        logout();
      });
      menu.setAttribute("title", "Logout");
      menu.setAttribute("aria-label", "Logout");
    });
  });

  document.addEventListener("DOMContentLoaded", function(){
    const preserveSpaceFields = new Set(["garageName", "mechanicName", "address", "customerName", "receivedBy"]);
    document.querySelectorAll("input, textarea").forEach(function(field){
      const type = String(field.type || "").toLowerCase();
      if(["password","number","date","time","datetime-local","month","week"].includes(type)) return;
      field.style.textTransform = "uppercase";
      field.addEventListener("input", function(){
        if(preserveSpaceFields.has(String(field.id || ""))) return;
        const start = field.selectionStart;
        const end = field.selectionEnd;
        field.value = cleanText(field.value);
        if(start !== null && end !== null){
          field.setSelectionRange(start, end);
        }
      });
      field.addEventListener("blur", function(){
        if(preserveSpaceFields.has(String(field.id || ""))) return;
        field.value = cleanText(field.value);
      });
    });
  });
})();
