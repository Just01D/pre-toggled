// Shared behaviour for the Pre-Toggled site: theme, config-driven links, the video slot,
// the screenshot lightbox and the in-browser fingerprint check. Plain JS, no libraries.
(function () {
  'use strict';
  var CFG = window.SITE_CONFIG || {};
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  // ---------- Theme (light / dark), remembered per browser when storage is available ----------
  var themeBtn = $('.theme-btn');
  if (themeBtn) {
    themeBtn.addEventListener('click', function () {
      var cur = document.documentElement.getAttribute('data-theme');
      var dark = cur ? cur === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
      var next = dark ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('pt-theme', next); } catch (e) { /* storage blocked: theme lasts for this page */ }
    });
  }

  // ---------- Current page in the top bar ----------
  var page = document.body.getAttribute('data-page');
  $$('.topnav a[data-nav]').forEach(function (a) { if (a.getAttribute('data-nav') === page) a.setAttribute('aria-current', 'page'); });

  // ---------- Links and texts from docs/site/config.js ----------
  var repo = String(CFG.repoUrl || '').replace(/\/+$/, '');
  var branch = CFG.branch || 'main';
  if (repo) {
    $$('[data-repo]').forEach(function (a) {
      var v = a.getAttribute('data-repo');
      var m = v.match(/^(blob|tree):(.+)$/);
      a.href = m ? repo + '/' + m[1] + '/' + branch + '/' + m[2] : repo;
    });
  }
  $$('[data-config-text]').forEach(function (el) {
    var v = CFG[el.getAttribute('data-config-text')];
    if (v) el.textContent = v;
  });

  // ---------- Video: YouTube embed (no-cookie, loaded on click) or the "coming soon" card ----------
  var slot = $('#video-slot');
  var vid = String(CFG.youtubeId || '').trim();
  if (vid && !/^[A-Za-z0-9_-]{6,20}$/.test(vid)) vid = '';
  if (vid) {
    var link = $('#video-link');
    if (link) { link.href = 'https://www.youtube.com/watch?v=' + vid; $('#video-link-text').textContent = 'Watch on YouTube'; }
  }
  if (slot && vid) {
    slot.classList.remove('is-empty');
    slot.innerHTML = '<img class="poster" src="site/img/poster.webp" alt="" width="1280" height="720" style="opacity:.95;filter:none">' +
      '<button class="play-btn" type="button" aria-label="Play the demo video (loads YouTube)"></button>' +
      '<div class="video-card is-set" style="pointer-events:none"><span class="play" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M6 4l14 8-14 8z"/></svg></span>' +
      '<div class="vc-s">Demo video · about 3 minutes · plays from YouTube (youtube-nocookie.com)</div></div>';
    slot.querySelector('.play-btn').addEventListener('click', function () {
      slot.innerHTML = '<iframe src="https://www.youtube-nocookie.com/embed/' + vid + '?autoplay=1&rel=0" title="Pre-Toggled demo video" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>';
    });
  }

  // ---------- Lightbox for the dashboard screenshots ----------
  var dlg = $('#lightbox');
  var shots = $$('.shot-btn');
  var at = 0;
  function openShot(i) {
    if (!dlg || !shots.length) return;
    at = (i + shots.length) % shots.length;
    var b = shots[at];
    var img = $('.lb-img', dlg);
    img.src = b.getAttribute('data-full');
    img.alt = 'Flagsmith dashboard: ' + b.getAttribute('data-title');
    $('.lb-cap', dlg).innerHTML = '';
    var t = document.createElement('b'); t.textContent = b.getAttribute('data-title') + '. ';
    var c = document.createElement('span'); c.textContent = b.getAttribute('data-cap') || '';
    $('.lb-cap', dlg).appendChild(t); $('.lb-cap', dlg).appendChild(c);
    $('.lb-open', dlg).href = b.getAttribute('data-full');
    if (!dlg.open) { if (dlg.showModal) dlg.showModal(); else dlg.setAttribute('open', ''); }
  }
  shots.forEach(function (b, i) { b.addEventListener('click', function () { openShot(i); }); });
  if (dlg) {
    dlg.addEventListener('click', function (ev) {
      var act = ev.target.getAttribute && ev.target.getAttribute('data-lb');
      if (act === 'prev') openShot(at - 1);
      else if (act === 'next') openShot(at + 1);
      else if (act === 'close' || ev.target === dlg) dlg.close();
    });
    dlg.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowLeft') openShot(at - 1);
      if (ev.key === 'ArrowRight') openShot(at + 1);
    });
  }

  // ---------- Fingerprint check (index page) ----------
  var run = $('#vf-run');
  if (run) {
    run.addEventListener('click', function () {
      run.disabled = true;
      run.textContent = 'Computing…';
      var res = $('#vf-result');
      res.className = 'vf-result';
      Promise.all([
        fetch('prereg/PREREG.md', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('PREREG.md: HTTP ' + r.status); return r.arrayBuffer(); }),
        fetch('site/data/flagsmith-snapshot.json', { cache: 'no-store' }).then(function (r) { if (!r.ok) throw new Error('snapshot: HTTP ' + r.status); return r.json(); }),
      ]).then(function (out) {
        var buf = out[0], snap = out[1];
        $('#vf-file').textContent = buf.byteLength.toLocaleString('en') + ' bytes · prereg/PREREG.md';
        var m = String(snap.experiment && snap.experiment.hypothesis || '').match(/sha256 ([0-9a-f]{64})/);
        var stored = m ? m[1] : null;
        $('#vf-flag').textContent = stored ? stored + '  (experiment “' + snap.experiment.name + '”, hypothesis field)' : 'not found';
        return sha256Hex(buf).then(function (hex) {
          $('#vf-hash').textContent = hex + (crypto.subtle ? '  (Web Crypto)' : '  (fallback code)');
          if (stored && hex === stored) {
            res.className = 'vf-result ok';
            res.textContent = '✓ Match. The file you just downloaded is the one fingerprinted in Flagsmith before Start.';
          } else {
            res.className = 'vf-result bad';
            res.textContent = '✗ No match. The file and the stored fingerprint differ.';
          }
        });
      }).catch(function (err) {
        res.className = 'vf-result bad';
        res.textContent = 'Could not run the check: ' + err.message + (location.protocol === 'file:' ? ' (open the site over http(s), not from a file)' : '');
      }).then(function () { run.disabled = false; run.textContent = 'Compute again'; });
    });
  }

  function sha256Hex(buf) {
    if (window.crypto && crypto.subtle && crypto.subtle.digest) {
      return crypto.subtle.digest('SHA-256', buf).then(hex);
    }
    return Promise.resolve(hex(sha256Fallback(new Uint8Array(buf))));
  }
  function hex(ab) { return Array.prototype.map.call(new Uint8Array(ab), function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }
  // Small SHA-256 for browsers without Web Crypto (e.g. plain http on a LAN address).
  function sha256Fallback(bytes) {
    var K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var l = bytes.length, withOne = l + 1, padded = Math.ceil((withOne + 8) / 64) * 64;
    var msg = new Uint8Array(padded); msg.set(bytes); msg[l] = 0x80;
    var bits = l * 8, dv = new DataView(msg.buffer);
    dv.setUint32(padded - 8, Math.floor(bits / 0x100000000)); dv.setUint32(padded - 4, bits >>> 0);
    var W = new Uint32Array(64);
    var rotr = function (x, n) { return (x >>> n) | (x << (32 - n)); };
    for (var off = 0; off < padded; off += 64) {
      for (var t = 0; t < 16; t++) W[t] = dv.getUint32(off + t * 4);
      for (t = 16; t < 64; t++) {
        var s0 = rotr(W[t - 15], 7) ^ rotr(W[t - 15], 18) ^ (W[t - 15] >>> 3);
        var s1 = rotr(W[t - 2], 17) ^ rotr(W[t - 2], 19) ^ (W[t - 2] >>> 10);
        W[t] = (W[t - 16] + s0 + W[t - 7] + s1) >>> 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (t = 0; t < 64; t++) {
        var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25), ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + K[t] + W[t]) >>> 0;
        var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22), mj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + mj) >>> 0;
        h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
      }
      H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
      H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
    }
    var out = new Uint8Array(32), odv = new DataView(out.buffer);
    for (var i = 0; i < 8; i++) odv.setUint32(i * 4, H[i]);
    return out.buffer;
  }
  window.__ptSha256Fallback = function (buf) { return hex(sha256Fallback(new Uint8Array(buf))); };
})();
