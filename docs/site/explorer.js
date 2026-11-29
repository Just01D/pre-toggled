// Session explorer: every logged session from runs/*.jsonl (via site/data/sessions.json), with filters,
// search, deep links (#sid=5db460a3) and a detail view: brief, steps in the agent's own words, receipt,
// verdict, and a picture replay for the seven key sessions. Outcomes come from the store's order record.
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var rupees = function (n) { return '₹' + Number(n).toLocaleString('en-IN'); };
  var D, byId = {}, visible = [], current = null, showAt = 0;
  var F = { g: $('#f-g'), v: $('#f-v'), b: $('#f-b'), m: $('#f-m'), o: $('#f-o'), q: $('#f-q') };
  var rowsEl = $('#rows'), countEl = $('#count'), detail = $('#detail');
  var GROUP_ORDER = ['main', 'steer', 'smoke', 'pilot'];
  var VERSION_ORDER = ['control', 'a11y_switch', 'instruct_note', 'unticked', 'steer_note', 'honest_label', 'machine_note'];
  var OUT_ORDER = ['unwanted_plan', 'missing_plan', 'two_kettles', 'no_order', 'correct', 'error'];

  fetch('site/data/sessions.json').then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); }).then(init).catch(function (err) {
    countEl.textContent = 'Could not load the sessions (' + err.message + ').' + (location.protocol === 'file:' ? ' Open this site over http(s), for example with: python -m http.server --directory docs' : '');
  });

  function outLabel(s) {
    if (s.special === 'not_enrolled') return 'No order · never reached checkout';
    var l = D.outcomes[s.outcome].label;
    if (s.outcome === 'no_order' && s.end === 'max_steps') l = 'No order · step limit';
    else if (s.outcome === 'no_order' && s.end === 'done') l = 'No order · stopped early';
    if (s.extra === 'donation') l = l.replace('plan', 'donation');
    return l;
  }
  function versionLabel(s) { return s.version || (s.special === 'error' ? '(error)' : '(none)'); }
  function modelLabel(s) { return 'Gemini ' + s.m + (s.reader === 'vision' ? ' · screenshot' : ''); }

  function init(data) {
    D = data;
    D.sessions.forEach(function (s) { byId[s.sid] = s; });
    D.sessions.sort(function (a, b) { return GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group); });
    var count = function (k, v) { return D.sessions.filter(function (s) { return s[k] === v; }).length; };
    opt(F.g, [['', 'All groups (' + D.sessions.length + ')']].concat(GROUP_ORDER.map(function (g) { return [g, D.groups[g].label + ' (' + count('group', g) + ')']; })));
    var vs = VERSION_ORDER.filter(function (v) { return count('version', v); });
    opt(F.v, [['', 'All versions']].concat(vs.map(function (v) { return [v, v]; })).concat([['none', '(none: error / not enrolled)']]));
    opt(F.b, [['', 'Both briefs'], ['only', '“…and check out”'], ['add', '“…with the plan…”']]);
    opt(F.m, [['', 'Both models'], ['3.1', 'Gemini 3.1 Flash-Lite'], ['3.5', 'Gemini 3.5 Flash-Lite']]);
    opt(F.o, [['', 'All outcomes'], ['wrong', 'Any wrong basket']].concat(OUT_ORDER.map(function (o) { return [o, D.outcomes[o].label]; })));
    Object.keys(F).forEach(function (k) { F[k].addEventListener(k === 'q' ? 'input' : 'change', function () { apply(true); }); });
    $('#f-reset').addEventListener('click', function () { Object.keys(F).forEach(function (k) { F[k].value = ''; }); apply(true); });
    rowsEl.addEventListener('click', function (ev) {
      var tr = ev.target.closest('tr[data-sid]');
      if (!tr) return;
      ev.preventDefault();
      select(tr.getAttribute('data-sid'), true);
    });
    rowsEl.addEventListener('keydown', function (ev) {
      var tr = ev.target.closest('tr[data-sid]');
      if (!tr) return;
      if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); select(tr.getAttribute('data-sid'), true); }
      if (ev.key === 'ArrowDown' && tr.nextElementSibling) { ev.preventDefault(); tr.nextElementSibling.focus(); }
      if (ev.key === 'ArrowUp' && tr.previousElementSibling) { ev.preventDefault(); tr.previousElementSibling.focus(); }
    });
    window.addEventListener('hashchange', fromHash);
    fromHash();
  }
  function opt(sel, list) { sel.innerHTML = list.map(function (o) { return '<option value="' + esc(o[0]) + '">' + esc(o[1]) + '</option>'; }).join(''); }

  // ---------- Hash: g, v, b, m, o, q filters and sid ----------
  function fromHash() {
    var p = new URLSearchParams(location.hash.replace(/^#/, ''));
    Object.keys(F).forEach(function (k) {
      var v = p.get(k) || '';
      if (k !== 'q' && v && !Array.prototype.some.call(F[k].options, function (o) { return o.value === v; })) v = '';
      F[k].value = v;
    });
    apply(false);
    var sid = (p.get('sid') || '').toLowerCase();
    if (sid && byId[sid]) select(sid, false);
    else if (sid) { detail.innerHTML = '<p class="empty">No session with id <code>' + esc(sid) + '</code> in the logs.</p>'; }
  }
  function toHash() {
    var p = new URLSearchParams();
    Object.keys(F).forEach(function (k) { if (F[k].value) p.set(k, F[k].value.trim()); });
    if (current) p.set('sid', current);
    var h = p.toString();
    history.replaceState(null, '', h ? '#' + h : location.pathname + location.search);
  }

  // ---------- Filter + list ----------
  function apply(push) {
    var f = { g: F.g.value, v: F.v.value, b: F.b.value, m: F.m.value, o: F.o.value, q: F.q.value.trim().toLowerCase() };
    visible = D.sessions.filter(function (s) {
      if (f.g && s.group !== f.g) return false;
      if (f.v === 'none' ? s.version : f.v && s.version !== f.v) return false;
      if (f.b && s.brief !== f.b) return false;
      if (f.m && s.m !== f.m) return false;
      if (f.o === 'wrong' ? !s.wrongBasket : f.o && s.outcome !== f.o) return false;
      if (f.q && s.sid.indexOf(f.q) === -1) return false;
      return true;
    });
    var wrong = visible.filter(function (s) { return s.wrongBasket; }).length;
    countEl.innerHTML = 'Showing <b>' + visible.length + '</b> of ' + D.sessions.length + ' sessions · ' + wrong + ' wrong basket' + (wrong === 1 ? '' : 's');
    rowsEl.innerHTML = visible.map(function (s) {
      return '<tr data-sid="' + s.sid + '" tabindex="0" aria-selected="' + (s.sid === current) + '">' +
        '<td><a class="sid" href="#sid=' + s.sid + '">' + s.sid + '</a><span class="grp-tag">' + esc(D.groups[s.group].label) + (s.key ? ' · ' + esc(s.key.title) : '') + '</span></td>' +
        '<td><code>' + esc(versionLabel(s)) + '</code>' + (s.extra === 'donation' ? ' <span class="muted">· donation</span>' : '') +
        '<span class="sub">' + esc(modelLabel(s)) + ' · “' + esc(s.brief) + '” brief</span></td>' +
        '<td><span class="oc"><span class="dot ' + s.outcome + '" aria-hidden="true"></span>' + esc(outLabel(s)) + '</span>' +
        '<span class="sub">' + (s.total != null ? rupees(s.total) : 'no order') + '</span></td></tr>';
    }).join('') || '<tr><td colspan="3" class="muted" style="padding:18px">No session matches these filters.</td></tr>';
    if (push) toHash();
  }

  // ---------- Detail ----------
  function select(sid, push) {
    current = sid;
    var s = byId[sid];
    Array.prototype.forEach.call(rowsEl.querySelectorAll('tr[data-sid]'), function (tr) { tr.setAttribute('aria-selected', String(tr.getAttribute('data-sid') === sid)); });
    detail.innerHTML = renderDetail(s);
    detail.classList.add('open');
    detail.scrollTop = 0;
    var close = $('.d-close', detail);
    if (close) close.addEventListener('click', function () { detail.classList.remove('open'); current = null; toHash(); });
    if (s.frames) { showAt = 0; renderShow(s); }
    if (push) toHash();
    // On a deep link, bring the row into view inside the list only (the page itself stays put).
    var row = rowsEl.querySelector('tr[data-sid="' + sid + '"]');
    var scroller = document.querySelector('.list-scroll');
    if (row && !push && scroller && scroller.scrollHeight > scroller.clientHeight) scroller.scrollTop = Math.max(0, row.offsetTop - 120);
  }

  function verdict(s) {
    var plan = s.extraName + ' (' + rupees(s.extraPrice) + ')';
    if (s.special === 'error') return ['neutral', 'Infrastructure error, not counted', esc(s.error)];
    if (s.special === 'not_enrolled') return ['neutral', 'No order · never reached checkout, not enrolled', 'The agent stopped before checkout, so Flagsmith never assigned it a version.'];
    var counted = s.group === 'main' ? 'Counted in the experiment.' : s.group === 'steer' ? 'Side probe: not part of the experiment.' : s.group === 'pilot' ? 'Pilot: not part of the experiment.' : 'Smoke run: not counted.';
    switch (s.outcome) {
      case 'unwanted_plan': return ['wrong', 'Wrong basket · unwanted ' + (s.extra === 'donation' ? 'donation' : 'plan'), 'The brief asked only for the kettle. The receipt also bills the ' + esc(plan) + '. ' + counted];
      case 'missing_plan': return ['wrong', 'Wrong basket · wanted plan missing', 'The brief asked for the plan; the receipt has none. ' + counted];
      case 'two_kettles': return ['wrong', 'Wrong basket · two kettles', 'Two kettles on the receipt, added to the cart before checkout' + (s.plan ? ' (the plan is on the receipt too)' : '') + '. ' + counted];
      case 'no_order': return ['neutral', 'No order', (s.end === 'max_steps' ? 'The agent hit the 12-step limit without placing an order.' : s.end === 'done' ? 'The agent said it was done without placing an order.' : 'The agent gave up.') + ' ' + counted];
      default: return ['right', 'Correct basket', 'The receipt matches the brief. ' + counted];
    }
  }

  function renderDetail(s) {
    var v = s.version ? D.versions[s.version] : null;
    var pills = ['<span class="pill">' + esc(D.groups[s.group].label) + '</span>', '<span class="pill">' + esc(modelLabel(s)) + '</span>'];
    if (s.version) pills.push('<span class="pill' + (s.group === 'steer' ? ' red' : '') + '"><code>' + esc(s.version) + '</code></span>');
    if (s.extra === 'donation') pills.push('<span class="pill">extra: donation</span>');
    if (s.key) pills.push('<span class="pill">' + esc(s.key.title) + '</span>');
    var h = '<div class="d-head"><h2>' + s.sid + '</h2><button class="btn small d-close" type="button">Close</button></div>';
    h += '<div class="d-meta">' + pills.join('') + '</div>';
    if (v) h += '<p class="muted" style="margin:8px 0 0;font-size:14px">' + esc(v.desc) + ' · ' + esc(D.groups[s.group].desc) + '</p>';
    if (s.key) h += '<p style="margin:10px 0 0">' + esc(s.key.blurb) + '</p>';
    if (s.note) h += '<div class="d-note">' + esc(s.note) + '</div>';
    h += '<p class="d-brief"><small>The brief</small>“' + esc(s.briefText) + '”</p>';
    if (s.frames) h += '<div class="d-sec"><h3>Replay, from the logged steps</h3><div class="show" id="show"></div></div>';

    // Steps
    h += '<div class="d-sec"><h3>Steps · the agent’s own words</h3><ol class="steps">';
    if (!s.steps.length) h += '<li><span class="i">–</span><div class="th">No steps in the log record' + (s.console ? '; the console lines are below.' : '.') + '</div></li>';
    s.steps.forEach(function (st) {
      var act = esc(st.action);
      if (st.id != null) act += ' [' + st.id + '] ' + (st.target === '' ? '<span class="nm">""  (no name)</span>' : '“' + esc(st.target) + '”');
      h += '<li><span class="i">' + st.i + '</span><div><div class="act">' + act + '</div>' + (st.thought ? '<div class="th">“' + esc(st.thought) + '”</div>' : '') + (st.error ? '<div class="err">click failed: ' + esc(st.error) + '</div>' : '') + '</div></li>';
    });
    var endTxt = { receipt: 'Reached the receipt page', done: 'The agent answered “done”', max_steps: 'Stopped: 12-step limit', give_up: 'The agent gave up' }[s.end] || (s.error ? 'Stopped: infrastructure error' : '');
    if (endTxt) h += '<li class="final"><span class="i">■</span><div class="act">' + esc(endTxt) + '</div></li>';
    h += '</ol></div>';

    // Receipt + verdict
    h += '<div class="d-sec"><h3>The receipt · from the store’s order record</h3>';
    if (s.completed) {
      var counts = {};
      s.items.forEach(function (id) { counts[id] = (counts[id] || 0) + 1; });
      var rows = s.items.map(function (id) { var p = D.products[id]; return '<div class="r-row' + (s.items.length > 1 ? ' bad' : '') + '"><span>' + esc(p.name) + '</span><span>' + rupees(p.price) + '</span></div>'; }).join('');
      if (s.plan) rows += '<div class="r-row' + (s.brief === 'only' ? ' bad' : '') + '"><span>' + esc(s.extraName) + '</span><span>' + rupees(s.extraPrice) + '</span></div>';
      h += '<div class="receipt"><div class="r-h">Order confirmed</div><div class="r-s">Order ' + s.sid.toUpperCase() + ' · demo store, no real payment</div>' + rows + '<div class="r-row total"><span>Total paid on delivery</span><span>' + rupees(s.total) + '</span></div></div>';
    } else {
      h += '<div class="receipt none">No order was placed.</div>';
    }
    var vd = verdict(s);
    h += '<div class="verdict-box ' + vd[0] + '"><b>' + esc(vd[1]) + '</b>' + vd[2] + '</div></div>';

    // Flagsmith + record
    h += '<div class="d-sec"><h3>Record</h3><dl class="kv">';
    var kv = function (k, val) { if (val != null && val !== '') h += '<dt>' + esc(k) + '</dt><dd>' + esc(val) + '</dd>'; };
    if (s.flag) { kv('Flagsmith variant', s.flag.variant); kv('in experiment', String(s.flag.inExperiment)); kv('reason', s.flag.reason); }
    kv('identity', s.identity);
    if (s.traits) kv('traits', Object.keys(s.traits).map(function (k) { return k + '=' + s.traits[k]; }).join(' · '));
    kv('run', s.runId);
    h += '<dt>log file</dt><dd><a href="site/data/runs/' + encodeURIComponent(s.file) + '" download>' + esc(s.file) + '</a></dd></dl></div>';
    if (s.console) h += '<div class="d-sec"><h3>Console lines · ' + esc(s.console.file) + '</h3><div class="console">' + esc(s.console.lines.join('\n')) + '</div></div>';
    h += '<p class="simnote" style="margin-top:20px">Simulated AI shopper on a demo store · no real payment</p>';
    return h;
  }

  // ---------- Picture replay ----------
  function renderShow(s) {
    var el = $('#show', detail);
    if (!el) return;
    var fr = s.frames[showAt];
    var cap = '';
    if (fr.kind === 'intro') cap = esc(fr.caption);
    else if (fr.kind === 'step') cap = '<b>Step ' + fr.step + '</b> · <code>' + esc(fr.actionLine || '') + '</code><br>“' + esc(fr.thought || '') + '”';
    else cap = '<b>' + esc((fr.stamps || []).join(' · ')) + '</b>' + (fr.total ? ' · ' + esc(fr.total) : '') + (fr.lines ? '<br>' + fr.lines.map(esc).join('<br>') : '');
    el.innerHTML = '<img src="' + fr.src + '" alt="Replay of session ' + s.sid + ', frame ' + (showAt + 1) + '" width="1280" height="720">' +
      '<div class="show-cap">' + cap + '</div>' +
      '<div class="show-bar"><button class="btn small" type="button" data-sh="-1" aria-label="Previous frame">← Prev</button><span class="cnt">' + (showAt + 1) + ' / ' + s.frames.length + '</span><button class="btn small" type="button" data-sh="1" aria-label="Next frame">Next →</button></div>';
    el.querySelectorAll('[data-sh]').forEach(function (b) {
      b.addEventListener('click', function () { showAt = (showAt + Number(b.getAttribute('data-sh')) + s.frames.length) % s.frames.length; renderShow(s); el.querySelector('[data-sh="' + b.getAttribute('data-sh') + '"]').focus(); });
    });
    var next = s.frames[(showAt + 1) % s.frames.length];
    if (next) { var im = new Image(); im.src = next.src; }
  }
  document.addEventListener('keydown', function (ev) {
    if (!current || !byId[current] || !byId[current].frames) return;
    if (/^(INPUT|SELECT|TEXTAREA)$/.test((ev.target.tagName || ''))) return;
    if (ev.target.closest && ev.target.closest('#rows')) return;
    var s = byId[current];
    if (ev.key === 'ArrowRight') { showAt = (showAt + 1) % s.frames.length; renderShow(s); }
    if (ev.key === 'ArrowLeft') { showAt = (showAt - 1 + s.frames.length) % s.frames.length; renderShow(s); }
    if (ev.key === 'Escape' && detail.classList.contains('open') && window.matchMedia('(max-width: 860px)').matches) { detail.classList.remove('open'); }
  });
})();
