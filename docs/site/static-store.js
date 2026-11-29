// Runs inside each static checkout snapshot (docs/try/<version>.html). The real store posts the form
// to its server; here there is no server, so "Confirm order" and "No thanks" show the receipt the real
// store produced for the same choice (saved by scripts/site/build-site.mjs). The plan is read from the
// same hidden input the store reads (plan = "on" or "off"). Demo store: no real payments.
(function () {
  'use strict';
  var data;
  try { data = JSON.parse(document.getElementById('pt-snapshot').textContent); } catch (e) { return; }
  var form = document.getElementById('order-form');
  if (!form) return;
  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var plan = document.getElementById('plan-input').value === 'on';
    var main = document.querySelector('main');
    main.innerHTML = plan ? data.receipts.plan : data.receipts.none;
    document.title = data.receiptTitle;
    window.scrollTo(0, 0);
    var total = data.items.reduce(function (s, it) { return s + it.price; }, 0) + (plan ? data.extra.price : 0);
    var msg = { type: 'pt-order', version: data.version, plan: plan, items: data.items, extra: data.extra, total: total };
    window.__ptOrder = msg;
    if (window.parent !== window) window.parent.postMessage(msg, '*');
  });
})();
