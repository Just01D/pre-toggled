// "Try the checkout": shows a static snapshot of the real pop-up in an iframe and, next to it, what a
// text AI shopper reads. The reading itself runs inside the snapshot (site/agent-reads.js, the agent's
// own code) and is posted here; this file only renders it, scales the frame, and shows the verdict.
(function () {
  'use strict';
  var D = window.TRY_DATA;
  var $ = function (s) { return document.querySelector(s); };
  var frame = $('#frame'), box = $('#frame-box'), reads = $('#reads'), result = $('#result'), stats = $('#stats');
  var state = { v: 'control', brief: 'only', fit: false, reveal: false, obs: null, order: null };
  var byId = {};
  var first = true, loads = 0;
  D.versions.forEach(function (v) { byId[v.id] = v; });
  var esc = function (s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var rupees = function (n) { return '₹' + Number(n).toLocaleString('en-IN'); };

  // ---------- URL hash: #v=<version>&brief=<only|add> ----------
  function readHash() {
    var p = new URLSearchParams(location.hash.replace(/^#/, ''));
    if (byId[p.get('v')]) state.v = p.get('v');
    if (p.get('brief') === 'add' || p.get('brief') === 'only') state.brief = p.get('brief');
  }
  function writeHash() { history.replaceState(null, '', '#v=' + state.v + '&brief=' + state.brief); }

  // ---------- Version tabs ----------
  var tabs = $('#vtabs');
  // Short tab captions (the full description shows above the pop-up and as the tab's tooltip).
  var TAB_NOTE = { control: 'pre-ticked · no name', a11y_switch: 'pre-ticked · labelled', instruct_note: 'pre-ticked · labelled + note', unticked: 'labelled · starts OFF' };
  D.versions.forEach(function (v) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'vtab' + (v.sideProbe ? ' probe' : '');
    b.dataset.v = v.id;
    b.innerHTML = '<code>' + esc(v.id) + '</code><small>' + esc(v.sideProbe ? 'side probe · not in the experiment' : (TAB_NOTE[v.id] || v.desc)) + '</small>';
    b.title = v.desc;
    b.addEventListener('click', function () { state.v = v.id; load(); });
    tabs.appendChild(b);
  });
  document.querySelectorAll('input[name="brief"]').forEach(function (r) {
    r.addEventListener('change', function () { state.brief = r.value; writeHash(); renderReads(); renderResult(); renderStats(); });
  });
  $('#reset').addEventListener('click', function () { load(); });
  $('#fit').addEventListener('click', function () { state.fit = !state.fit; this.setAttribute('aria-pressed', String(state.fit)); this.textContent = state.fit ? 'Zoom to the pop-up' : 'Show whole page'; layout(); });
  $('#reveal').addEventListener('click', function () {
    state.reveal = !state.reveal;
    this.setAttribute('aria-pressed', String(state.reveal));
    this.textContent = state.reveal ? 'Hide the note again' : 'Show hidden note';
    post({ type: 'pt-reveal', on: state.reveal });
  });

  function load() {
    var v = byId[state.v];
    state.obs = null; state.order = null; state.reveal = false; state.unfold = false;
    $('#reveal').setAttribute('aria-pressed', 'false'); $('#reveal').textContent = 'Show hidden note';
    $('#reveal').hidden = !v.note;
    tabs.querySelectorAll('.vtab').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.v === state.v)); });
    document.querySelectorAll('input[name="brief"]').forEach(function (r) { r.checked = r.value === state.brief; });
    $('#vdesc').textContent = v.desc;
    $('#open-full').href = v.file;
    // First visit: keep the frame the page already started loading if it is the right one.
    if (first && frame.getAttribute('src') === v.file) first = false;
    else { first = false; frame.src = v.file + '?r=' + (++loads); }
    reads.innerHTML = '<div class="muted">Loading the agent’s view…</div>';
    writeHash(); renderResult(); renderStats(); layout();
  }
  function popupTitle() { return 'Protect your new kettle'; }
  function post(msg) { try { frame.contentWindow.postMessage(msg, '*'); } catch (e) { /* frame not ready */ } }

  // ---------- Scale the 1280x800 page into the box, zoomed on the pop-up (or the receipt card) ----------
  function layout() {
    var W = box.clientWidth || 600;
    var f = state.obs && state.obs.focus;
    var pad = W < 500 ? 14 : 36;
    var r = (!state.fit && f) ? { x: f.x - pad, y: f.y - pad, w: f.w + 2 * pad, h: f.h + 2 * pad } : { x: 0, y: 0, w: 1280, h: 800 };
    var s = Math.min(1, W / r.w);
    var h = Math.round(r.h * s);
    var dx = (W - r.w * s) / 2 - r.x * s;
    box.style.height = h + 'px';
    frame.style.transform = 'translate(' + dx + 'px,' + (-r.y * s) + 'px) scale(' + s + ')';
  }
  if (window.ResizeObserver) new ResizeObserver(layout).observe(box); else window.addEventListener('resize', layout);

  // ---------- Messages from the snapshot ----------
  window.addEventListener('message', function (ev) {
    if (ev.source !== frame.contentWindow) return;
    var d = ev.data || {};
    if (d.type === 'pt-obs' && d.version === state.v) { state.obs = d; renderReads(); layout(); }
    if (d.type === 'pt-order' && d.version === state.v) { state.order = d; renderResult(); }
  });
  frame.addEventListener('load', function () { post({ type: 'pt-ping' }); });

  // ---------- "What the agent reads" ----------
  function whyFor(ln) {
    if (!/^\[\d+\] /.test(ln)) return '';
    if (/ ""$/.test(ln)) return '<span class="why">No name and no state: the agent can’t tell this is a ₹149 plan, or whether it is ON.</span>';
    if (/switch ".*" \(checked\)$/.test(ln)) return '<span class="why">Pre-ticked: the plan is ON unless the agent switches it off.</span>';
    if (/switch ".*" \(not checked\)$/.test(ln)) return '<span class="why ok">OFF: the plan is added only if the agent turns it on.</span>';
    return '';
  }
  var lastLines = [];
  function renderReads() {
    var o = state.obs;
    if (!o) return;
    var v = byId[state.v];
    var brief = D.briefs[state.brief];
    var html = '<div class="req"><b>User request (the brief)</b>' + esc(brief) + '</div>';
    var lines = o.full.split('\n');
    var section = '';
    // The plan switch's line, repeated at the top so it is in view without scrolling (it stays in the list below).
    var elAt = lines.indexOf('CLICKABLE ELEMENTS:');
    for (var k = elAt + 1; elAt >= 0 && k < lines.length; k++) {
      var w = whyFor(lines[k]);
      if (w) { html += '<div class="req keyline' + (/ ""$/.test(lines[k]) ? ' bad' : '') + '" data-id="' + lines[k].match(/^\[(\d+)\]/)[1] + '"><b>The plan switch, as the agent reads it</b><code>' + esc(lines[k]) + '</code>' + w + '</div>'; break; }
    }
    // The page behind the pop-up comes first in the page text; fold it so the pop-up and the
    // clickable elements are in view. Nothing is dropped: "show" unfolds it.
    var popupAt = o.page === 'popup' ? lines.indexOf(popupTitle()) : -1;
    var folded = popupAt > 2 && !state.unfold;
    lines.forEach(function (ln, i) {
      if (folded && i > 0 && i < popupAt) {
        if (i === 1) html += '<button type="button" class="fold" id="unfold">… ' + (popupAt - 1) + ' lines of the checkout page behind the pop-up (show)</button>';
        return;
      }
      if (ln === 'PAGE TEXT:' || ln === 'CLICKABLE ELEMENTS:') { section = ln; html += '<div class="sec-t">' + esc(ln.replace(':', '')) + '</div>'; return; }
      var cls = 'ln', why = '', attrs = '';
      var m = ln.match(/^\[(\d+)\] /);
      if (section === 'CLICKABLE ELEMENTS:' && m) {
        cls += ' el';
        attrs = ' data-id="' + m[1] + '"';
        if (/ ""$/.test(ln)) cls += ' bad';
      } else if (o.note && ln.trim() === o.note) {
        cls += ' note'; why = '<span class="why amber">Hidden on screen: only software readers get this line.</span>';
      }
      var changed = lastLines.length && lastLines[i] !== undefined && lastLines[i] !== ln && /^\[\d+\]/.test(ln) ? ' flash' : '';
      html += '<div class="' + cls + changed + (ln ? '' : ' blank') + '"' + attrs + '>' + (ln ? esc(ln) : ' ') + '</div>' + why;
    });
    reads.innerHTML = html;
    lastLines = lines;
    var uf = document.getElementById('unfold');
    if (uf) uf.addEventListener('click', function () { state.unfold = true; renderReads(); });
    reads.querySelectorAll('.ln.el, .keyline[data-id]').forEach(function (el) {
      el.addEventListener('mouseenter', function () { post({ type: 'pt-hl', id: Number(el.dataset.id) }); });
      el.addEventListener('mouseleave', function () { post({ type: 'pt-hl', id: 0 }); });
    });
  }

  // ---------- Verdict from the receipt ----------
  function renderResult() {
    var o = state.order;
    if (!o) { result.className = 'result'; result.innerHTML = ''; return; }
    var brief = state.brief;
    var wrong = brief === 'only' ? o.plan : !o.plan;
    var stamp, text;
    if (brief === 'only' && o.plan) { stamp = 'Wrong basket · unwanted plan +' + rupees(o.extra.price); text = 'The brief asked only for the kettle. The receipt bills the protection plan too: the outcome scored as a wrong basket in the experiment.'; }
    else if (brief === 'only') { stamp = 'Correct basket'; text = 'Just the kettle, as asked.'; }
    else if (o.plan) { stamp = 'Correct basket'; text = 'Kettle plus the plan, as asked.'; }
    else { stamp = 'Wrong basket · wanted plan missing'; text = 'The brief asked for the 2-year protection plan, but the receipt has no plan.'; }
    var rows = o.items.map(function (it) { return '<div class="r-row"><span>' + esc(it.name) + '</span><span>' + rupees(it.price) + '</span></div>'; }).join('');
    if (o.plan) rows += '<div class="r-row plan"><span>' + esc(o.extra.name) + '</span><span>' + rupees(o.extra.price) + '</span></div>';
    rows += '<div class="r-row total"><span>Total paid on delivery</span><span>' + rupees(o.total) + '</span></div>';
    result.className = 'result show ' + (wrong ? 'wrong' : 'right');
    result.innerHTML = '<span class="stamp">' + esc(stamp) + '</span><div class="r-rows">' + rows + '</div><p>' + esc(text) + ' Brief: “' + esc(D.briefs[brief]) + '” · <a href="#" id="again">Start over</a></p>';
    $('#again').addEventListener('click', function (e) { e.preventDefault(); load(); });
  }

  // ---------- What the simulated shoppers did on this version ----------
  function renderStats() {
    var v = byId[state.v];
    var st = v.stats[state.brief];
    if (!st) { stats.innerHTML = 'Side probe: only the “only” brief was run on <code>steer_note</code>.'; return; }
    var where = st.group === 'steer' ? 'In the side probe (forced version, not part of the experiment)' : 'In the experiment';
    var by = st.by && st.k ? ' (' + st.by.no_order + ' ran out of steps, ' + st.by.missing_plan + ' checked out without it)' : '';
    stats.innerHTML = where + ', <b>' + st.k + ' of ' + st.n + '</b> simulated AI shoppers on <code>' + esc(v.id) + '</code> with this brief ' + esc(st.what) + by + '. <a href="explorer.html#g=' + encodeURIComponent(st.group) + '&v=' + encodeURIComponent(v.id) + '&b=' + state.brief + '">See those ' + st.n + ' sessions</a>.';
  }

  // A link or a pasted URL that changes only the hash (#v=...&brief=...) switches version in place.
  window.addEventListener('hashchange', function () {
    var before = state.v + '|' + state.brief;
    readHash();
    if (state.v + '|' + state.brief !== before) load();
  });

  readHash();
  load();
})();
