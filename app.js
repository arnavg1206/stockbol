/* StockBol client. Speech is interpreted by /api/parse (or nlu.js); every decision is made here. */
(function () {
  'use strict';

  const N = window.NLU;
  const STORE = 'stockbol.v1';
  const IDLE_MS = 1500;
  const $ = (id) => document.getElementById(id);

  let catalog = [];
  let suppliers = [];
  let pending = null; // the one question currently waiting for an answer
  let replies = [];
  let busy = Promise.resolve();

  const blank = () => ({ mode: 'restaurant', lang: 'hinglish', list: [], orders: [], history: [], ledger: [], lastItem: null });
  let S = blank();
  try { S = Object.assign(blank(), JSON.parse(localStorage.getItem(STORE) || '{}')); } catch { /* corrupt store: start fresh */ }
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(S)); } catch { /* private mode */ } };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const log = (text) => S.history.unshift({ at: Date.now(), text });

  /* ---------- words ---------- */
  const item = (name) => catalog.find((c) => c.name === name);
  const itemName = (name, lang = S.lang) => (lang === 'hi' ? item(name).hi : lang === 'en' ? item(name).en : name);
  const UNIT_HI = { kg: 'किलो', litre: 'लीटर', packet: 'पैकेट', strip: 'स्ट्रिप', bottle: 'बोतल', box: 'डिब्बा', dozen: 'दर्जन', piece: 'पीस' };
  const unitName = (unit, qty, lang = S.lang) => {
    if (lang === 'hi') return UNIT_HI[unit] || unit;
    if (unit === 'kg' || unit === 'g' || qty === 1) return unit;
    return unit === 'box' ? 'boxes' : unit + 's';
  };
  const amount = (x, lang) => `${x.qty} ${unitName(x.unit, x.qty, lang)}`;
  const strengthText = (x) => (x.strength ? ` ${x.strength}` : '');
  // "Tamatar 5 kg" or "Paracetamol 500 mg, 10 strips"
  const label = (x, lang) => `${itemName(x.name, lang)}${x.strength ? ` ${x.strength},` : ''} ${amount(x, lang)}`;
  const money = (n) => Math.round(n * 100) / 100;

  function dayLabel(iso, lang = S.lang) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const date = new Date(iso + 'T00:00:00');
    const days = Math.round((date - today) / 86400000);
    if (days === 0) return lang === 'hi' ? 'आज' : lang === 'en' ? 'today' : 'aaj';
    if (days === 1) return lang === 'hi' ? 'कल' : lang === 'en' ? 'tomorrow' : 'kal';
    const locale = lang === 'hi' ? 'hi-IN' : lang === 'mr' ? 'mr-IN' : 'en-IN';
    if (days > 1 && days < 7) return date.toLocaleDateString(locale, { weekday: 'long' });
    return date.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
  }

  const PAY = {
    upi: { hinglish: 'UPI', en: 'UPI', hi: 'UPI' },
    udhaar: { hinglish: 'udhaar', en: 'credit', hi: 'उधार' },
  };

  // [Hinglish, English, Hindi]
  const TEXT = {
    garbled: ['Samajh nahi aaya, phir se boliye.', 'Sorry, I did not get that. Please say it again.', 'समझ नहीं आया, फिर से बोलिए।'],
    unknown: ['Yeh kya hai? Naam dobara boliye.', 'What is that? Please say the name again.', 'यह क्या है? नाम दोबारा बोलिए।'],
    didYouSay: [(n) => `Aapne ${n.toLowerCase()} bola?`, (n) => `Did you say ${n.toLowerCase()}?`, (n) => `आपने ${n} बोला?`],
    howMuch: ['Kitna chahiye?', 'How much do you need?', 'कितना चाहिए?'],
    howStrong: ['Kitne mg?', 'How many mg?', 'कितने mg?'],
    either: [(a, b) => `${a} ya ${b}?`, (a, b) => `${a} or ${b}?`, (a, b) => `${a} या ${b}?`],
    correct: [(l) => `${l}. Sahi hai?`, (l) => `${l}. Is that right?`, (l) => `${l}। सही है?`],
    added: [
      (x) => (x.needed_by ? `${label(x)}, ${dayLabel(x.needed_by)} tak. Add ho gaya.` : `${label(x)} add ho gaya.`),
      (x) => (x.needed_by ? `${label(x)}, by ${dayLabel(x.needed_by)}. Added.` : `${label(x)} added.`),
      (x) => (x.needed_by ? `${label(x)}, ${dayLabel(x.needed_by)} तक। ऐड हो गया।` : `${label(x)} ऐड हो गया।`),
    ],
    nowTotal: [(x) => `${itemName(x.name)}${strengthText(x)} ab ${amount(x)}.`, (x) => `${itemName(x.name)}${strengthText(x)} is now ${amount(x)}.`, (x) => `${itemName(x.name)}${strengthText(x)} अब ${amount(x)}।`],
    emptyList: ['List khali hai.', 'The list is empty.', 'लिस्ट खाली है।'],
    allOrdered: ['Sab order ho chuka hai.', 'Everything is already ordered.', 'सब ऑर्डर हो चुका है।'],
    count: [(n) => `List mein ${n} ${n === 1 ? 'cheez hai' : 'cheezein hain'}.`, (n) => `${n} ${n === 1 ? 'item' : 'items'} on the list.`, (n) => `लिस्ट में ${n} ${n === 1 ? 'चीज़ है' : 'चीज़ें हैं'}।`],
    by: [(d) => `, ${d} tak`, (d) => `, by ${d}`, (d) => `, ${d} तक`],
    isOrdered: [' (order ho gaya)', ' (ordered)', ' (ऑर्डर हो गया)'],
    line: [
      (l, s, p) => `${l}, ${s} se, ${p} rupaye.`,
      (l, s, p) => `${l}, from ${s}, ${p} rupees.`,
      (l, s, p) => `${l}, ${s} से, ${p} रुपये।`,
    ],
    total: [(t) => `Kul ${t}.`, (t) => `Total ${t}.`, (t) => `कुल ${t}।`],
    newTotal: [(t) => `Naya total ${t}.`, (t) => `New total ${t}.`, (t) => `नया टोटल ${t}।`],
    single: [
      (s, l, p) => `${s}, ${l}, ${p} rupaye.`,
      (s, l, p) => `${s}, ${l}, ${p} rupees.`,
      (s, l, p) => `${s}, ${l}, ${p} रुपये।`,
    ],
    askPay: ['UPI ya udhaar?', 'UPI or credit?', 'UPI या उधार?'],
    noSupplier: [(n) => `${n} ke liye supplier nahi mila.`, (n) => `No supplier found for ${n}.`, (n) => `${n} के लिए सप्लायर नहीं मिला।`],
    doesNotSell: [(s) => `${s} yeh nahi bechte.`, (s) => `${s} does not sell this.`, (s) => `${s} यह नहीं बेचते।`],
    found: [(n) => `${n} supplier mile. Kaunsa?`, (n) => `Found ${n} suppliers. Which one?`, (n) => `${n} सप्लायर मिले। कौन सा?`],
    refuses: [
      (who, p, alt) => `${who || 'Yeh'} ${p} nahi dete. ${alt} karun?`,
      (who, p, alt) => `${who || 'This supplier'} does not accept ${p}. Use ${alt}?`,
      (who, p, alt) => `${who || 'ये'} ${p} नहीं देते। ${alt} करूँ?`,
    ],
    noCommonPay: [(who, p) => `${who} ${p} nahi dete. Supplier badlo ya cancel.`, (who, p) => `${who} does not accept ${p}. Change supplier or cancel.`, (who, p) => `${who} ${p} नहीं देते। सप्लायर बदलें या कैंसल।`],
    confirmOrder: ['Order karun?', 'Shall I order?', 'ऑर्डर करूँ?'],
    yesOrNo: ['Order karun? Haan ya nahi.', 'Shall I order? Yes or no.', 'ऑर्डर करूँ? हाँ या नहीं।'],
    cancelled: ['Theek hai, cancel kar diya.', 'Okay, cancelled.', 'ठीक है, कैंसल कर दिया।'],
    sent: [(n) => `${n} order bhej ${n === 1 ? 'diya' : 'diye'}.`, (n) => `Sent ${n} ${n === 1 ? 'order' : 'orders'}.`, (n) => `${n} ऑर्डर भेज ${n === 1 ? 'दिया' : 'दिए'}।`],
    notSent: ['Message nahi gaya.', 'The message did not go.', 'मैसेज नहीं गया।'],
    arrived: [(n) => `${n} aa gaya, list se hata diya.`, (n) => `${n} received, removed from the list.`, (n) => `${n} आ गया, लिस्ट से हटा दिया।`],
    notListed: [(n) => `${n} list mein nahi hai.`, (n) => `${n} is not on the list.`, (n) => `${n} लिस्ट में नहीं है।`],
    nothingToChange: ['Pehle order boliye.', 'Start an order first.', 'पहले ऑर्डर बोलिए।'],
    modeOn: [(m) => `${m} mode on.`, (m) => `${m} mode on.`, (m) => `${m} मोड चालू।`],
    showing: [(t) => `${t} dikha raha hoon.`, (t) => `Showing ${t}.`, (t) => `${t} दिखा रहा हूँ।`],
  };
  function t(key, ...args) {
    const entry = TEXT[key][S.lang === 'en' ? 1 : S.lang === 'hi' ? 2 : 0];
    return typeof entry === 'function' ? entry(...args) : entry;
  }
  const say = (text) => replies.push(text);

  /* ---------- checking one spoken item before it is saved or ordered ---------- */
  function toDraft(raw) {
    const match = raw.name ? N.matchItem(raw.name, catalog) : null;
    if (!match) return null;
    const unit = raw.unit ? N.unitOf(N.norm(raw.unit)) || raw.unit : null;
    const qty = Number(raw.qty) > 0 ? Number(raw.qty) : null;
    return {
      name: match.item.name,
      qty,
      unit,
      strength: raw.strength ? N.parseAmount(raw.strength).strength || raw.strength : null,
      needed_by: /^\d{4}-\d{2}-\d{2}$/.test(raw.needed_by || '') ? raw.needed_by : null,
      unsure: !match.exact,
      options: qty === null && raw.options ? raw.options.map(Number).filter(Boolean) : null,
      unitOptions: raw.unitOptions || null,
    };
  }

  const ask = (step, flow, text, extra) => {
    pending = Object.assign({ step, flow, question: text }, extra);
    say(text);
  };

  /* flow = {kind:'add'|'order'|'received', queue:[draft], supplier} */
  function advance(flow) {
    while (flow.queue.length) {
      const d = flow.queue[0];
      const info = item(d.name);
      if (d.unsure) return ask('item', flow, t('didYouSay', itemName(d.name)));
      if (flow.kind === 'received') { receive(d.name); flow.queue.shift(); continue; }

      if (info.needsStrength && !d.strength) return ask('strength', flow, t('howStrong'));

      if (d.unit === 'g' && info.unit === 'kg' && d.qty) Object.assign(d, { qty: d.qty / 1000, unit: 'kg' });
      if (d.unitOptions) return ask('unit', flow, t('either', ...d.unitOptions.map((u) => `${d.qty || ''} ${u}`.trim())), { choices: d.unitOptions });

      if (!d.qty && flow.kind === 'order') {
        const listed = findEntry(d);
        if (listed && listed.qty > listed.orderedQty) Object.assign(d, { qty: listed.qty - listed.orderedQty, unit: listed.unit });
      }
      if (!d.qty) {
        if (d.options && d.options.length > 1) {
          const u = d.unit || info.unit;
          return ask('qty', flow, t('either', ...d.options.slice(0, 2).map((q) => `${q} ${unitName(u, q)}`)));
        }
        return ask('qty', flow, t('howMuch'));
      }
      if (!d.unit) d.unit = info.unit;
      if (d.unit !== info.unit && !d.unitOk) {
        const choices = [info.unit, d.unit];
        return ask('unit', flow, t('either', ...choices.map((u) => `${d.qty} ${unitName(u, d.qty)}`)), { choices });
      }
      // A number far above the usual amount is often a misheard one (paanch / pachaas).
      if (d.qty > info.max && !d.qtyOk) {
        return ask('qty', flow, t('either', ...[d.qty / 10, d.qty].map((q) => `${q} ${unitName(d.unit, q)}`)));
      }
      if ((S.mode === 'clinic' || info.domain === 'clinic') && !d.confirmed) return ask('clinic', flow, t('correct', label(d)));

      flow.queue.shift();
      if (flow.kind === 'order') return offerSuppliers(d, flow.supplier);
      commitAdd(d);
    }
  }

  const sameEntry = (a, b) => a.name === b.name && (!b.strength || a.strength === b.strength);
  const findEntry = (d) => S.list.find((e) => sameEntry(e, d) && (!d.unit || e.unit === d.unit));

  function commitAdd(d) {
    S.lastItem = d.name;
    let entry = S.list.find((e) => e.name === d.name && e.unit === d.unit && e.strength === d.strength);
    if (entry) {
      entry.qty = money(entry.qty + d.qty);
      if (d.needed_by && (!entry.needed_by || d.needed_by < entry.needed_by)) entry.needed_by = d.needed_by;
      say(t('nowTotal', entry));
      log(`Add: ${label(d, 'hinglish')} (total ${amount(entry, 'hinglish')})`);
    } else {
      entry = { id: uid(), name: d.name, qty: d.qty, unit: d.unit, strength: d.strength, needed_by: d.needed_by, orderedQty: 0 };
      S.list.push(entry);
      say(t('added', entry));
      log(`Add: ${label(d, 'hinglish')}`);
    }
  }

  function receive(name) {
    S.lastItem = name;
    const listed = S.list.some((e) => e.name === name);
    if (!listed) return say(t('notListed', itemName(name)));
    S.list = S.list.filter((e) => e.name !== name);
    S.orders.forEach((o) => {
      if (o.status !== 'sent') return;
      o.items.forEach((i) => { if (i.name === name) i.received = true; });
      if (o.items.every((i) => i.received)) o.received = true;
    });
    log(`Received: ${name}`);
    say(t('arrived', itemName(name)));
  }

  /* ---------- ordering ---------- */
  const offerFor = (supplier, x) => supplier.items.find((o) => o.name === x.name && o.unit === x.unit && (!x.strength || o.strength === x.strength));
  const choicesFor = (x) => suppliers
    .filter((s) => offerFor(s, x))
    .map((s) => ({ supplier: s, price: offerFor(s, x).price }))
    .sort((a, b) => a.price - b.price);
  const orderLine = (x, choice) => ({
    name: x.name, qty: x.qty, unit: x.unit, strength: x.strength || null, needed_by: x.needed_by || null,
    supplier: choice.supplier.name, price: choice.price, amount: money(choice.price * x.qty),
  });
  const supplierByName = (name) => suppliers.find((s) => s.name === name);
  const sum = (lines) => money(lines.reduce((n, l) => n + l.amount, 0));
  const lineText = (l) => t('line', label(l), l.supplier, l.amount);

  function orderList(preferred) {
    const open = S.list.filter((e) => e.qty > e.orderedQty);
    if (!open.length) return say(t(S.list.length ? 'allOrdered' : 'emptyList'));
    const lines = [];
    const missing = [];
    open.forEach((e) => {
      const x = Object.assign({}, e, { qty: money(e.qty - e.orderedQty) });
      const choices = choicesFor(x);
      if (!choices.length) return missing.push(t('noSupplier', itemName(e.name)));
      lines.push(orderLine(x, choices.find((c) => c.supplier.name === preferred) || choices[0]));
    });
    if (!lines.length) return say(missing.join(' '));
    pending = { step: 'payment', lines };
    say([t('count', lines.length), ...lines.map(lineText), ...missing, t('total', sum(lines)), t('askPay')].join(' '));
  }

  function offerSuppliers(x, preferred) {
    S.lastItem = x.name;
    const choices = choicesFor(x);
    if (!choices.length) return say(t('noSupplier', itemName(x.name)));
    const named = choices.find((c) => c.supplier.name === preferred);
    if (named) return chooseSupplier(x, named);
    pending = { step: 'pick', item: x, choices };
    say(t('found', choices.length));
  }

  function chooseSupplier(x, choice) {
    const line = orderLine(x, choice);
    pending = { step: 'payment', lines: [line], single: true };
    const spoken = label(line);
    say([t('single', line.supplier, S.lang === 'hi' ? spoken : spoken.charAt(0).toLowerCase() + spoken.slice(1), line.amount), t('askPay')].join(' '));
  }

  function swapSupplier(supplierName, names) {
    if (!pending || !pending.lines) {
      if (!S.list.some((e) => e.qty > e.orderedQty)) return say(t('nothingToChange'));
      pending = null;
      orderList();
      if (!pending) return;
      replies = [];
    }
    const supplier = supplierByName(supplierName);
    let changed = false;
    const lines = pending.lines.map((l) => {
      const offer = (!names.length || names.includes(l.name)) && offerFor(supplier, l);
      if (!offer) return l;
      changed = true;
      return orderLine(l, { supplier, price: offer.price });
    });
    if (!changed) return say([t('doesNotSell', supplier.name), pending.step === 'payment' ? t('askPay') : t('confirmOrder')].join(' '));
    const single = pending.single;
    pending = { step: 'payment', lines, single };
    const moved = lines.filter((l) => l.supplier === supplier.name && (!names.length || names.includes(l.name)));
    say([...moved.map(lineText), t('newTotal', sum(lines)), t('askPay')].join(' '));
  }

  function choosePayment(method) {
    const { lines, single } = pending;
    const accepts = (l, m) => (m === 'upi' ? Boolean(supplierByName(l.supplier).upi) : supplierByName(l.supplier).credit);
    const refusing = [...new Set(lines.filter((l) => !accepts(l, method)).map((l) => l.supplier))];
    if (!refusing.length) return confirmSend(lines, method, single);
    const other = method === 'upi' ? 'udhaar' : 'upi';
    const who = refusing.join(', ');
    if (lines.every((l) => accepts(l, other))) {
      pending = { step: 'switch_pay', lines, single, method: other };
      return say(t('refuses', single ? null : who, PAY[method][S.lang], PAY[other][S.lang]));
    }
    pending = { step: 'payment', lines, single };
    say(t('noCommonPay', who, PAY[method][S.lang]));
  }

  function confirmSend(lines, method, single) {
    pending = { step: 'send', lines, single, method };
    // Clinic orders read back name and strength before the final yes.
    const clinic = S.mode === 'clinic' || lines.some((l) => item(l.name).domain === 'clinic');
    say([clinic ? lines.map((l) => label(l)).join('. ') + '.' : '', t('confirmOrder')].join(' ').trim());
  }

  function supplierMessage(supplier, lines) {
    const lang = supplier.language;
    const word = lang === 'mr'
      ? { hello: `नमस्कार ${supplier.name}, ऑर्डर:`, total: 'एकूण', pay: 'पेमेंट', upi: 'UPI', udhaar: 'उधार', by: (d) => `${d} पर्यंत` }
      : lang === 'hi'
        ? { hello: `नमस्ते ${supplier.name}, ऑर्डर:`, total: 'कुल', pay: 'भुगतान', upi: 'UPI', udhaar: 'उधार', by: (d) => `${d} तक` }
        : { hello: `Hello ${supplier.name}, new order:`, total: 'Total', pay: 'Payment', upi: 'UPI', udhaar: 'Credit', by: (d) => `by ${d}` };
    return (method) => [
      word.hello,
      ...lines.map((l) => {
        const name = lang === 'hi' ? item(l.name).hi : lang === 'mr' ? item(l.name).mr : item(l.name).en;
        const unit = lang === 'en' ? unitName(l.unit, l.qty, 'en') : l.unit === 'kg' ? 'किलो' : UNIT_HI[l.unit] || l.unit;
        const due = l.needed_by ? ` (${word.by(dayLabel(l.needed_by, lang))})` : '';
        return `- ${name}${strengthText(l)}: ${l.qty} ${unit}, ₹${l.amount}${due}`;
      }),
      `${word.total}: ₹${sum(lines)}`,
      `${word.pay}: ${word[method]}`,
      '- StockBol',
    ].join('\n');
  }

  // Applied once a message has actually gone: mark the list, book the credit.
  function commitOrder(order) {
    order.status = 'sent';
    order.link = null;
    order.items.forEach((line) => {
      let entry = findEntry(line);
      if (!entry) {
        entry = { id: uid(), name: line.name, qty: line.qty, unit: line.unit, strength: line.strength, needed_by: line.needed_by, orderedQty: 0 };
        S.list.push(entry);
      }
      entry.orderedQty = money(entry.orderedQty + line.qty);
      entry.qty = Math.max(entry.qty, entry.orderedQty);
    });
    if (order.payment === 'udhaar') S.ledger.unshift({ at: Date.now(), supplier: order.supplier, amount: order.total, orderId: order.id });
    log(`Order sent: ${order.supplier}, ₹${order.total}, ${order.payment === 'upi' ? 'UPI' : 'udhaar'}`);
  }

  async function send() {
    const { lines, method } = pending;
    pending = null; // a second "haan" must not send twice
    const groups = [...new Set(lines.map((l) => l.supplier))];
    const orders = groups.map((name) => {
      const mine = lines.filter((l) => l.supplier === name);
      return {
        id: uid(), supplier: name, items: mine.map((l) => Object.assign({}, l)), total: sum(mine), at: Date.now(),
        payment: method, status: 'sending', message: supplierMessage(supplierByName(name), mine)(method),
      };
    });
    S.orders.unshift(...orders);
    render();

    let results = [];
    try {
      const response = await fetch('/api/send', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orders: orders.map((o) => ({ id: o.id, text: o.message })) }),
        signal: AbortSignal.timeout(15000),
      });
      if (response.ok) results = (await response.json()).results;
    } catch { /* offline: every order falls through to the backup link */ }

    orders.forEach((order) => {
      const result = results.find((r) => r.id === order.id);
      if (result && result.ok) return commitOrder(order);
      order.status = 'failed';
      order.link = (result && result.link) || `https://wa.me/?text=${encodeURIComponent(order.message)}`;
      log(`Order not sent: ${order.supplier}, ₹${order.total}`);
    });

    const ok = orders.filter((o) => o.status === 'sent');
    const failed = orders.filter((o) => o.status === 'failed');
    if (ok.length) say(t('sent', ok.length));
    if (failed.length) say(t('notSent'));
    shown = { qr: method === 'upi' ? ok.map((o) => o.id) : [], failed: failed.map((o) => o.id) };
  }

  /* ---------- answering a pending question ---------- */
  function cancel() {
    pending = null;
    say(t('cancelled'));
  }

  // Returns true when the utterance was an answer to the question on screen.
  async function answer(text) {
    const p = pending;
    const yn = N.yesNo(text);
    const pay = N.payment(text);
    const supplier = N.matchSupplier(text, suppliers);
    const found = N.findItems(text, catalog).found;
    const names = found.map((f) => f.item.name);
    const amt = N.parseAmount(text);
    const short = N.norm(text).split(' ').length <= 8 && N.isBareAmount(text, catalog);
    const draft = p.flow && p.flow.queue[0];
    const sameItem = !names.length || (draft && names.every((n) => n === draft.name));

    if (yn === 'no' && p.step !== 'item') { cancel(); return true; }

    switch (p.step) {
      case 'item':
        if (yn === 'yes') { draft.unsure = false; advance(p.flow); return true; }
        if (yn === 'no') { pending = null; say(t('unknown')); return true; }
        return false;
      case 'qty': {
        if (!short || !sameItem || (amt.qty === null && !amt.options)) return false;
        if (amt.options) { say(p.question); return true; }
        Object.assign(draft, { qty: amt.qty, qtyOk: true, options: null, unit: amt.unit || draft.unit });
        advance(p.flow);
        return true;
      }
      case 'unit': {
        if (!short || !sameItem || !amt.unit) return false;
        Object.assign(draft, { unit: amt.unit, unitOk: true, unitOptions: null, qty: amt.qty || draft.qty });
        advance(p.flow);
        return true;
      }
      case 'strength': {
        const value = amt.strength || (amt.qty ? `${amt.qty} mg` : null);
        if (!short || !sameItem || !value) return false;
        draft.strength = value;
        advance(p.flow);
        return true;
      }
      case 'clinic':
        if (yn === 'yes') { draft.confirmed = true; advance(p.flow); return true; }
        return false;
      case 'pick': {
        const rank = N.pickRank(text);
        const choice = supplier ? p.choices.find((c) => c.supplier.name === supplier.name)
          : rank === 'cheapest' ? p.choices[0] : rank !== null ? p.choices[rank] : null;
        if (choice) { chooseSupplier(p.item, choice); return true; }
        if (supplier) { say(`${t('doesNotSell', supplier.name)} ${t('found', p.choices.length)}`); return true; }
        if (rank !== null) { say(t('found', p.choices.length)); return true; }
        return false;
      }
      case 'payment':
      case 'switch_pay':
      case 'send':
        if (supplier && !amt.qty) { swapSupplier(supplier.name, names); return true; }
        if (N.pickRank(text) === 'cheapest') {
          const lines = p.lines.map((l) => orderLine(l, choicesFor(l)[0]));
          pending = { step: 'payment', lines, single: p.single };
          say([...lines.map(lineText), t('newTotal', sum(lines)), t('askPay')].join(' '));
          return true;
        }
        if (pay && !names.length) { choosePayment(pay); return true; }
        if (yn === 'yes') {
          if (p.step === 'send') await send();
          else if (p.step === 'switch_pay') confirmSend(p.lines, p.method, p.single);
          else say(t('askPay'));
          return true;
        }
        return false;
      default:
        return false;
    }
  }

  /* ---------- acting on a parsed sentence ---------- */
  async function parse(text) {
    const context = {
      today: `${N.isoDate(new Date())} (${new Date().toLocaleDateString('en-US', { weekday: 'long' })})`,
      list: S.list.map((e) => ({ name: e.name, qty: e.qty, unit: e.unit, strength: e.strength, needed_by: e.needed_by, ordered: e.orderedQty })),
      lastItem: S.lastItem,
      mode: S.mode,
      pending: pending && { step: pending.step, question: pending.question, item: pending.flow && pending.flow.queue[0] && pending.flow.queue[0].name },
    };
    try {
      const response = await fetch('/api/parse', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, context }),
        signal: AbortSignal.timeout(6000),
      });
      if (response.ok) return await response.json();
    } catch { /* fall back to the on-device parser */ }
    return N.parseLocal(text, catalog, suppliers, new Date());
  }

  function act(result, text) {
    const intent = result.intent;
    const clarify = result.clarify;
    // While an order waits for its yes, anything unclear repeats the question.
    const unclear = () => {
      say(result.confidence > 0 && result.reply ? result.reply : t('garbled'));
      if (pending && pending.step === 'send') say(t('yesOrNo'));
    };

    if (clarify && clarify.type === 'unknown_item') return say(t('unknown'));
    const itemIntent = ['add', 'order_one', 'received'].includes(intent);
    if (!(result.confidence >= 0.7) && !(clarify && itemIntent)) return unclear();

    if (itemIntent) {
      const raw = (result.items || []).map((r) => Object.assign({}, r));
      // The on-device parser reports doubt per item; the model reports it once.
      if (clarify && raw[0] && !raw.some((r) => r.options)) {
        if (clarify.type === 'qty') Object.assign(raw[0], { qty: null, options: clarify.options });
        if (clarify.type === 'unit' && clarify.options.length > 1) raw[0].unitOptions = clarify.options.slice(0, 2).map((u) => N.unitOf(N.norm(u)) || u);
      }
      const drafts = raw.map(toDraft);
      if (clarify && clarify.type === 'item') {
        const doubted = N.matchItem(clarify.options[0] || '', catalog);
        drafts.forEach((d) => { if (d && (!doubted || d.name === doubted.item.name)) d.unsure = true; });
      }
      // A medicine strength the speaker did say must never be dropped.
      if (drafts.length === 1 && drafts[0] && !drafts[0].strength) drafts[0].strength = N.parseAmount(text).strength;
      if (!drafts.length) return unclear();
      if (drafts.some((d) => !d)) return say(t('unknown'));
      pending = null;
      const kind = intent === 'order_one' ? 'order' : intent;
      const named = N.matchSupplier(result.supplier || '', suppliers);
      // Ordering is one item at a time; several at once go to the list first.
      if (kind === 'order' && drafts.length > 1) return advance({ kind: 'add', queue: drafts });
      return advance({ kind, queue: drafts, supplier: named && named.name });
    }

    switch (intent) {
      case 'list': {
        pending = null;
        if (!S.list.length) return say(t('emptyList'));
        const rows = sortedList().map((e) => `${label(e)}${e.needed_by ? t('by', dayLabel(e.needed_by)) : ''}${e.orderedQty >= e.qty ? t('isOrdered') : ''}.`);
        return say([t('count', rows.length), ...rows].join(' '));
      }
      case 'order_list':
        pending = null;
        return orderList(result.supplier);
      case 'swap_supplier':
      case 'pick_supplier': {
        const supplier = N.matchSupplier(result.supplier || text, suppliers);
        if (!supplier) return unclear();
        const names = (result.items || []).map(toDraft).filter(Boolean).map((d) => d.name);
        if (pending && pending.step === 'pick') {
          const choice = pending.choices.find((c) => c.supplier.name === supplier.name);
          return choice ? chooseSupplier(pending.item, choice) : say(t('doesNotSell', supplier.name));
        }
        return swapSupplier(supplier.name, names);
      }
      case 'pay':
        return pending && pending.lines && result.payment ? choosePayment(result.payment) : say(t('nothingToChange'));
      case 'cancel':
        return pending ? cancel() : unclear();
      case 'switch_tab':
        return result.tab ? showTab(result.tab, true) : unclear();
      case 'switch_mode':
        return result.mode ? setMode(result.mode) : unclear();
      case 'confirm': // only the strict on-device "haan" may confirm anything
        return say(pending && pending.step === 'send' ? t('yesOrNo') : pending ? pending.question || t('garbled') : t('garbled'));
      default:
        return unclear();
    }
  }

  async function handle(text) {
    replies = [];
    shown = { qr: [], failed: [] };
    S.lang = N.detectLang(text) || S.lang;

    if (!/[a-z0-9ऀ-ॿ]/i.test(text)) say(t('garbled'));
    else if (N.mode(text)) setMode(N.mode(text));
    else if (N.tab(text)) showTab(N.tab(text), true);
    else if (!(pending && await answer(text))) act(await parse(text), text);

    const reply = replies.join(' ') || t('garbled');
    $('reply').textContent = reply;
    $('reply').classList.toggle('long', reply.length > 80);
    save();
    render();
    setState(pending ? 'ask' : 'done');
    speak(reply);
  }

  function submit(text) {
    const clean = String(text || '').trim();
    $('transcript').textContent = clean || '…';
    $('heard').hidden = false;
    setState('thinking');
    busy = busy.then(() => handle(clean)).catch((error) => {
      console.error(error);
      pending = null;
      $('reply').textContent = t('garbled');
      setState('done');
    });
  }

  /* ---------- speech out ---------- */
  function speak(text) {
    const synth = window.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    const want = S.lang === 'en' ? 'en' : 'hi';
    const voices = synth.getVoices();
    const lang = (v) => v.lang.replace('_', '-').toLowerCase();
    const voice = voices.find((v) => lang(v) === `${want}-in`) || voices.find((v) => lang(v).startsWith(want));
    if (!voice) return; // no suitable voice: the big text is the reply
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    synth.speak(utterance);
  }

  /* ---------- screen ---------- */
  let shown = { qr: [], failed: [] };
  const STATES = { idle: 'Taiyaar', listening: 'Sun raha hoon...', thinking: 'Soch raha hoon...', done: 'Ho gaya', ask: 'Jawab boliye' };
  function setState(state) {
    document.body.dataset.state = state;
    $('status').textContent = STATES[state];
  }

  function el(tag, attributes, ...children) {
    const node = document.createElement(tag);
    Object.entries(attributes || {}).forEach(([key, value]) => {
      if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
      else if (value !== null && value !== false && value !== undefined) node.setAttribute(key, value === true ? '' : value);
    });
    node.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
    return node;
  }
  const button = (text, onclick, kind) => el('button', { type: 'button', class: `button ${kind || ''}`, onclick }, text);
  const empty = (text) => el('p', { class: 'empty' }, text);
  const time = (at) => new Date(at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const shortLabel = (x) => label(x, 'hinglish');

  function showTab(name, spoken) {
    document.querySelectorAll('[data-view]').forEach((v) => { v.hidden = v.dataset.view !== name; });
    document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === name ? 'page' : 'false'));
    window.scrollTo(0, 0);
    if (spoken) say(t('showing', name.charAt(0).toUpperCase() + name.slice(1)));
  }

  function setMode(mode) {
    S.mode = mode;
    pending = null;
    log(`Mode: ${mode}`);
    say(t('modeOn', mode === 'clinic' ? 'Clinic' : 'Restaurant'));
    save();
    render();
  }

  const sortedList = () => [...S.list].sort((a, b) => (a.needed_by || '9999').localeCompare(b.needed_by || '9999'));

  function qrCard(order) {
    const supplier = supplierByName(order.supplier);
    const code = window.qrcode(0, 'M');
    code.addData(`upi://pay?pa=${supplier.upi}&pn=${encodeURIComponent(order.supplier)}&am=${order.total}&cu=INR`);
    code.make();
    const picture = el('div', { class: 'qr', role: 'img', 'aria-label': `UPI QR for ${order.total} rupees` });
    picture.innerHTML = code.createSvgTag({ cellSize: 4, margin: 8, scalable: true }); // generated locally
    return el('div', { class: 'card qr-card' }, picture, el('strong', { class: 'price' }, `₹${order.total}`), el('span', {}, `${order.supplier} · demo UPI`));
  }

  const backupLink = (order) => el('a', {
    class: 'button', href: order.link, target: '_blank', rel: 'noopener',
    onclick: () => setTimeout(() => { // the person sends it by hand from WhatsApp
      if (order.status !== 'failed') return;
      commitOrder(order);
      shown = { qr: order.payment === 'upi' ? [order.id] : [], failed: [] };
      save();
      render();
    }, 0),
  }, `WhatsApp se bhejo: ${order.supplier}`);

  function renderActions() {
    const p = pending;
    const nodes = [];
    const tap = (text, said, kind) => button(text, () => submit(said || text), kind);
    const row = (...buttons) => el('div', { class: 'row' }, buttons);
    if (p && p.step === 'pick') {
      p.choices.forEach((c, i) => nodes.push(el('button', { type: 'button', class: 'card supplier', onclick: () => submit(c.supplier.name) },
        el('span', { class: 'rank' }, String(i + 1)),
        el('span', { class: 'who' }, el('strong', {}, c.supplier.name), el('small', {}, `${c.supplier.delivery_time} · ${[c.supplier.upi && 'UPI', c.supplier.credit && 'Udhaar'].filter(Boolean).join(' / ')}`)),
        el('span', { class: 'price' }, `₹${c.price}`, el('small', {}, `/${p.item.unit}`)))));
    }
    if (p && p.lines) {
      nodes.push(el('div', { class: 'card' },
        p.lines.map((l) => el('div', { class: 'line' }, el('span', {}, shortLabel(l), el('small', {}, l.supplier)), el('strong', {}, `₹${l.amount}`))),
        el('div', { class: 'line total' }, el('span', {}, 'Kul'), el('strong', {}, `₹${sum(p.lines)}`))));
      if (p.step === 'payment') nodes.push(row(tap('UPI'), tap('Udhaar')));
      else nodes.push(row(tap('Haan'), tap('Nahi', null, 'secondary')));
    }
    if (p && (p.step === 'clinic' || p.step === 'item')) nodes.push(row(tap('Haan'), tap('Nahi', null, 'secondary')));
    S.orders.filter((o) => shown.failed.includes(o.id) && o.status === 'failed').forEach((o) => nodes.push(backupLink(o)));
    S.orders.filter((o) => shown.qr.includes(o.id)).forEach((o) => nodes.push(qrCard(o)));
    $('actions').replaceChildren(...nodes);
  }

  function badge(order) {
    if (order.received) return [['Received', 'ok']];
    if (order.status === 'sent') return [['Sent', 'ok'], [order.payment === 'upi' ? 'UPI' : 'Udhaar', 'pay']];
    if (order.status === 'sending') return [['Bhej raha hoon', 'warn']];
    return [['Nahi gaya', 'bad']];
  }

  function render() {
    document.body.dataset.mode = S.mode;
    document.querySelectorAll('[data-mode-button]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.modeButton === S.mode)));
    renderActions();

    $('list').replaceChildren(...(S.list.length ? sortedList().map((e) => el('div', { class: 'card entry' },
      el('div', {}, el('strong', {}, e.name + strengthText(e)), el('small', {}, e.needed_by ? `${dayLabel(e.needed_by, 'hinglish')} tak` : 'Koi date nahi')),
      el('div', { class: 'qty' }, el('strong', {}, amount(e, 'hinglish')),
        e.orderedQty > 0 && el('span', { class: 'badge ok' }, e.orderedQty >= e.qty ? 'Order ho gaya' : `${e.orderedQty} order hua`))))
      : [empty('List khali hai')]));
    $('list-count').textContent = S.list.length || '';

    const owed = {};
    S.ledger.forEach((r) => { owed[r.supplier] = money((owed[r.supplier] || 0) + r.amount); });
    const orders = S.orders.map((o) => el('div', { class: 'card order' },
      el('div', { class: 'line' }, el('strong', {}, o.supplier), el('strong', {}, `₹${o.total}`)),
      el('p', {}, o.items.map(shortLabel).join(' · ')),
      el('div', { class: 'line' }, el('small', {}, time(o.at)), el('span', {}, badge(o).map(([text, kind]) => el('span', { class: `badge ${kind}` }, text)))),
      o.status === 'failed' && backupLink(o)));
    const ledger = S.ledger.length && el('div', { class: 'card ledger' }, el('h3', {}, 'Udhaar khata'),
      S.ledger.map((r) => el('div', { class: 'line' }, el('span', {}, r.supplier, el('small', {}, time(r.at))), el('strong', {}, `₹${r.amount}`))),
      el('div', { class: 'line total' }, el('span', {}, 'Kul baaki'), el('strong', {}, `₹${money(Object.values(owed).reduce((a, b) => a + b, 0))}`)));
    $('orders').replaceChildren(...[...(orders.length ? orders : [empty('Abhi koi order nahi')]), ledger].filter(Boolean));

    $('history').replaceChildren(...(S.history.length
      ? S.history.map((h) => el('div', { class: 'event' }, el('time', {}, time(h.at)), el('span', {}, h.text)))
      : [empty('Abhi kuch nahi')]));
  }

  /* ---------- voice in ---------- */
  function setupBox() {
    const box = $('box');
    let timer = null;
    const flush = () => {
      clearTimeout(timer);
      const text = box.value.trim();
      box.value = '';
      if (text) submit(text);
    };
    box.addEventListener('focus', () => { if (window.speechSynthesis) window.speechSynthesis.cancel(); setState('listening'); });
    box.addEventListener('blur', () => { if (!box.value.trim() && document.body.dataset.state === 'listening') setState(pending ? 'ask' : 'idle'); });
    // Submit once the dictated text has stopped changing.
    box.addEventListener('input', () => {
      clearTimeout(timer);
      if (!box.value.trim()) return;
      setState('listening');
      timer = setTimeout(flush, IDLE_MS);
    });
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); flush(); } });
    $('again').addEventListener('click', () => { clearTimeout(timer); box.value = ''; box.focus(); setState('listening'); });
  }

  function setupMic() {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const mic = $('mic');
    if (!Recognition) return;
    mic.hidden = false;
    let active = null;
    mic.addEventListener('click', () => {
      if (active) return active.stop();
      if (window.speechSynthesis) window.speechSynthesis.cancel();
      $('box').blur();
      const recognition = new Recognition();
      recognition.lang = 'hi-IN';
      recognition.interimResults = true;
      let heard = '';
      let failed = null;
      recognition.onresult = (event) => {
        heard = Array.from(event.results).map((r) => r[0].transcript).join(' ');
        $('transcript').textContent = heard;
        $('heard').hidden = false;
      };
      recognition.onerror = (event) => { failed = event.error; };
      recognition.onend = () => {
        active = null;
        mic.textContent = 'Browser mic';
        if (['not-allowed', 'service-not-allowed', 'audio-capture', 'network'].includes(failed)) {
          $('reply').textContent = 'Mic nahi chala. Box mein Wispr se boliye.';
          setState('idle');
        } else submit(heard);
      };
      try {
        recognition.start();
        active = recognition;
        mic.textContent = 'Rok do';
        setState('listening');
      } catch { setState('idle'); }
    });
  }

  async function start() {
    [catalog, suppliers] = await Promise.all(['data/catalog.json', 'data/suppliers.json'].map((url) => fetch(url).then((r) => r.json())));
    // A reload during sending leaves orders unresolved: show them as not sent.
    S.orders.forEach((o) => {
      if (o.status === 'sending') Object.assign(o, { status: 'failed', link: `https://wa.me/?text=${encodeURIComponent(o.message)}` });
    });
    document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
    document.querySelectorAll('[data-mode-button]').forEach((b) => b.addEventListener('click', () => {
      replies = [];
      setMode(b.dataset.modeButton);
      $('reply').textContent = replies.join(' ');
    }));
    $('reset').addEventListener('click', () => {
      if (!window.confirm('Sab data mita dein?')) return;
      S = blank();
      pending = null;
      shown = { qr: [], failed: [] };
      $('heard').hidden = true;
      $('reply').textContent = 'Boliye: “Add 5 kg tomato”';
      save();
      render();
    });
    if (window.speechSynthesis) window.speechSynthesis.getVoices(); // warm up the voice list
    setupBox();
    setupMic();
    showTab('bolo');
    render();
    setState('idle');
    $('box').disabled = false;
  }

  start().catch((error) => {
    console.error(error);
    $('reply').textContent = 'App load nahi hua. Page refresh karein.';
  });
})();
