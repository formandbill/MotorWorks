const CACHE_NAME = "motorworks-cache-v2";
const PRECACHE_URLS = [
  "./",
  "./index.html",
  "./login.html",
  "./register.html",
  "./dashboard.html",
  "./job_cards.html",
  "./view_jobcard.html",
  "./edit_jobcard.html",
  "./bills.html",
  "./bills_copy.html",
  "./view_bill.html",
  "./edit_bill.html",
  "./edit_bill_o.html",
  "./collect_payment.html",
  "./create_vehicle_search.html",
  "./create_vehicle_info.html",
  "./create_service_selection.html",
  "./billing_service_selection.html",
  "./ac_heating_billing_sub.html",
  "./body_exterior_billing_sub.html",
  "./brakes_billing_sub.html",
  "./clutch_billing_sub.html",
  "./cooling_system_billing_sub.html",
  "./diagnostics_billing_sub.html",
  "./electrical_battery_billing_sub.html",
  "./engine_billing_sub.html",
  "./fuel_exhaust_billing_sub.html",
  "./gearbox_transmission_billing_sub.html",
  "./glass_wipers_billing_sub.html",
  "./interior_billing_sub.html",
  "./lights_billing_sub.html",
  "./servicing_billing_sub.html",
  "./steering_billing_sub.html",
  "./suspension_billing_sub.html",
  "./wheels_tyres_billing_sub.html",
  "./mw_local_app.js",
  "./hotspot_metadata.json",
  "./images/home_cards.png",
  "./images/service_categories_card.png",
  "./images/search_vehicle_cards.png",
  "./images/login_cards.png",
  "./images/login_cards_m.png",
  "./images/Register_cards.png",
  "./images/billing_categories.png",
  "./images/ac_heating_cards.png",
  "./images/body_exterior_cards.png",
  "./images/brakes_cards.png",
  "./images/clutch_cards.png",
  "./images/cooling_system_cards.png",
  "./images/diagnostics_cards.png",
  "./images/electrical_battery_cards.png",
  "./images/engine_cards.png",
  "./images/fuel_exhaust_cards.png",
  "./images/gearbox_transmission_cards.png",
  "./images/glass_wipers_cards.png",
  "./images/interior_cards.png",
  "./images/lights_cards.png",
  "./images/servicing_cards.png",
  "./images/steering_cards.png",
  "./images/suspension_cards.png",
  "./images/wheels_tyres_cards.png"
];

self.addEventListener("install", function(event) {
  event.waitUntil(
    caches.open(CACHE_NAME).then(function(cache) {
      return Promise.all(
        PRECACHE_URLS.map(function(url){
          return cache.add(url).catch(function(error){
            console.warn("[MotorWorks SW] precache skipped:", url, error && error.message ? error.message : error);
            return null;
          });
        })
      );
    })
  );
  self.skipWaiting();
});

self.addEventListener("activate", function(event) {
  event.waitUntil(
    caches.keys().then(function(keys) {
      return Promise.all(
        keys.map(function(key) {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
          return Promise.resolve(true);
        })
      );
    })
  );
  self.clients.claim();
});

function isSameOrigin(request) {
  try {
    return new URL(request.url).origin === self.location.origin;
  } catch (_err) {
    return false;
  }
}

function cacheFirst(request) {
  return caches.match(request).then(function(cached) {
    if (cached) return cached;
    return fetch(request).then(function(response) {
      if (response && response.ok) {
        const clone = response.clone();
        caches.open(CACHE_NAME).then(function(cache) {
          cache.put(request, clone);
        });
      }
      return response;
    });
  });
}

function networkFirst(request) {
  return fetch(request).then(function(response) {
    if (response && response.ok) {
      const clone = response.clone();
      caches.open(CACHE_NAME).then(function(cache) {
        cache.put(request, clone);
      });
    }
    return response;
  }).catch(function() {
    return caches.match(request);
  });
}

self.addEventListener("fetch", function(event) {
  const request = event.request;
  if (request.method !== "GET" || !isSameOrigin(request)) return;

  if (request.destination === "document") {
    event.respondWith(networkFirst(request));
    return;
  }

  event.respondWith(cacheFirst(request));
});
