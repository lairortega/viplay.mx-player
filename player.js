(function () {
  'use strict';

  var API_BASE = (window.SC_API_BASE || 'http://127.0.0.1:8080/api').replace(/\/$/, '');
  var CACHE_NAME = 'sc-media-cache-v1';
  var IDB_NAME = 'sc_player_db';
  var IDB_STORE = 'kv';
  var DEBUG_SEQ = ['ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown', 'Enter'];

  var state = {
    fingerprint: null,
    sessionId: null,
    cloneChannel: null,
    token: null,
    publicCode: 'SCR-????',
    planCode: 'FREE',
    tenantState: 'ACTIVE',
    channel: null,
    layoutVersion: 0,
    zonesSig: '',
    config: null,
    socketStatus: 'disconnected',
    pusher: null,
    pollTimer: null,
    zoneControllers: [],
    adObserver: null,
    adTampered: false,
    cloneBlocked: false,
    codeInput: '',
    keySeq: [],
    logs: [],
    blobUrls: [],
    blobUrlMap: {},
    disconnectSent: false
  };

  var els = {
    stage: document.getElementById('stage'),
    proMarquee: document.getElementById('pro-marquee'),
    pairing: document.getElementById('pairing-screen'),
    codeBoxes: document.querySelectorAll('#code-boxes .digit'),
    keypad: document.getElementById('keypad'),
    pairStatus: document.getElementById('pair-status'),
    cloneModal: document.getElementById('clone-modal'),
    btnResetClone: document.getElementById('btn-reset-clone'),
    debugOverlay: document.getElementById('debug-overlay'),
    dbgCode: document.getElementById('dbg-code'),
    dbgNet: document.getElementById('dbg-net'),
    dbgSocket: document.getElementById('dbg-socket'),
    dbgLayout: document.getElementById('dbg-layout'),
    dbgRes: document.getElementById('dbg-res'),
    dbgCache: document.getElementById('dbg-cache'),
    dbgPlan: document.getElementById('dbg-plan'),
    dbgLogs: document.getElementById('dbg-logs'),
    dbgSync: document.getElementById('dbg-sync'),
    dbgFullscreen: document.getElementById('dbg-fullscreen'),
    dbgClear: document.getElementById('dbg-clear'),
    dbgClose: document.getElementById('dbg-close'),
    btnFullscreen: document.getElementById('btn-fullscreen')
  };

  /* -------------------- Logging -------------------- */
  function addLog(msg) {
    var ts = new Date().toTimeString().slice(0, 8);
    state.logs.unshift('[' + ts + '] ' + msg);
    if (state.logs.length > 10) state.logs.length = 10;
    if (!els.debugOverlay.classList.contains('hidden')) renderDebug();
  }

  /* -------------------- Persistent Storage (localStorage + IndexedDB) -------------------- */
  function openIdb() {
    return new Promise(function (resolve) {
      if (!window.indexedDB) return resolve(null);
      try {
        var req = indexedDB.open(IDB_NAME, 1);
        req.onupgradeneeded = function () {
          if (!req.result.objectStoreNames.contains(IDB_STORE)) {
            req.result.createObjectStore(IDB_STORE);
          }
        };
        req.onsuccess = function () { resolve(req.result); };
        req.onerror = function () { resolve(null); };
      } catch (e) {
        resolve(null);
      }
    });
  }

  function idbGet(key) {
    return openIdb().then(function (db) {
      if (!db) return null;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(IDB_STORE, 'readonly');
          var req = tx.objectStore(IDB_STORE).get(key);
          req.onsuccess = function () { resolve(req.result || null); };
          req.onerror = function () { resolve(null); };
        } catch (e) { resolve(null); }
      });
    });
  }

  function idbSet(key, val) {
    return openIdb().then(function (db) {
      if (!db) return;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).put(val, key);
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { resolve(); };
        } catch (e) { resolve(); }
      });
    });
  }

  function idbClear() {
    return openIdb().then(function (db) {
      if (!db) return;
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction(IDB_STORE, 'readwrite');
          tx.objectStore(IDB_STORE).clear();
          tx.oncomplete = function () { resolve(); };
          tx.onerror = function () { resolve(); };
        } catch (e) { resolve(); }
      });
    });
  }

  function cookieGet(key) {
    try {
      var prefix = encodeURIComponent(key) + '=';
      var parts = (document.cookie || '').split(';');
      for (var i = 0; i < parts.length; i++) {
        var part = parts[i].trim();
        if (part.indexOf(prefix) === 0) {
          return decodeURIComponent(part.slice(prefix.length));
        }
      }
    } catch (e) { }
    return null;
  }

  function cookieSet(key, val) {
    try {
      document.cookie = encodeURIComponent(key) + '=' + encodeURIComponent(val) + '; path=/; max-age=31536000; SameSite=Lax';
    } catch (e) { }
  }

  function cookieClear(key) {
    try {
      document.cookie = encodeURIComponent(key) + '=; path=/; max-age=0; SameSite=Lax';
    } catch (e) { }
  }

  function kvGet(key) {
    var v = null;
    try { v = localStorage.getItem(key); } catch (e) { }
    if (v) return Promise.resolve(v);
    return idbGet(key).then(function (idbVal) {
      if (idbVal) {
        try { localStorage.setItem(key, idbVal); } catch (e) { }
        return idbVal;
      }
      var cVal = cookieGet(key);
      if (cVal) {
        try { localStorage.setItem(key, cVal); } catch (e) { }
        idbSet(key, cVal);
        return cVal;
      }
      return null;
    });
  }

  function kvSet(key, val) {
    try { localStorage.setItem(key, val); } catch (e) { }
    if (key === 'sc_token' || key === 'sc_fp' || key === 'sc_public_code') {
      cookieSet(key, val);
    }
    return idbSet(key, val);
  }

  /* -------------------- Device Fingerprint -------------------- */
  function simpleHash(str) {
    var h1 = 0xdeadbeef ^ str.length;
    var h2 = 0x41c6ce57 ^ str.length;
    for (var i = 0; i < str.length; i++) {
      var ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }

  function randomSalt() {
    var arr = new Uint8Array(16);
    if (window.crypto && crypto.getRandomValues) {
      crypto.getRandomValues(arr);
    } else {
      for (var i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
    }
    var out = '';
    for (var j = 0; j < arr.length; j++) out += arr[j].toString(16).padStart(2, '0');
    return out;
  }

  function getOrCreateFingerprint() {
    return kvGet('sc_fp').then(function (existing) {
      if (existing && existing.length >= 24) return existing;
      var tz = '';
      try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { }
      var hw = [
        navigator.userAgent || '',
        navigator.platform || '',
        navigator.language || '',
        screen.width + 'x' + screen.height + 'x' + (screen.colorDepth || 24),
        navigator.hardwareConcurrency || 0,
        tz
      ].join('|');
      // Deterministic hardware fingerprint so the TV can auto-reconnect even if local storage was cleared
      var fp = 'tv-' + simpleHash(hw) + '-' + simpleHash(hw + '|sc-v1');
      return kvSet('sc_fp', fp).then(function () { return fp; });
    });
  }

  /* -------------------- Offline Cache API + Blob URLs -------------------- */
  function fetchMediaBlobUrl(url) {
    if (!url) return Promise.resolve('');
    if (state.blobUrlMap[url]) return Promise.resolve(state.blobUrlMap[url]);
    if (!('caches' in window)) return Promise.resolve(url);

    return caches.open(CACHE_NAME).then(function (cache) {
      return cache.match(url).then(function (cached) {
        if (cached) {
          return cached.blob().then(function (blob) {
            if (!blob || !blob.size) return url;
            var bUrl = URL.createObjectURL(blob);
            state.blobUrls.push(bUrl);
            state.blobUrlMap[url] = bUrl;
            return bUrl;
          });
        }
        return fetch(url, { mode: 'cors' }).then(function (resp) {
          if (!resp.ok) throw new Error('HTTP ' + resp.status);
          cache.put(url, resp.clone()).catch(function () { });
          return resp.blob();
        }).then(function (blob) {
          if (!blob || !blob.size) return url;
          var bUrl = URL.createObjectURL(blob);
          state.blobUrls.push(bUrl);
          state.blobUrlMap[url] = bUrl;
          return bUrl;
        }).catch(function (err) {
          addLog('Error cacheando medio: ' + err.message);
          return url;
        });
      });
    }).catch(function () {
      return url;
    });
  }

  function preloadConfigMedia(zones) {
    var urls = [];
    (zones || []).forEach(function (z) {
      (z.playlist || []).forEach(function (item) {
        if (item.url && urls.indexOf(item.url) === -1) urls.push(item.url);
      });
      if (z.interstitial_ads && Array.isArray(z.interstitial_ads.items)) {
        z.interstitial_ads.items.forEach(function (ad) {
          if (ad.url && urls.indexOf(ad.url) === -1) urls.push(ad.url);
        });
      }
    });
    if (!('caches' in window) || !urls.length) return Promise.resolve();
    return caches.open(CACHE_NAME).then(function (cache) {
      return Promise.all(urls.map(function (u) {
        return cache.match(u).then(function (hit) {
          if (hit) return;
          return fetch(u, { mode: 'cors' }).then(function (r) {
            if (r.ok) return cache.put(u, r);
          }).catch(function () { });
        });
      }));
    });
  }

  function clearMediaCache() {
    revokeAllBlobUrls();
    if (!('caches' in window)) return Promise.resolve();
    return caches.delete(CACHE_NAME).then(function () {
      addLog('Caché multimedia limpiada');
    });
  }

  function revokeAllBlobUrls() {
    state.blobUrls.forEach(function (u) {
      try { URL.revokeObjectURL(u); } catch (e) { }
    });
    state.blobUrls = [];
    state.blobUrlMap = {};
  }

  /* -------------------- Full Reset (Clone / Revoke) -------------------- */
  function hardResetDevice(reloadPage) {
    stopAllPlayback();
    disconnectRealtime();
    try { localStorage.clear(); } catch (e) { }
    cookieClear('sc_token');
    cookieClear('sc_fp');
    cookieClear('sc_public_code');
    return Promise.all([idbClear(), clearMediaCache()]).then(function () {
      state.token = null;
      state.config = null;
      state.layoutVersion = 0;
      if (reloadPage) {
        location.reload();
      } else {
        showPairingScreen();
      }
    });
  }

  /* -------------------- Pairing UI -------------------- */
  function renderCodeBoxes() {
    for (var i = 0; i < els.codeBoxes.length; i++) {
      var ch = state.codeInput[i] || '';
      els.codeBoxes[i].textContent = ch;
      els.codeBoxes[i].classList.toggle('filled', !!ch);
    }
  }

  function showPairingScreen(message) {
    stopAllPlayback();
    disconnectRealtime();
    els.stage.classList.add('hidden');
    els.cloneModal.classList.add('hidden');
    els.pairing.classList.remove('hidden');
    state.codeInput = '';
    renderCodeBoxes();
    els.pairStatus.textContent = message || '';
    els.pairStatus.classList.remove('ok');
    var firstBtn = els.keypad.querySelector('button');
    if (firstBtn) firstBtn.focus();
  }

  function submitPairing() {
    if (state.codeInput.length !== 6) {
      els.pairStatus.textContent = 'Ingresa los 6 dígitos del código.';
      return;
    }
    els.pairStatus.textContent = 'Vinculando pantalla...';
    els.pairStatus.classList.add('ok');

    fetch(API_BASE + '/tv/pair', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Player-Session': state.sessionId || ''
      },
      body: JSON.stringify({
        pairing_code: state.codeInput,
        device_fingerprint: state.fingerprint
      })
    })
      .then(function (res) {
        return res.json().then(function (data) { return { ok: res.ok, data: data }; });
      })
      .then(function (r) {
        if (!r.ok || !r.data.token) {
          els.pairStatus.classList.remove('ok');
          els.pairStatus.textContent = (r.data && r.data.message) || 'Código inválido.';
          addLog('Error vinculación: ' + els.pairStatus.textContent);
          return;
        }
        state.token = r.data.token;
        state.publicCode = (r.data.screen && r.data.screen.public_code) || 'SCR-????';
        return Promise.all([
          kvSet('sc_token', state.token),
          kvSet('sc_public_code', state.publicCode)
        ]).then(function () {
          addLog('Pantalla vinculada: ' + state.publicCode);
          els.pairing.classList.add('hidden');
          els.stage.classList.remove('hidden');
          syncConfig(true);
        });
      })
      .catch(function (err) {
        els.pairStatus.classList.remove('ok');
        els.pairStatus.textContent = 'Sin conexión con el servidor.';
        addLog('Error red al vincular: ' + err.message);
      });
  }

  function handleKeypadAction(key) {
    if (key === 'CLR') {
      state.codeInput = state.codeInput.slice(0, -1);
      renderCodeBoxes();
      return;
    }
    if (key === 'OK') {
      submitPairing();
      return;
    }
    if (/^\d$/.test(key) && state.codeInput.length < 6) {
      state.codeInput += key;
      renderCodeBoxes();
      if (state.codeInput.length === 6) submitPairing();
    }
  }

  /* -------------------- Zone Playback & Double-Buffered Video -------------------- */
  function stopAllPlayback() {
    if (state.adObserver) {
      state.adObserver.disconnect();
      state.adObserver = null;
    }
    state.zoneControllers.forEach(function (ctrl) { ctrl.destroy(); });
    state.zoneControllers = [];
    revokeAllBlobUrls();
  }

  function createZoneController(zoneDef) {
    var el = document.createElement('div');
    el.className = 'zone';
    el.dataset.zoneId = zoneDef.id || '';
    el.dataset.systemAd = zoneDef.is_system_ad ? 'true' : 'false';
    el.style.left = (zoneDef.x || 0) + '%';
    el.style.top = (zoneDef.y || 0) + '%';
    el.style.width = (zoneDef.width || 100) + '%';
    el.style.height = (zoneDef.height || 100) + '%';

    var playlist = Array.isArray(zoneDef.playlist) ? zoneDef.playlist.filter(function (i) { return i && i.url; }) : [];
    var interstitial = (!zoneDef.is_system_ad && zoneDef.interstitial_ads && Number(zoneDef.interstitial_ads.interval_min) > 0 && Array.isArray(zoneDef.interstitial_ads.items) && zoneDef.interstitial_ads.items.length)
      ? {
        intervalMs: Number(zoneDef.interstitial_ads.interval_min) * 60 * 1000,
        items: zoneDef.interstitial_ads.items.filter(function (a) { return a && a.url; })
      }
      : null;
    if (interstitial && !interstitial.items.length) interstitial = null;
    var lastInterstitialAt = Date.now();
    var interstitialIdx = 0;
    var justPlayedInterstitial = false;
    var timer = null;
    var safetyTimer = null;
    var playSeq = 0;
    var destroyed = false;
    var pausedByTamper = false;
    var idx = 0;

    // Max 2 reusable <video> elements + 2 <img> elements for smooth double buffering
    var videos = [document.createElement('video'), document.createElement('video')];
    videos.forEach(function (v) {
      v.className = 'zone-media';
      v.muted = true;
      v.playsInline = true;
      v.setAttribute('playsinline', '');
      v.setAttribute('webkit-playsinline', '');
      v.preload = 'auto';
      el.appendChild(v);
    });
    var activeVidSlot = 0;

    var imgEl = document.createElement('img');
    imgEl.className = 'zone-media';
    imgEl.alt = '';
    el.appendChild(imgEl);

    var adBadge = document.createElement('span');
    adBadge.className = 'ad-badge' + (zoneDef.is_system_ad && !playlist.length ? '' : ' hidden');
    adBadge.textContent = 'PUBLICIDAD';
    el.appendChild(adBadge);

    var guideUpdateFn = null;
    if (!playlist.length && !(zoneDef.client_overlay && zoneDef.client_overlay.mode === 'deleted')) {
      var ph = document.createElement('div');
      if (!zoneDef.is_system_ad) {
        ph.className = 'zone-placeholder layout-guide';
        var zoneW = Number(zoneDef.width) || (state.planCode === 'FREE' ? 50 : 100);
        var zoneH = Number(zoneDef.height) || (state.planCode === 'FREE' ? 50 : 100);
        var layoutName = (state.config && state.config.layout && state.config.layout.name) || 'Sin layout asignado';
        ph.innerHTML =
          '<div class="guide-badge">' + escapeHtml(state.publicCode) + '</div>' +
          '<div class="guide-dimensions" data-guide-dims>-- × -- px</div>' +
          '<div class="guide-layout">' + escapeHtml(layoutName) + '</div>';
        el.appendChild(ph);

        guideUpdateFn = function () {
          var rect = el.getBoundingClientRect();
          var availW = Math.round(rect.width > 0 ? rect.width : (window.innerWidth * zoneW / 100));
          var availH = Math.round(rect.height > 0 ? rect.height : (window.innerHeight * zoneH / 100));
          var dimsEl = ph.querySelector('[data-guide-dims]');
          if (dimsEl) dimsEl.textContent = availW + ' × ' + availH + ' px';
        };
      } else {
        ph.className = 'zone-placeholder system-ad';
        ph.innerHTML = '<h2>Espacio Publicitario</h2><p>Viplay — viplay.mx</p>';
        el.appendChild(ph);
      }
    }

    if (!zoneDef.is_system_ad && zoneDef.client_overlay) {
      var ov = document.createElement('div');
      ov.className = 'client-status-overlay ' + (zoneDef.client_overlay.mode === 'deleted' ? 'deleted' : 'deactivated');
      ov.innerHTML = '<h2>' + escapeHtml(zoneDef.client_overlay.message || 'Servicio suspendido') + '</h2>' +
        (zoneDef.client_overlay.submessage ? '<p>' + escapeHtml(zoneDef.client_overlay.submessage) + '</p>' : '');
      el.appendChild(ov);
    }

    function clearZoneTimers() {
      if (timer) { clearTimeout(timer); timer = null; }
      if (safetyTimer) { clearTimeout(safetyTimer); safetyTimer = null; }
    }

    function cleanupVideoNode(v) {
      try { v.pause(); } catch (e) { }
      v.classList.remove('active');
      v.onended = null;
      v.onerror = null;
      v.onloadedmetadata = null;
      v.removeAttribute('src');
      v.load();
    }

    function preloadNextVideo(nextIdx, expectedSeq) {
      if (playlist.length <= 1) return;
      var nextItem = playlist[nextIdx % playlist.length];
      if (!nextItem || String(nextItem.type || '').toUpperCase() !== 'VIDEO') return;
      var hiddenSlot = activeVidSlot === 0 ? 1 : 0;
      var hiddenVideo = videos[hiddenSlot];
      fetchMediaBlobUrl(nextItem.url).then(function (src) {
        if (destroyed || !src || expectedSeq !== playSeq || hiddenSlot === activeVidSlot) return;
        if (hiddenVideo.getAttribute('src') !== src) {
          hiddenVideo.src = src;
          hiddenVideo.load();
        }
      });
    }

    function playCurrent() {
      if (destroyed || pausedByTamper || !playlist.length) return;
      clearZoneTimers();
      var seq = ++playSeq;

      // Inject 1 single system ad as one more element in the rotation every N minutes,
      // then always return to the client's playlist on the next step.
      var isInterstitial = false;
      var item;
      var nextIdx;
      if (
        interstitial &&
        !justPlayedInterstitial &&
        (Date.now() - lastInterstitialAt) >= interstitial.intervalMs
      ) {
        isInterstitial = true;
        item = interstitial.items[interstitialIdx % interstitial.items.length];
        interstitialIdx = (interstitialIdx + 1) % interstitial.items.length;
        nextIdx = idx; // resume the exact next client slide after this single ad
      } else {
        item = playlist[idx % playlist.length];
        nextIdx = (idx + 1) % playlist.length;
      }

      var durMs = Math.max(3, Number(item.duration_sec) || 10) * 1000;
      var isVideo = String(item.type || '').toUpperCase() === 'VIDEO';
      var advanced = false;

      function advance() {
        if (destroyed || pausedByTamper || advanced || seq !== playSeq) return;
        advanced = true;
        clearZoneTimers();
        if (isInterstitial) {
          // Restart the interval countdown only AFTER the single ad finishes,
          // and force the next slide to be from the client's playlist.
          lastInterstitialAt = Date.now();
          justPlayedInterstitial = true;
        } else {
          justPlayedInterstitial = false;
        }
        idx = nextIdx;
        playCurrent();
      }

      fetchMediaBlobUrl(item.url).then(function (src) {
        if (destroyed || pausedByTamper || seq !== playSeq) return;
        if (!src) {
          timer = setTimeout(advance, 1000);
          return;
        }

        if (isVideo) {
          imgEl.onerror = null;
          imgEl.classList.remove('active');
          var nextSlot = activeVidSlot === 0 ? 1 : 0;
          var oldVid = videos[activeVidSlot];
          var newVid = videos[nextSlot];

          newVid.onended = null;
          newVid.onerror = null;
          newVid.onloadedmetadata = null;

          if (newVid.getAttribute('src') !== src) {
            newVid.src = src;
          }
          try {
            if (newVid.readyState > 0) newVid.currentTime = 0;
          } catch (e) { }

          function armVideoWatchdog() {
            if (safetyTimer) { clearTimeout(safetyTimer); safetyTimer = null; }
            var waitMs = (isFinite(newVid.duration) && newVid.duration > 0)
              ? (Math.ceil(newVid.duration) + 5) * 1000
              : Math.max(durMs, 30000) + 15000;
            safetyTimer = setTimeout(function () {
              addLog('Timeout de video alcanzado, continuando rotación');
              advance();
            }, waitMs);
          }

          newVid.onloadedmetadata = armVideoWatchdog;
          newVid.onended = advance;
          newVid.onerror = function () {
            addLog('Error reproduciendo video, saltando ítem');
            clearZoneTimers();
            timer = setTimeout(advance, 1000);
          };

          armVideoWatchdog();

          var playPromise = newVid.play();
          if (playPromise && playPromise.catch) {
            playPromise.catch(function () {
              clearZoneTimers();
              timer = setTimeout(advance, durMs);
            });
          }

          newVid.classList.add('active');
          cleanupVideoNode(oldVid);
          activeVidSlot = nextSlot;
          preloadNextVideo(nextIdx, seq);
        } else {
          cleanupVideoNode(videos[0]);
          cleanupVideoNode(videos[1]);
          imgEl.onerror = function () {
            addLog('Error cargando imagen, saltando ítem');
            clearZoneTimers();
            timer = setTimeout(advance, 1500);
          };
          imgEl.src = src;
          imgEl.classList.add('active');
          preloadNextVideo(nextIdx, seq);
          timer = setTimeout(advance, durMs);
        }
      }).catch(function (err) {
        if (destroyed || pausedByTamper || seq !== playSeq) return;
        addLog('Error cargando medio: ' + (err && err.message ? err.message : 'desconocido'));
        clearZoneTimers();
        timer = setTimeout(advance, 1000);
      });
    }

    function setTamperPause(paused) {
      if (zoneDef.is_system_ad) return;
      pausedByTamper = paused;
      if (paused) {
        clearZoneTimers();
        cleanupVideoNode(videos[0]);
        cleanupVideoNode(videos[1]);
        imgEl.classList.remove('active');
        if (!el.querySelector('.tamper-banner')) {
          var b = document.createElement('div');
          b.className = 'tamper-banner';
          b.textContent = 'Reproducción pausada: la zona publicitaria del plan FREE fue alterada.';
          el.appendChild(b);
        }
      }
    }

    function destroy() {
      destroyed = true;
      playSeq++;
      clearZoneTimers();
      cleanupVideoNode(videos[0]);
      cleanupVideoNode(videos[1]);
      imgEl.onerror = null;
      if (el.parentNode) el.parentNode.removeChild(el);
    }

    return {
      el: el,
      isSystemAd: !!zoneDef.is_system_ad,
      start: playCurrent,
      updateGuide: guideUpdateFn,
      setTamperPause: setTamperPause,
      destroy: destroy
    };
  }

  /* -------------------- Ad Zone Protection (MutationObserver) -------------------- */
  function setupAdProtection(expectedAdCount) {
    if (state.adObserver) state.adObserver.disconnect();
    state.adTampered = false;
    if (expectedAdCount <= 0) return;

    function verifyAdsIntact() {
      if (state.adTampered || state.cloneBlocked) return;
      var adNodes = els.stage.querySelectorAll('[data-system-ad="true"]');
      var intact = adNodes.length >= expectedAdCount;
      if (intact) {
        for (var i = 0; i < adNodes.length; i++) {
          var cs = window.getComputedStyle(adNodes[i]);
          var rect = adNodes[i].getBoundingClientRect();
          if (
            cs.display === 'none' ||
            cs.visibility === 'hidden' ||
            parseFloat(cs.opacity || '1') < 0.8 ||
            rect.width < 20 ||
            rect.height < 20
          ) {
            intact = false;
            break;
          }
        }
      }
      if (!intact) {
        state.adTampered = true;
        addLog('ALERTA: Alteración detectada en zona publicitaria FREE');
        state.zoneControllers.forEach(function (c) { c.setTamperPause(true); });
      }
    }

    state.adObserver = new MutationObserver(verifyAdsIntact);
    state.adObserver.observe(els.stage, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'hidden', 'data-system-ad']
    });
  }

  /* -------------------- Render Config Seamlessly -------------------- */
  function renderProMarquee(marquee) {
    if (!els.proMarquee) return;
    var hasContent = marquee && (
      (marquee.text_content && String(marquee.text_content).trim() !== '') ||
      (Array.isArray(marquee.images) && marquee.images.length > 0)
    );
    if (!hasContent || state.planCode !== 'PRO' || state.tenantState !== 'ACTIVE') {
      els.proMarquee.classList.add('hidden');
      els.proMarquee.innerHTML = '';
      els.stage.classList.remove('has-pro-marquee');
      document.documentElement.style.removeProperty('--pro-marquee-h');
      return;
    }

    var heightPx = Math.max(36, Math.min(140, Number(marquee.height_px) || 56));
    var speedSec = Math.max(6, Math.min(120, Number(marquee.speed_sec) || 25));
    var bgColor = marquee.bg_color || '#090e1a';
    var textColor = marquee.text_color || '#f8fafc';
    var textStr = String(marquee.text_content || '').trim();
    var images = Array.isArray(marquee.images) ? marquee.images.filter(function (i) { return i && i.url; }) : [];

    document.documentElement.style.setProperty('--pro-marquee-h', heightPx + 'px');
    els.proMarquee.style.setProperty('--pro-marquee-h', heightPx + 'px');
    els.proMarquee.style.setProperty('--pro-marquee-speed', speedSec + 's');
    els.proMarquee.style.background = bgColor;
    els.proMarquee.style.color = textColor;

    function buildSegment() {
      var seg = document.createElement('div');
      seg.className = 'pro-marquee-segment';

      images.forEach(function (img) {
        var imgNode = document.createElement('img');
        imgNode.className = 'pro-marquee-img';
        imgNode.src = img.url;
        imgNode.alt = img.file_name || '';
        seg.appendChild(imgNode);
      });

      if (textStr) {
        var span = document.createElement('span');
        span.className = 'pro-marquee-text';
        span.textContent = textStr;
        seg.appendChild(span);
      }

      var sep = document.createElement('span');
      sep.className = 'pro-marquee-sep';
      sep.textContent = '•';
      seg.appendChild(sep);

      return seg;
    }

    var track = document.createElement('div');
    track.className = 'pro-marquee-track';

    // Measure a single segment first, then repeat enough copies per half so EACH half
    // exceeds 1.5x viewport width and track (width: max-content) loops seamlessly with zero gap.
    var probeSeg = buildSegment();
    track.style.animation = 'none';
    track.appendChild(probeSeg);
    els.proMarquee.innerHTML = '';
    els.proMarquee.appendChild(track);
    els.proMarquee.classList.remove('hidden');
    els.stage.classList.add('has-pro-marquee');

    var viewportW = Math.max(window.innerWidth || 1280, els.proMarquee.clientWidth || 1280);
    var segW = Math.max(40, Math.ceil(probeSeg.scrollWidth || probeSeg.getBoundingClientRect().width || 300));
    var copiesPerHalf = Math.min(30, Math.max(2, Math.ceil((viewportW * 1.5) / segW) + 1));

    var halfA = document.createElement('div');
    halfA.className = 'pro-marquee-half';
    halfA.appendChild(probeSeg);
    for (var c = 1; c < copiesPerHalf; c++) {
      halfA.appendChild(buildSegment());
    }
    var halfB = halfA.cloneNode(true);

    track.innerHTML = '';
    track.appendChild(halfA);
    track.appendChild(halfB);

    var halfW = Math.max(viewportW, copiesPerHalf * segW);
    var effectiveDuration = Math.max(4, Math.round((speedSec * (halfW / viewportW)) * 10) / 10);
    els.proMarquee.style.setProperty('--pro-marquee-speed', effectiveDuration + 's');
    track.style.animation = '';
  }

  function applyConfig(cfg) {
    state.config = cfg;
    state.publicCode = (cfg.screen && cfg.screen.public_code) || state.publicCode;
    state.planCode = (cfg.screen && cfg.screen.plan_code) || 'FREE';
    els.stage.dataset.plan = state.planCode;
    state.tenantState = (cfg.screen && cfg.screen.tenant_state) || 'ACTIVE';
    state.channel = (cfg.screen && cfg.screen.channel) || null;
    state.layoutVersion = (cfg.layout && cfg.layout.version) || 0;
    state.zonesSig = JSON.stringify({ zones: cfg.zones || [], pro_marquee: cfg.pro_marquee || null });

    kvSet('sc_last_config', JSON.stringify(cfg));
    kvSet('sc_public_code', state.publicCode);

    // Preload media in background BEFORE swapping DOM to prevent black screens
    preloadConfigMedia(cfg.zones).then(function () {
      if (state.cloneBlocked) return;
      stopAllPlayback();

      var frag = document.createDocumentFragment();
      var adCount = 0;
      var zones = cfg.zones || [];

      if (!zones.length) {
        var empty = document.createElement('div');
        empty.className = 'zone';
        empty.style.cssText = 'left:0;top:0;width:100%;height:100%';
        empty.innerHTML = '<div class="zone-placeholder"><h2>' + escapeHtml(state.publicCode) + '</h2><p>Pantalla vinculada. Asigna un layout desde el CMS.</p></div>';
        frag.appendChild(empty);
      } else {
        zones.forEach(function (z) {
          var ctrl = createZoneController(z);
          if (ctrl.isSystemAd) adCount++;
          state.zoneControllers.push(ctrl);
          frag.appendChild(ctrl.el);
        });
      }

      els.stage.innerHTML = '';
      els.stage.appendChild(frag);
      renderProMarquee(cfg.pro_marquee || null);
      state.zoneControllers.forEach(function (c) {
        c.start();
        if (c.updateGuide) c.updateGuide();
      });
      setupAdProtection(adCount);
      connectRealtime(cfg.pusher);
      addLog('Layout v' + state.layoutVersion + ' renderizado (' + zones.length + ' zonas)');
    });
  }

  function syncConfig(forceRender) {
    if (!state.token || state.cloneBlocked) return;

    fetch(API_BASE + '/tv/config', {
      headers: {
        'Authorization': 'Bearer ' + state.token,
        'X-Device-Fingerprint': state.fingerprint,
        'X-Player-Session': state.sessionId || ''
      }
    })
      .then(function (res) {
        if (res.status === 409) {
          return res.json().catch(function () { return {}; }).then(function (err) {
            addLog('Conflicto de sesión (' + (err.code || 409) + ')');
            triggerCloneBlock();
            return null;
          });
        }
        if (res.status === 401 || res.status === 403) {
          return res.json().catch(function () { return {}; }).then(function (err) {
            addLog('Sesión revocada (' + (err.code || res.status) + ')');
            hardResetDevice(false);
            return null;
          });
        }
        return res.json();
      })
      .then(function (cfg) {
        if (!cfg || cfg.error) return;
        state.disconnectSent = false;
        var newVer = (cfg.layout && cfg.layout.version) || 0;
        var newLayoutId = (cfg.layout && cfg.layout.id) || null;
        var oldLayoutId = (state.config && state.config.layout && state.config.layout.id) || null;
        var newPlan = (cfg.screen && cfg.screen.plan_code) || 'FREE';
        var newTenantState = (cfg.screen && cfg.screen.tenant_state) || 'ACTIVE';
        var newZonesSig = JSON.stringify({ zones: cfg.zones || [], pro_marquee: cfg.pro_marquee || null });

        if (
          forceRender ||
          !state.config ||
          newVer !== state.layoutVersion ||
          newLayoutId !== oldLayoutId ||
          newPlan !== state.planCode ||
          newTenantState !== state.tenantState ||
          newZonesSig !== state.zonesSig
        ) {
          applyConfig(cfg);
        }
      })
      .catch(function (err) {
        addLog('Modo offline (error red): ' + err.message);
        if (!state.config) {
          kvGet('sc_last_config').then(function (cached) {
            if (cached) {
              try { applyConfig(JSON.parse(cached)); } catch (e) { }
            }
          });
        }
      });
  }

  /* -------------------- Realtime (Pusher Presence + Fallback Polling) -------------------- */
  function disconnectRealtime() {
    if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
    if (state.pusher) {
      try { state.pusher.disconnect(); } catch (e) { }
      state.pusher = null;
    }
    state.socketStatus = 'disconnected';
  }

  function triggerCloneBlock() {
    if (state.cloneBlocked) return;
    state.cloneBlocked = true;
    addLog('CLONACIÓN DETECTADA: más de 1 miembro en canal de presencia');
    stopAllPlayback();
    disconnectRealtime();
    els.stage.classList.add('hidden');
    els.debugOverlay.classList.add('hidden');
    els.cloneModal.classList.remove('hidden');
    els.btnResetClone.focus();
  }

  function loadScript(src, cb) {
    if (window.Pusher) return cb();
    var s = document.createElement('script');
    s.src = src;
    s.async = true;
    s.onload = cb;
    s.onerror = function () { addLog('No se pudo cargar Pusher SDK; usando polling'); };
    document.head.appendChild(s);
  }

  function notifyDisconnect() {
    if (!state.token || !state.fingerprint || state.disconnectSent) return;
    state.disconnectSent = true;
    var url = API_BASE + '/tv/disconnect';
    var payload = JSON.stringify({
      token: state.token,
      device_fingerprint: state.fingerprint,
      session_id: state.sessionId || ''
    });
    try {
      if (navigator.sendBeacon) {
        var blob = new Blob([payload], { type: 'text/plain;charset=UTF-8' });
        if (navigator.sendBeacon(url, blob)) return;
      }
    } catch (e) { }
    try {
      fetch(url, {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: payload
      }).catch(function () { });
    } catch (e) { }
  }

  function connectRealtime(pusherCfg) {
    if (!state.pollTimer) {
      // Lightweight fallback heartbeat / config check (also updates last_seen_at)
      state.pollTimer = setInterval(function () { syncConfig(false); }, 10000);
    }

    if (!pusherCfg || !pusherCfg.enabled || !pusherCfg.key || !state.channel) {
      state.socketStatus = 'polling (Pusher no configurado)';
      return;
    }
    if (state.pusher) return;

    loadScript('https://js.pusher.com/8.2.0/pusher.min.js', function () {
      if (!window.Pusher || state.pusher) return;
      state.pusher = new window.Pusher(pusherCfg.key, {
        cluster: pusherCfg.cluster || 'us2',
        authEndpoint: API_BASE + '/pusher/auth',
        auth: {
          headers: {
            'Authorization': 'Bearer ' + state.token,
            'X-Device-Fingerprint': state.fingerprint
          }
        }
      });

      state.pusher.connection.bind('state_change', function (states) {
        state.socketStatus = states.current;
        addLog('Socket: ' + states.current);
      });

      var ch = state.pusher.subscribe(state.channel);
      ch.bind('pusher:subscription_succeeded', function (members) {
        state.socketStatus = 'connected (' + members.count + ')';
        if (members.count > 1) triggerCloneBlock();
      });
      ch.bind('pusher:member_added', function () {
        if (ch.members && ch.members.count > 1) triggerCloneBlock();
      });
      ch.bind('LAYOUT_UPDATED', function () {
        addLog('Evento LAYOUT_UPDATED recibido');
        syncConfig(true);
      });
      ch.bind('TENANT_SUSPENDED', function () {
        addLog('Evento TENANT_SUSPENDED recibido — deteniendo reproducción');
        syncConfig(true);
      });
      ch.bind('SCREEN_REVOKED', function () {
        addLog('Evento SCREEN_REVOKED recibido');
        hardResetDevice(false);
      });
    });
  }

  /* -------------------- Hidden Debug Mode (↑ ↑ ↓ ↓ Enter) -------------------- */
  function renderDebug() {
    els.dbgCode.textContent = state.publicCode;
    els.dbgNet.textContent = navigator.onLine ? 'Online' : 'Offline';
    els.dbgSocket.textContent = state.socketStatus;
    els.dbgLayout.textContent = 'v' + state.layoutVersion;
    els.dbgRes.textContent = window.innerWidth + ' x ' + window.innerHeight;
    els.dbgPlan.textContent = state.planCode;

    if (navigator.storage && navigator.storage.estimate) {
      navigator.storage.estimate().then(function (est) {
        var usedMb = ((est.usage || 0) / (1024 * 1024)).toFixed(2);
        els.dbgCache.textContent = usedMb + ' MB';
      }).catch(function () { els.dbgCache.textContent = 'N/D'; });
    } else {
      els.dbgCache.textContent = 'N/D';
    }

    els.dbgLogs.innerHTML = state.logs.map(function (l) {
      return '<li>' + escapeHtml(l) + '</li>';
    }).join('');
  }

  function toggleDebug(show) {
    els.debugOverlay.classList.toggle('hidden', !show);
    if (show) {
      renderDebug();
      els.dbgSync.focus();
    }
  }

  /* -------------------- Remote Control & Keyboard Navigation -------------------- */
  function bindEvents() {
    els.keypad.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-key]');
      if (btn) handleKeypadAction(btn.dataset.key);
    });

    els.btnResetClone.addEventListener('click', function () {
      hardResetDevice(true);
    });

    els.dbgSync.addEventListener('click', function () {
      addLog('Sincronización forzada desde Debug');
      syncConfig(true);
    });
    if (els.dbgFullscreen) {
      els.dbgFullscreen.addEventListener('click', function () {
        toggleFullscreen();
      });
    }
    els.dbgClear.addEventListener('click', function () {
      clearMediaCache().then(function () { renderDebug(); });
    });
    els.dbgClose.addEventListener('click', function () {
      toggleDebug(false);
    });

    if (els.btnFullscreen) {
      els.btnFullscreen.addEventListener('click', function () {
        toggleFullscreen();
      });
    }

    document.addEventListener('fullscreenchange', function () {
      updateFullscreenUi();
      refreshLayoutGuides();
    });
    document.addEventListener('webkitfullscreenchange', function () {
      updateFullscreenUi();
      refreshLayoutGuides();
    });
    window.addEventListener('resize', refreshLayoutGuides);

    document.addEventListener('keydown', function (e) {
      // Secret debug sequence: ArrowUp, ArrowUp, ArrowDown, ArrowDown, Enter
      state.keySeq.push(e.key);
      if (state.keySeq.length > DEBUG_SEQ.length) state.keySeq.shift();
      if (state.keySeq.join(',') === DEBUG_SEQ.join(',')) {
        state.keySeq = [];
        toggleDebug(els.debugOverlay.classList.contains('hidden'));
        return;
      }

      if (!els.debugOverlay.classList.contains('hidden')) {
        if (isRemoteBackKey(e, true)) {
          e.preventDefault();
          toggleDebug(false);
          return;
        }
        var dbgBtns = [els.dbgSync, els.dbgFullscreen, els.dbgClear, els.dbgClose].filter(Boolean);
        var dIdx = dbgBtns.indexOf(document.activeElement);
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
          dbgBtns[(dIdx + 1) % dbgBtns.length].focus();
        } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
          dbgBtns[(dIdx + dbgBtns.length - 1) % dbgBtns.length].focus();
        }
        return;
      }

      if (isFullscreenActive() && isRemoteBackKey(e, els.pairing.classList.contains('hidden'))) {
        e.preventDefault();
        exitFullscreenMode();
        return;
      }

      if (e.key === 'f' || e.key === 'F') {
        toggleFullscreen();
        return;
      }

      if (!els.pairing.classList.contains('hidden')) {
        if (/^\d$/.test(e.key)) {
          handleKeypadAction(e.key);
        } else if (e.key === 'Backspace') {
          handleKeypadAction('CLR');
        } else if (e.key === 'Enter' && document.activeElement.tagName !== 'BUTTON') {
          handleKeypadAction('OK');
        } else if (/^Arrow/.test(e.key)) {
          var btns = Array.prototype.slice.call(els.keypad.querySelectorAll('button'));
          var cur = btns.indexOf(document.activeElement);
          if (cur === -1) { btns[0].focus(); return; }
          var next = cur;
          if (e.key === 'ArrowRight') next = (cur + 1) % btns.length;
          if (e.key === 'ArrowLeft') next = (cur + btns.length - 1) % btns.length;
          if (e.key === 'ArrowDown') next = (cur + 3) % btns.length;
          if (e.key === 'ArrowUp') next = (cur + btns.length - 3) % btns.length;
          btns[next].focus();
        }
      }
    });

    window.addEventListener('online', function () {
      addLog('Conexión restablecida');
      state.disconnectSent = false;
      syncConfig(false);
    });
    window.addEventListener('offline', function () {
      addLog('Sin conexión a internet (modo caché)');
    });
    window.addEventListener('pagehide', notifyDisconnect);
    window.addEventListener('beforeunload', notifyDisconnect);
    window.addEventListener('pageshow', function (ev) {
      if (ev.persisted && state.token) {
        state.disconnectSent = false;
        syncConfig(false);
      }
    });
  }

  function refreshLayoutGuides() {
    state.zoneControllers.forEach(function (c) {
      if (c.updateGuide) c.updateGuide();
    });
  }

  /* -------------------- Fullscreen Controls -------------------- */
  function isFullscreenActive() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement);
  }

  function isFullscreenSupported() {
    var root = document.documentElement;
    return !!(root && (root.requestFullscreen || root.webkitRequestFullscreen));
  }

  function isRemoteBackKey(e, allowBackspace) {
    var key = e.key || '';
    var code = e.keyCode || e.which || 0;
    if (key === 'Escape' || key === 'GoBack' || key === 'BrowserBack' || key === 'XF86Back') {
      return true;
    }
    // Samsung Tizen Return (10009), LG webOS Back (461)
    if (code === 10009 || code === 461) {
      return true;
    }
    if (allowBackspace && key === 'Backspace') {
      return true;
    }
    return false;
  }

  function updateFullscreenUi() {
    var active = isFullscreenActive();
    document.body.classList.toggle('is-fullscreen', active);

    if (els.btnFullscreen) {
      if (!isFullscreenSupported() || active) {
        els.btnFullscreen.classList.add('hidden');
      } else {
        els.btnFullscreen.classList.remove('hidden');
      }
    }

    if (els.dbgFullscreen) {
      els.dbgFullscreen.textContent = active ? 'Salir de pantalla completa' : 'Pantalla completa';
    }
  }

  function exitFullscreenMode() {
    if (!isFullscreenActive()) return;
    try {
      var exitFn = document.exitFullscreen || document.webkitExitFullscreen;
      if (exitFn) {
        var pExit = exitFn.call(document);
        if (pExit && pExit.catch) pExit.catch(function () { });
      }
    } catch (e) {
      addLog('Error al salir de pantalla completa: ' + e.message);
    }
  }

  function toggleFullscreen() {
    if (!isFullscreenSupported()) return;
    if (isFullscreenActive()) {
      exitFullscreenMode();
      return;
    }
    try {
      var root = document.documentElement;
      var reqFn = root.requestFullscreen || root.webkitRequestFullscreen;
      if (reqFn) {
        var pReq = reqFn.call(root);
        if (pReq && pReq.catch) {
          pReq.catch(function (err) {
            addLog('No se pudo activar pantalla completa: ' + (err && err.message ? err.message : 'bloqueado'));
          });
        }
      }
    } catch (e) {
      addLog('Error pantalla completa: ' + e.message);
    }
  }

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }

  /* -------------------- Same-Browser Duplicate Tab Guard -------------------- */
  function setupCloneBroadcastGuard() {
    if (!('BroadcastChannel' in window)) return;
    try {
      state.cloneChannel = new BroadcastChannel('sc_player_clone_guard');
      state.cloneChannel.onmessage = function (ev) {
        var msg = ev && ev.data;
        if (!msg || msg.sessionId === state.sessionId) return;
        if (msg.type === 'CLAIM' && state.token && state.publicCode && msg.publicCode === state.publicCode && !state.cloneBlocked) {
          state.cloneChannel.postMessage({
            type: 'CONFLICT',
            publicCode: state.publicCode,
            sessionId: state.sessionId,
            targetSessionId: msg.sessionId
          });
        } else if (msg.type === 'CONFLICT' && msg.targetSessionId === state.sessionId) {
          triggerCloneBlock();
        }
      };
    } catch (e) { }
  }

  function announceScreenClaim() {
    if (state.cloneChannel && state.publicCode && state.publicCode !== 'SCR-????') {
      try {
        state.cloneChannel.postMessage({
          type: 'CLAIM',
          publicCode: state.publicCode,
          sessionId: state.sessionId
        });
      } catch (e) { }
    }
  }

  /* -------------------- Auto-Reconnect -------------------- */
  function tryAutoReconnect() {
    if (!state.fingerprint) return Promise.resolve(false);
    return fetch(API_BASE + '/tv/reconnect', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Device-Fingerprint': state.fingerprint,
        'X-Player-Session': state.sessionId || ''
      },
      body: JSON.stringify({
        device_fingerprint: state.fingerprint
      })
    })
      .then(function (res) {
        if (res.status === 409) {
          // Screen with this hardware fingerprint is already active in another window;
          // assign a fresh unique fingerprint so this window can pair a different TV cleanly.
          var freshFp = 'tv-' + simpleHash(state.fingerprint + '|' + randomSalt()) + '-' + randomSalt().slice(0, 16);
          state.fingerprint = freshFp;
          return kvSet('sc_fp', freshFp).then(function () {
            addLog('Otra pantalla ya está activa en este equipo; generando identidad única para nueva vinculación');
            return null;
          });
        }
        if (!res.ok) return null;
        return res.json();
      })
      .then(function (data) {
        if (!data || !data.token) return false;
        state.token = data.token;
        state.publicCode = (data.screen && data.screen.public_code) || state.publicCode;
        state.disconnectSent = false;
        return Promise.all([
          kvSet('sc_token', state.token),
          kvSet('sc_public_code', state.publicCode)
        ]).then(function () {
          addLog('Reconexión automática exitosa (' + state.publicCode + ')');
          announceScreenClaim();
          els.pairing.classList.add('hidden');
          els.stage.classList.remove('hidden');
          syncConfig(true);
          return true;
        });
      })
      .catch(function () {
        return false;
      });
  }

  /* -------------------- Boot -------------------- */
  function init() {
    state.sessionId = 'ses-' + randomSalt().slice(0, 20);
    setupCloneBroadcastGuard();
    bindEvents();
    updateFullscreenUi();
    getOrCreateFingerprint().then(function (fp) {
      state.fingerprint = fp;
      return Promise.all([kvGet('sc_token'), kvGet('sc_public_code')]);
    }).then(function (vals) {
      state.token = vals[0];
      if (vals[1]) state.publicCode = vals[1];
      if (state.token) {
        addLog('Iniciando reproductor (' + state.publicCode + ')');
        announceScreenClaim();
        els.stage.classList.remove('hidden');
        syncConfig(true);
        return;
      }
      return tryAutoReconnect().then(function (reconnected) {
        if (!reconnected) {
          addLog('Dispositivo sin vincular');
          showPairingScreen();
        }
      });
    });
  }

  init();
})();
