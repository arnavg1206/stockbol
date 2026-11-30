/* StockBol client. Speech is interpreted by /api/parse (or nlu.js); every decision is made here. */
(function () {
  'use strict';

  const N = window.NLU;
  const { el, button, autoSubmit, keyMissing } = window.UI;
  const L = (key, ...args) => window.I18N.t(key, ...args);
  const FIRST = 'stockbol.v1';
  const ACCOUNTS = 'stockbol.accounts'; // {keys:[one store per account], active, language}
  const $ = (id) => document.getElementById(id);

  let baseCatalog = [];
  let sampleSuppliers = [];
  let catalog = []; // base items plus the ones the user's suppliers added
  let suppliers = [];
  let editingSupplier = false;
  let demoNumber = ''; // for sample suppliers, from /api/demo
  let demoUnset = false; // the server answered that it has none
  let pending = null; // the one question currently waiting for an answer
  let replies = [];
  let busy = Promise.resolve();

  const blank = () => ({ profile: null, suppliers: [], items: [], mode: 'restaurant', language: null, list: [], orders: [], history: [], lastItem: null, chat: [], open: null, batch: null });
  const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
  const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode */ } };
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  // Accounts live side by side on this phone, with no password. STORE is null when logged out.
  const meta = read(ACCOUNTS) || { keys: (read(FIRST) || {}).profile ? [FIRST] : [], active: FIRST };
  let STORE = meta.active;
  let S = Object.assign(blank(), (STORE && read(STORE)) || {});
  S.language = S.language || meta.language || 'hinglish';
  window.I18N.code = S.language;
  const OPEN_FOR = 10 * 60 * 1000; // how long an unanswered question survives a reload
  function save() {
    meta.language = S.language;
    S.open = pending && { pending, at: Date.now() };
    if (STORE) {
      write(STORE, S);
      if (S.profile && !meta.keys.includes(STORE)) meta.keys.push(STORE);
    }
    write(ACCOUNTS, meta);
    scheduleSync();
  }
  // A new account gets its own store the moment it is first saved.
  function claim() {
    if (STORE) return;
    STORE = meta.keys.length ? `${FIRST}.${uid()}` : FIRST;
    meta.active = STORE;
  }
  function switchAccount(key) {
    meta.active = key;
    write(ACCOUNTS, meta);
    localStorage.removeItem('stockbol.setup');
    window.location.reload();
  }
  const otherAccounts = () => meta.keys.filter((key) => key !== STORE)
    .map((key) => Object.assign({ key }, (read(key) || {}).profile)).filter((a) => a.business);
  const log = (text) => {
    S.history.unshift({ at: Date.now(), text });
    S.history.length = Math.min(S.history.length, 300);
  };

  /* ---------- the same account on several devices ---------- */
  // meta.cloud[store] = {phone, token, version}; "<store>.base" is the copy last agreed with the server.
  const cloud = () => (STORE && meta.cloud && meta.cloud[STORE]) || null;
  let syncTimer = null;
  let syncing = null;
  let syncFailed = false;
  const scheduleSync = () => {
    if (!cloud()) return;
    clearTimeout(syncTimer);
    syncTimer = setTimeout(sync, 800);
  };

  async function callAccount(body) {
    try {
      const response = await fetch('/api/account', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(12000),
      });
      const data = await response.json().catch(() => ({}));
      return { status: response.status, data };
    } catch { return { status: 0, data: {} }; }
  }

  // Resolves true once this device and the server agree.
  function sync() {
    if (!cloud()) return Promise.resolve(false);
    syncing = syncing || exchange().finally(() => { syncing = null; });
    return syncing;
  }

  async function exchange() {
    const store = STORE;
    for (let attempt = 0; attempt < 3; attempt++) {
      const link = cloud();
      // Wait while a form holds on to the current data.
      if (!link || STORE !== store || editingSupplier || document.body.hasAttribute('data-setup')) return false;
      const base = read(`${store}.base`);
      const mine = window.Sync.snapshot(S);
      const changed = !base || !window.Sync.equal(base, mine);
      const { status, data } = await callAccount(changed
        ? { action: 'save', token: link.token, version: link.version, data: mine }
        : { action: 'load', token: link.token, version: link.version });
      if (STORE !== store) return false;
      syncFailed = status !== 200;
      if (status === 401) { // the account was deleted elsewhere, or the session ran out
        delete meta.cloud[store];
        write(ACCOUNTS, meta);
        showReply(L('Login khatam ho gaya. Profile button se dobara login karein.'));
        return false;
      }
      if (status !== 200) return false; // offline: the next change or visit tries again
      if (changed && !data.conflict) {
        link.version = data.version;
        write(`${store}.base`, mine);
        write(ACCOUNTS, meta);
        if (window.Sync.equal(mine, window.Sync.snapshot(S))) return true;
        continue;
      }
      if (!changed && data.unchanged) return true;
      // The server has something newer. Take it in between two spoken commands, never during one.
      await (busy = busy.then(() => {
        if (STORE !== store || editingSupplier) return;
        takeIn(window.Sync.merge(read(`${store}.base`), window.Sync.snapshot(S), data.data), data.data);
        link.version = data.version;
        write(ACCOUNTS, meta);
      }));
    }
    return false;
  }

  function takeIn(merged, theirs) {
    const before = window.Sync.snapshot(S);
    write(`${STORE}.base`, theirs);
    if (window.Sync.equal(before, merged)) return;
    // An order waiting for "haan" may be built on what just changed.
    if (['list', 'orders', 'suppliers'].some((f) => !window.Sync.equal(before[f], merged[f]))) { pending = null; shown = []; undo = null; understood = []; }
    Object.assign(S, merged);
    refresh();
    translatePage();
    $('board-name').textContent = S.profile.business;
    S.open = pending && { pending, at: Date.now() };
    write(STORE, S);
    render();
    showChat();
    setState(pending ? 'ask' : 'idle');
  }

  const showReply = (text) => { $('reply').textContent = text; };

  function link(phone, token, version) {
    meta.cloud = meta.cloud || {};
    meta.cloud[STORE] = { phone, token, version };
  }

  // This device gets a copy of an account that already exists on the server.
  async function logIn(phone, pin) {
    const { status, data } = await callAccount({ action: 'login', phone, pin });
    if (status !== 200) return data.error || 'Server se connect nahi ho paya. Dobara try karein.';
    const existing = Object.keys(meta.cloud || {}).find((key) => meta.cloud[key].phone === phone);
    STORE = existing || (meta.keys.length ? `${FIRST}.${uid()}` : FIRST);
    meta.active = STORE;
    const local = read(STORE) || blank();
    const merged = window.Sync.merge(read(`${STORE}.base`), window.Sync.snapshot(local), data.data);
    S = Object.assign(blank(), existing ? merged : data.data);
    link(phone, data.token, data.version);
    write(`${STORE}.base`, data.data);
    write(STORE, S);
    if (!meta.keys.includes(STORE)) meta.keys.push(STORE);
    meta.language = S.language;
    switchAccount(STORE);
    return null;
  }

  // Gives the account on this device a login, and uploads it.
  async function register(phone, pin) {
    const mine = window.Sync.snapshot(S);
    const { status, data } = await callAccount({ action: 'register', phone, pin, data: mine });
    if (status !== 200) return data.error || 'Server se connect nahi ho paya. Dobara try karein.';
    link(phone, data.token, data.version);
    write(`${STORE}.base`, mine);
    save();
    enter();
    return null;
  }

  function showLogin(mode) {
    const back = S.profile ? enter : () => showSetup(false);
    pending = null;
    document.body.dataset.setup = '';
    $('board-name').textContent = 'StockBol';
    $('box').disabled = true;
    showTab('setup');
    window.Setup.loginForm($('setup'), {
      mode,
      onSubmit: mode === 'register' ? register : logIn,
      onCancel: back,
      cancelText: mode === 'register' ? 'Baad mein' : 'Wapas',
    });
  }

  function forget(key) {
    localStorage.removeItem(key);
    localStorage.removeItem(`${key}.base`);
    meta.keys = meta.keys.filter((k) => k !== key);
    if (meta.cloud) delete meta.cloud[key];
  }

  // With a login the data is safe on the server, so logging out takes it off this device.
  async function logOut() {
    if (cloud()) {
      const saved = await sync();
      if (!saved && !window.confirm(L('Kuch badlav abhi server pe save nahi hue. Phir bhi log out karein?'))) return;
      forget(STORE);
    }
    switchAccount(null);
  }

  async function deleteAccount() {
    const online = cloud();
    const question = online ? '{0} ka account har phone se delete ho jayega. Pakka?' : '{0} ka saara data mit jayega. Pakka?';
    if (!window.confirm(L(question, S.profile.business))) return;
    if (online) {
      const { status, data } = await callAccount({ action: 'delete', token: online.token });
      if (status !== 200 && status !== 401) { window.alert(L(data.error || 'Server se connect nahi ho paya. Dobara try karein.')); return; }
    }
    forget(STORE);
    switchAccount(null);
  }

  /* ---------- words ---------- */
  const item = (name) => catalog.find((c) => c.name === name) || { name, en: name, hi: name, mr: name, unit: 'piece', max: null };
  // "Tomatoes" or "टमाटर" saved as its own item earlier is the known item "Tamatar".
  function foldDuplicates() {
    const names = new Map();
    S.items = S.items.filter((own) => {
      const known = N.wholeItem(own.name.replace(/\(.*?\)/g, ''), baseCatalog);
      if (known) names.set(own.name, known.name);
      return !known;
    });
    if (!names.size) return;
    [S.list, ...S.suppliers.map((s) => s.items), ...S.orders.map((o) => o.items)].forEach((rows) => rows.forEach((row) => {
      if (names.has(row.name)) row.name = names.get(row.name);
    }));
  }
  function refresh() {
    if (baseCatalog.length) foldDuplicates();
    catalog = baseCatalog.concat(S.items);
    suppliers = S.suppliers;
  }
  const MODES = { restaurant: 'Restaurant', clinic: 'Clinic', shop: 'Shop' };
  const itemName = (name, lang = S.language) => (lang === 'hinglish' ? name : item(name)[lang] || name);
  const UNIT_HI = { kg: 'किलो', litre: 'लीटर', packet: 'पैकेट', strip: 'स्ट्रिप', bottle: 'बोतल', box: 'डिब्बा', dozen: 'दर्जन', piece: 'पीस' };
  const UNIT_MR = { kg: 'किलो', litre: 'लिटर', packet: 'पाकीट', strip: 'स्ट्रिप', bottle: 'बाटली', box: 'डबा', dozen: 'डझन', piece: 'नग' };
  const unitName = (unit, qty, lang = S.language) => {
    if (lang === 'hi') return UNIT_HI[unit] || unit;
    if (lang === 'mr') return UNIT_MR[unit] || unit;
    if (unit === 'kg' || unit === 'g' || qty === 1) return unit;
    return unit === 'box' ? 'boxes' : unit + 's';
  };
  const amount = (x, lang) => (x.qty ? `${x.qty} ${unitName(x.unit, x.qty, lang)}` : L('qty baaki'));
  const strengthText = (x) => (x.strength ? ` ${x.strength}` : '');
  // "Tamatar 5 kg" or "Paracetamol 500 mg, 10 strips"
  const label = (x, lang) => `${itemName(x.name, lang)}${x.strength ? ` ${x.strength},` : ''} ${x.qty ? amount(x, lang) : `(${amount(x, lang)})`}`;
  const round = (n) => Math.round(n * 100) / 100;

  const LOCALE = { hinglish: 'en-IN', en: 'en-IN', hi: 'hi-IN', mr: 'mr-IN' };
  function dayLabel(iso, lang = S.language) {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const date = new Date(iso + 'T00:00:00');
    const days = Math.round((date - today) / 86400000);
    if (days === 0) return { en: 'today', hi: 'आज', mr: 'आज' }[lang] || 'aaj';
    if (days === 1) return { en: 'tomorrow', hi: 'कल', mr: 'उद्या' }[lang] || 'kal';
    const locale = LOCALE[lang];
    if (days > 1 && days < 7) return date.toLocaleDateString(locale, { weekday: 'long' });
    return date.toLocaleDateString(locale, { day: 'numeric', month: 'short' });
  }

  // [Hinglish, English, Hindi, Marathi]
  const TEXT = {
    garbled: ['Samajh nahi aaya, phir se boliye.', 'Sorry, I did not get that. Please say it again.', 'समझ नहीं आया, फिर से बोलिए।', 'समजलं नाही, पुन्हा बोला.'],
    unknown: ['Yeh kya hai? Naam dobara boliye.', 'What is that? Please say the name again.', 'यह क्या है? नाम दोबारा बोलिए।', 'हे काय आहे? नाव पुन्हा सांगा.'],
    didYouSay: [(n) => `Aapne ${n.toLowerCase()} bola?`, (n) => `Did you say ${n.toLowerCase()}?`, (n) => `आपने ${n} बोला?`, (n) => `तुम्ही ${n} म्हणालात?`],
    howMuch: ['Kitna chahiye?', 'How much do you need?', 'कितना चाहिए?', 'किती हवं?'],
    howStrong: ['Kitne mg?', 'How many mg?', 'कितने mg?', 'किती mg?'],
    either: [(a, b) => `${a} ya ${b}?`, (a, b) => `${a} or ${b}?`, (a, b) => `${a} या ${b}?`, (a, b) => `${a} की ${b}?`],
    correct: [(l) => `${l}. Sahi hai?`, (l) => `${l}. Is that right?`, (l) => `${l}। सही है?`, (l) => `${l}. बरोबर आहे?`],
    added: [
      (x) => (x.needed_by ? `${label(x)}, ${dayLabel(x.needed_by)} tak. Add ho gaya.` : `${label(x)} add ho gaya.`),
      (x) => (x.needed_by ? `${label(x)}, by ${dayLabel(x.needed_by)}. Added.` : `${label(x)} added.`),
      (x) => (x.needed_by ? `${label(x)}, ${dayLabel(x.needed_by)} तक। ऐड हो गया।` : `${label(x)} ऐड हो गया।`),
      (x) => (x.needed_by ? `${label(x)}, ${dayLabel(x.needed_by)} पर्यंत. ॲड झालं.` : `${label(x)} ॲड झालं.`),
    ],
    nowTotal: [(x) => `${itemName(x.name)}${strengthText(x)} ab ${amount(x)}.`, (x) => `${itemName(x.name)}${strengthText(x)} is now ${amount(x)}.`, (x) => `${itemName(x.name)}${strengthText(x)} अब ${amount(x)}।`, (x) => `${itemName(x.name)}${strengthText(x)} आता ${amount(x)}.`],
    emptyList: ['List khali hai.', 'The list is empty.', 'लिस्ट खाली है।', 'यादी रिकामी आहे.'],
    allOrdered: ['Sab order ho chuka hai.', 'Everything is already ordered.', 'सब ऑर्डर हो चुका है।', 'सगळं ऑर्डर झालं आहे.'],
    count: [(n) => `List mein ${n} ${n === 1 ? 'cheez hai' : 'cheezein hain'}.`, (n) => `${n} ${n === 1 ? 'item' : 'items'} on the list.`, (n) => `लिस्ट में ${n} ${n === 1 ? 'चीज़ है' : 'चीज़ें हैं'}।`, (n) => `यादीत ${n} ${n === 1 ? 'वस्तू आहे' : 'वस्तू आहेत'}.`],
    by: [(d) => `, ${d} tak`, (d) => `, by ${d}`, (d) => `, ${d} तक`, (d) => `, ${d} पर्यंत`],
    isOrdered: [' (order ho gaya)', ' (ordered)', ' (ऑर्डर हो गया)', ' (ऑर्डर झाली)'],
    line: [(l, s) => `${l}, ${s} se.`, (l, s) => `${l}, from ${s}.`, (l, s) => `${l}, ${s} से।`, (l, s) => `${l}, ${s} कडून.`],
    single: [(s, l) => `${s}, ${l}.`, (s, l) => `${s}, ${l}.`, (s, l) => `${s}, ${l}।`, (s, l) => `${s}, ${l}.`],
    noSupplier: [(n) => `${n} ke liye supplier nahi mila.`, (n) => `No supplier found for ${n}.`, (n) => `${n} के लिए सप्लायर नहीं मिला।`, (n) => `${n} साठी पुरवठादार सापडला नाही.`],
    doesNotSell: [(s) => `${s} yeh nahi bechte.`, (s) => `${s} does not sell this.`, (s) => `${s} यह नहीं बेचते।`, (s) => `${s} हे विकत नाहीत.`],
    confirmOrder: ['Order karun?', 'Shall I order?', 'ऑर्डर करूँ?', 'ऑर्डर करू?'],
    yesOrNo: ['Order karun? Haan ya nahi.', 'Shall I order? Yes or no.', 'ऑर्डर करूँ? हाँ या नहीं।', 'ऑर्डर करू? हो की नाही.'],
    cancelled: ['Theek hai, cancel kar diya.', 'Okay, cancelled.', 'ठीक है, कैंसल कर दिया।', 'ठीक आहे, रद्द केलं.'],
    ready: [
      (n) => `${n} order taiyaar. Button dabakar WhatsApp se bhejiye.`,
      (n) => `${n} ${n === 1 ? 'order is' : 'orders are'} ready. Tap the button to send on WhatsApp.`,
      (n) => `${n} ऑर्डर तैयार। बटन दबाकर WhatsApp से भेजिए।`,
      (n) => `${n} ऑर्डर तयार. बटण दाबून WhatsApp ने पाठवा.`,
    ],
    arrived: [(n) => `${n} aa gaya, list se hata diya.`, (n) => `${n} received, removed from the list.`, (n) => `${n} आ गया, लिस्ट से हटा दिया।`, (n) => `${n} आलं, यादीतून काढलं.`],
    removed: [(n) => `${n} list se delete kar diya.`, (n) => `Deleted ${n} from the list.`, (n) => `${n} लिस्ट से डिलीट कर दिया।`, (n) => `${n} यादीतून डिलीट केलं.`],
    notListed: [(n) => `${n} list mein nahi hai.`, (n) => `${n} is not on the list.`, (n) => `${n} लिस्ट में नहीं है।`, (n) => `${n} यादीत नाही.`],
    addSupplier: ['Pehle supplier jodiye.', 'Add a supplier first.', 'पहले सप्लायर जोड़िए।', 'आधी पुरवठादार जोडा.'],
    webTodo: [(n) => `${n} order website pe karna hai.`, (n) => `${n} ${n === 1 ? 'order' : 'orders'} to place on the website.`, (n) => `${n} ऑर्डर वेबसाइट पर करना है।`, (n) => `${n} ऑर्डर वेबसाइटवर करायची आहे.`],
    nothingToChange: ['Pehle order boliye.', 'Start an order first.', 'पहले ऑर्डर बोलिए।', 'आधी ऑर्डर सांगा.'],
    modeOn: [(m) => `${m} mode on.`, (m) => `${m} mode on.`, (m) => `${m} मोड चालू।`, (m) => `${m} मोड सुरू.`],
    showing: [(t) => `${t} dikha raha hoon.`, (t) => `Showing ${t}.`, (t) => `${t} दिखा रहा हूँ।`, (t) => `${t} दाखवत आहे.`],
  };
  Object.assign(TEXT, {
    batchAdded: [(n, l) => `${n} ${n === 1 ? 'cheez' : 'cheezein'} add: ${l}.`, (n, l) => `${n} ${n === 1 ? 'item' : 'items'} added: ${l}.`, (n, l) => `${n} ${n === 1 ? 'चीज़' : 'चीज़ें'} ऐड: ${l}।`, (n, l) => `${n} वस्तू ॲड: ${l}.`],
    howMuchMark: ['kitna?', 'how much?', 'कितना?', 'किती?'],
    listedFirst: [(n) => `${n} list mein daal diya.`, (n) => `${n} is on the list.`, (n) => `${n} लिस्ट में डाल दिया।`, (n) => `${n} यादीत टाकलं.`],
    orderAll: ['Sab order karun?', 'Shall I order everything?', 'सब ऑर्डर करूँ?', 'सगळं ऑर्डर करू?'],
    rushSaid: [(w, l) => `Aapne bola ${w} chahiye: ${l}`, (w, l) => `You need this ${w}: ${l}`, (w, l) => `आपने बोला ${w} चाहिए: ${l}`, (w, l) => `तुम्ही सांगितलं ${w} हवं: ${l}`],
    rushOnly: ['Order karun? Ya aur kuch bhi chahiye?', 'Shall I order? Or do you need anything else too?', 'ऑर्डर करूँ? या और कुछ भी चाहिए?', 'ऑर्डर करू? की आणखी काही हवं?'],
    rushMore: [(l) => `List mein aur bhi hai: ${l}. Sirf yeh order karun, ya poori list? Aur kuch chahiye toh boliye.`, (l) => `Also on the list: ${l}. Shall I order only these, or the whole list? Say if you need more.`, (l) => `लिस्ट में और भी है: ${l}। सिर्फ़ यह ऑर्डर करूँ, या पूरी लिस्ट? और कुछ चाहिए तो बोलिए।`, (l) => `यादीत आणखी आहे: ${l}. फक्त हे ऑर्डर करू, की पूर्ण यादी? आणखी काही हवं तर सांगा.`],
    rushAll: [(l) => `Poori list: ${l}. Order karun?`, (l) => `Whole list: ${l}. Shall I order?`, (l) => `पूरी लिस्ट: ${l}। ऑर्डर करूँ?`, (l) => `पूर्ण यादी: ${l}. ऑर्डर करू?`],
    rushKept: ['Theek hai, sirf yeh. Order karun?', 'Okay, only these. Shall I order?', 'ठीक है, सिर्फ़ यह। ऑर्डर करूँ?', 'ठीक आहे, फक्त हे. ऑर्डर करू?'],
    noQtyOrder: [(n) => `${n} ki quantity baaki hai, order mein nahi.`, (n) => `${n} has no quantity yet, so it is not in the order.`, (n) => `${n} की मात्रा बाकी है, ऑर्डर में नहीं।`, (n) => `${n} चं प्रमाण बाकी आहे, ऑर्डरमध्ये नाही.`],
    noOrder: ['Theek hai, order nahi kar raha.', 'Okay, not ordering.', 'ठीक है, ऑर्डर नहीं कर रहा।', 'ठीक आहे, ऑर्डर करत नाही.'],
    notUnderstood: [(n) => `${n} samajh nahi aaya.`, (n) => `Did not understand ${n}.`, (n) => `${n} समझ नहीं आया।`, (n) => `${n} समजलं नाही.`],
    needsYes: [(l) => `${l} dawai hai: "haan" bolne par hi add hogi.`, (l) => `${l} is a medicine: it is added only when you say yes.`, (l) => `${l} दवा है: "हाँ" बोलने पर ही ऐड होगी।`, (l) => `${l} औषध आहे: "हो" म्हटल्यावरच ॲड होईल.`],
    howMuchOf: [(n) => `${n}: kitna chahiye?`, (n) => `${n}: how much do you need?`, (n) => `${n}: कितना चाहिए?`, (n) => `${n}: किती हवं?`],
    stillOpen: [(l) => `Abhi add nahi hua: ${l}.`, (l) => `Not added yet: ${l}.`, (l) => `अभी ऐड नहीं हुआ: ${l}।`, (l) => `अजून ॲड झालं नाही: ${l}.`],
    leftBlank: [(n) => `Theek hai, ${n} ki quantity baaki rakhi.`, (n) => `Okay, left the quantity of ${n} blank.`, (n) => `ठीक है, ${n} की मात्रा बाकी रखी।`, (n) => `ठीक आहे, ${n} चं प्रमाण बाकी ठेवलं.`],
  });
  function t(key, ...args) {
    const entry = TEXT[key][{ hinglish: 0, en: 1, hi: 2, mr: 3 }[S.language]];
    return typeof entry === 'function' ? entry(...args) : entry;
  }
  const say = (text) => replies.push(text);

  /* ---------- checking one spoken item before it is saved or ordered ---------- */
  // A new name the model places in a category some supplier covers ("dragon fruit") joins the item list.
  function learn(raw) {
    const alias = N.norm(raw.name);
    // The model names a category only for a real product, so it is kept even if no supplier sells it yet.
    if (!alias || alias.length > 40 || !raw.category) return null;
    const name = raw.name.trim().replace(/^./, (c) => c.toUpperCase());
    const found = { name, en: name, hi: name, mr: name, category: raw.category, aliases: [alias], max: null, fuzzy: false,
      domain: raw.category === 'medicines' ? 'clinic' : S.profile.type,
      unit: N.unitOf(N.norm(raw.unit || '')) || (['dairy', 'medicines'].includes(raw.category) ? 'packet' : 'kg') };
    S.items.push(found);
    refresh();
    return { item: found, exact: true };
  }

  function toDraft(raw) {
    // The whole name must match: "cherry tomatoes" is not Tamatar, nor "dragon fruit" some other fruit.
    const found = raw.name ? N.matchItem(raw.name, catalog) : null;
    const whole = found && found.start === 0 && found.end === N.norm(raw.name).split(' ').length;
    const match = whole ? found : raw.name ? learn(raw) || (raw.category ? null : found) : null;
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
      if (info.max && d.qty > info.max && !d.qtyOk) {
        return ask('qty', flow, t('either', ...[d.qty / 10, d.qty].map((q) => `${q} ${unitName(d.unit, q)}`)));
      }
      if ((S.mode === 'clinic' || info.domain === 'clinic') && !d.confirmed) return ask('clinic', flow, t('correct', label(d)));

      flow.queue.shift();
      if (flow.kind === 'order') return orderOne(d, flow.supplier);
      commitAdd(d);
      mark(d, 'added');
    }
    if (flow.kind === 'add') finishBatch();
  }

  /* ---------- needed soon ---------- */
  // S.rush = {at, when:{kind, n}, names, asked}: what was asked for urgently, until it is ordered or dropped.
  const rush = () => (S.rush && Date.now() - S.rush.at < 10 * 60 * 1000 ? S.rush : null);
  const rushDue = () => Boolean(rush() && !S.rush.asked);
  const noteRush = (when, names) => {
    const old = rush();
    S.rush = { at: Date.now(), when: when || old.when, names: [...new Set([...(old ? old.names : []), ...names])], asked: false };
  };
  const rushFor = (name) => (rush() && S.rush.names.includes(name) ? S.rush.when : null);
  // [Hinglish, English, Hindi, Marathi]
  function whenText({ kind, n }, lang = S.language) {
    const i = { hinglish: 0, en: 1, hi: 2, mr: 3 }[lang] || 0;
    if (kind === 'hours') return [`${n} ghante mein`, `within ${n} ${n === 1 ? 'hour' : 'hours'}`, `${n} घंटे में`, `${n} तासात`][i];
    if (kind === 'minutes') return [`${n} minute mein`, `within ${n} minutes`, `${n} मिनट में`, `${n} मिनिटांत`][i];
    if (kind === 'tonight') return ['aaj raat tak', 'by tonight', 'आज रात तक', 'आज रात पर्यंत'][i];
    if (kind === 'today') return ['aaj hi', 'today', 'आज ही', 'आजच'][i];
    return ['jaldi se jaldi', 'as soon as possible', 'जल्दी से जल्दी', 'लवकरात लवकर'][i];
  }
  const listed = (lines) => lines.map((l) => label(l)).join(', ');
  // What was asked for, what else is waiting, and one question. Nothing is ordered without "haan".
  function askRush() {
    S.rush.asked = true;
    if (!suppliers.length) return say(t('addSupplier'));
    const ready = pending && pending.step === 'send' && !pending.once ? pending.lines.filter((l) => rushFor(l.name)) : [];
    const { lines: all, notes } = orderLines();
    const mine = ready.concat(all.filter((l) => rushFor(l.name) && !ready.some((r) => r.name === l.name)))
      .map((l) => Object.assign({}, l, { rush: S.rush.when, needed_by: N.isoDate(new Date()) }));
    if (!mine.length) { if (notes.length) say(notes.join(' ')); return undefined; }
    const others = all.filter((l) => !mine.some((m) => m.name === l.name));
    replies = replies.filter((r) => ![t('confirmOrder'), t('orderAll')].includes(r));
    const question = others.length ? t('rushMore', listed(others)) : t('rushOnly');
    pending = { step: 'send', urgent: true, lines: mine, others, question };
    mine.forEach((l) => {
      let entry = findEntry(l);
      if (!entry) {
        entry = { id: uid(), name: l.name, qty: l.qty, unit: l.unit, strength: l.strength, needed_by: l.needed_by, orderedQty: 0 };
        S.list.push(entry);
      }
      entry.urgent = S.rush.when;
    });
    if (notes.length) say(notes.join(' '));
    say(t('rushSaid', whenText(S.rush.when), mine.map(lineText).join(' ')));
    return say(question);
  }

  /* ---------- everything said in one sentence ---------- */
  // S.batch = {at, orderNow, items:[draft + {bid, state}]}, state: 'held' (needs an answer), 'added', 'noqty'.
  const BATCH_KEPT = 10 * 60 * 1000;
  const batch = () => (S.batch && Date.now() - S.batch.at < BATCH_KEPT ? S.batch : null);
  const mark = (d, state) => {
    const saved = batch() && S.batch.items.find((x) => x.bid === d.bid);
    if (saved) Object.assign(saved, d, { state });
  };
  const inState = (state) => (batch() ? S.batch.items.filter((d) => d.state === state) : []);
  const clinicCheck = (d) => (S.mode === 'clinic' || item(d.name).domain === 'clinic') && !d.confirmed;
  // Why an item cannot be saved without asking. A missing quantity alone is not a reason.
  function doubtful(d) {
    const info = item(d.name);
    if (d.unsure || d.unitOptions || (d.options && d.options.length > 1) || clinicCheck(d) || (info.needsStrength && !d.strength)) return true;
    if (!d.qty) return false;
    const grams = d.unit === 'g' && info.unit === 'kg';
    return (d.unit && !grams && d.unit !== info.unit && !d.unitOk) || (info.max && !grams && d.qty > info.max && !d.qtyOk);
  }
  function settle(d) { // fill in the usual unit, grams to kilos
    const info = item(d.name);
    if (d.unit === 'g' && info.unit === 'kg' && d.qty) Object.assign(d, { qty: d.qty / 1000, unit: 'kg' });
    if (!d.unit && d.qty) d.unit = info.unit;
    return d;
  }
  function addBlank(d) {
    S.lastItem = d.name;
    if (!S.list.some((e) => e.name === d.name && !e.qty)) {
      S.list.push({ id: uid(), name: d.name, qty: null, unit: d.unit || item(d.name).unit, strength: d.strength, needed_by: d.needed_by, orderedQty: 0 });
      log(L('Add: {0}', label(Object.assign({}, d, { qty: null }))));
    }
    mark(d, 'noqty');
  }
  const brief = (d) => {
    const name = itemName(d.name);
    const spoken = ['hi', 'mr'].includes(S.language) ? name : name.replace(/\b[A-Z](?=[a-z])/g, (c) => c.toLowerCase());
    return `${spoken}${strengthText(d)} ${d.qty ? amount(d) : `(${t('howMuchMark')})`}`;
  };
  const summary = (items) => t('batchAdded', items.length, items.map(brief).join(', '));

  // Everything is written down before anything is asked. What is clear is saved at once.
  function addBatch(drafts, orderNow) {
    const earlier = inState('held').filter((old) => !drafts.some((d) => d.name === old.name));
    const items = drafts.map((d) => Object.assign(d, { bid: uid(), state: 'held' }));
    S.batch = { at: Date.now(), orderNow, items: items.concat(earlier).map((d) => Object.assign({}, d)) };
    const ready = items.filter((d) => !doubtful(d));
    const single = items.length === 1;
    ready.forEach((d) => {
      settle(d);
      if (!d.qty) return addBlank(d);
      if (single) commitAdd(d);
      else commitAdd(d, true);
      mark(d, 'added');
    });
    if (!single && ready.length) say(summary(ready));
    const held = items.filter(doubtful);
    if (held.length) return advance({ kind: 'add', queue: held });
    finishBatch();
  }

  // After the items: ask once about ordering, or else once about missing quantities.
  function finishBatch() {
    const b = batch();
    if (!b) return;
    const blank = inState('noqty').filter((d) => S.list.some((e) => e.name === d.name && !e.qty));
    if (blank.length === 1 && b.items.length === 1) say(t('listedFirst', itemName(blank[0].name)));
    if (rushDue()) b.askedOrder = true; // the urgent question takes the place of "order everything?"
    // Nothing can be ordered until a quantity is known: ask that first.
    const allBlank = blank.length && blank.length === b.items.length && !b.askedQty;
    if (allBlank && (b.orderNow !== 'no' || rushDue())) {
      b.askedQty = true;
      const question = t('howMuchOf', blank.map((d) => itemName(d.name)).join(', '));
      pending = { step: 'noqty', question, names: blank.map((d) => d.name), order: b.orderNow !== 'no' };
      return say(question);
    }
    if (b.orderNow !== 'no' && !b.askedOrder) {
      b.askedOrder = true;
      return askOrderAll();
    }
    if (blank.length && !b.askedQty) {
      b.askedQty = true;
      pending = { step: 'noqty', question: t('howMuch'), names: blank.map((d) => d.name) };
      if (b.items.length === 1) say(pending.question);
    }
  }

  function askOrderAll() {
    if (!suppliers.length) return say(t('addSupplier'));
    const { lines, notes } = orderLines();
    if (notes.length) say(notes.join(' '));
    if (!lines.length) return undefined;
    pending = { step: 'send', lines, once: true, question: t('orderAll') };
    return say(pending.question);
  }

  // "Jo bola wo karo": go ahead with what is known, without another question.
  function proceed(text) {
    const b = S.batch;
    if (N.orderNow(text).negated) {
      b.orderNow = 'no';
      if (pending && pending.once) pending = null;
    }
    const open = [];
    inState('held').forEach((d) => {
      const info = item(d.name);
      // Medicines still need their own "haan", and a strength is never guessed.
      if (clinicCheck(d) || (info.needsStrength && !d.strength)) return open.push(d);
      Object.assign(d, { unsure: false, unitOptions: null, qty: d.options ? null : d.qty, options: null, qtyOk: true, unitOk: true });
      settle(d);
      if (!d.qty) return addBlank(d);
      commitAdd(d, true);
      return mark(d, 'added');
    });
    b.askedQty = true; // not asked again
    if (!pending || pending.step !== 'send') pending = null;
    const done = b.items.filter((d) => d.state !== 'held');
    if (done.length) say(summary(done));
    const medicine = open.find((d) => d.qty && d.strength);
    if (medicine) {
      pending = { step: 'clinic', flow: { kind: 'add', queue: open }, question: t('correct', label(medicine)) };
      open.sort((x) => (x === medicine ? -1 : 1));
      return say(t('needsYes', label(medicine)));
    }
    if (open.length) return say(t('stillOpen', open.map((d) => itemName(d.name)).join(', ')));
    if (rushDue()) b.askedOrder = true;
    if (b.orderNow !== 'no' && !b.askedOrder) {
      b.askedOrder = true;
      return askOrderAll();
    }
    if (b.orderNow === 'no' && N.orderNow(text).negated) say(t('noOrder'));
    return undefined;
  }

  function readBack() {
    const rows = sortedList().map((e) => `${label(e)}${e.needed_by ? t('by', dayLabel(e.needed_by)) : ''}${e.qty && e.orderedQty >= e.qty ? t('isOrdered') : ''}.`);
    say(rows.length ? [t('count', rows.length), ...rows].join(' ') : t('emptyList'));
    const open = inState('held');
    if (open.length) say(t('stillOpen', open.map((d) => (d.qty ? label(d) : itemName(d.name))).join(', ')));
  }

  const sameEntry = (a, b) => a.name === b.name && (!b.strength || a.strength === b.strength);
  const findEntry = (d) => S.list.find((e) => sameEntry(e, d) && (!d.unit || e.unit === d.unit));

  function commitAdd(d, quiet) {
    S.lastItem = d.name;
    const speak = (text) => { if (!quiet) say(text); };
    // A line waiting for its quantity is filled in, not added again.
    const waitingFor = S.list.find((e) => e.name === d.name && !e.qty);
    if (waitingFor) {
      Object.assign(waitingFor, { qty: d.qty, unit: d.unit, strength: d.strength || waitingFor.strength, needed_by: d.needed_by || waitingFor.needed_by });
      speak(t('added', waitingFor));
      log(L('Add: {0}', label(d)));
      return;
    }
    let entry = S.list.find((e) => e.name === d.name && e.unit === d.unit && e.strength === d.strength);
    if (entry) {
      entry.qty = round(entry.qty + d.qty);
      if (d.needed_by && (!entry.needed_by || d.needed_by < entry.needed_by)) entry.needed_by = d.needed_by;
      speak(t('nowTotal', entry));
      log(L('Add: {0}', `${label(d)} (${amount(entry)})`));
    } else {
      entry = { id: uid(), name: d.name, qty: d.qty, unit: d.unit, strength: d.strength, needed_by: d.needed_by, orderedQty: 0 };
      S.list.push(entry);
      speak(t('added', entry));
      log(L('Add: {0}', label(d)));
    }
  }

  // Delivery tracking: each line of a sent order is ticked off as it arrives.
  const markArrived = (order, line) => {
    Object.assign(line, { received: true, receivedAt: Date.now() });
    order.received = order.items.every((i) => i.received);
  };
  // Takes a quantity that was ordered off the list, keeping anything added since.
  function takeOffList(line) {
    const entry = findEntry(line);
    if (!entry || !entry.orderedQty) return;
    const gone = Math.min(line.qty, entry.orderedQty);
    entry.orderedQty = round(entry.orderedQty - gone);
    entry.qty = round(entry.qty - gone);
    if (entry.qty <= 0) S.list = S.list.filter((e) => e !== entry);
  }

  // "Tamatar aa gaya": everything of that item has come.
  function receive(name) {
    S.lastItem = name;
    const due = S.orders.filter((o) => o.status === 'sent').flatMap((o) => o.items.filter((i) => i.name === name && !i.received).map((i) => [o, i]));
    if (!due.length && !S.list.some((e) => e.name === name)) return say(t('notListed', itemName(name)));
    S.list = S.list.filter((e) => e.name !== name);
    due.forEach(([order, line]) => markArrived(order, line));
    log(L('Mila: {0}', itemName(name)));
    say(t('arrived', itemName(name)));
  }

  function remove(name) {
    S.lastItem = name;
    if (!S.list.some((e) => e.name === name)) return say(t('notListed', itemName(name)));
    S.list = S.list.filter((e) => e.name !== name);
    log(L('List se delete: {0}', itemName(name)));
    say(t('removed', itemName(name)));
  }

  /* the same actions by tapping */
  function tapped() {
    undo = null;
    understood = [];
    S.batch = null;
    pending = null; // an order being prepared may include what just changed
    shown = [];
    save();
    render();
  }

  function arrive(order, line) {
    markArrived(order, line);
    takeOffList(line);
    log(L('Mila: {0}', `${label(line)} (${order.supplier})`));
    tapped();
  }

  function deleteEntry(entry) {
    if (!window.confirm(L('{0} list se delete karein?', itemName(entry.name)))) return;
    S.list = S.list.filter((e) => e !== entry);
    log(L('List se delete: {0}', itemName(entry.name)));
    tapped();
  }

  function deleteOrder(order) {
    const sent = order.status === 'sent';
    const note = sent && !order.received ? ` ${L('Supplier ko message ja chuka hai, woh cancel nahi hoga.')}` : '';
    if (!window.confirm(L('{0} ka order delete karein?', order.supplier) + note)) return;
    // What was ordered and has not come leaves the list with the order.
    if (sent) order.items.filter((i) => !i.received).forEach(takeOffList);
    S.orders = S.orders.filter((o) => o !== order);
    log(L('Order delete: {0}', order.supplier));
    tapped();
  }

  /* ---------- ordering ---------- */
  // A supplier item saved without a strength covers any strength; an exact one is preferred.
  const offerFor = (supplier, x) => {
    const same = supplier.items.filter((o) => o.name === x.name && o.unit === x.unit && (!x.strength || !o.strength || o.strength === x.strength));
    const otherUnit = supplier.items.find((o) => o.name === x.name && (!x.strength || !o.strength || o.strength === x.strength));
    return same.find((o) => o.strength === x.strength) || same[0] || (otherUnit || supplies(supplier, item(x.name).category) ? x : undefined);
  };
  // "Has all the vegetables": the supplier covers every item of that category, in any unit.
  const supplies = (supplier, category) => (supplier.categories || []).includes(category);
  const listsItem = (supplier, x) => supplier.items.some((o) => o.name === x.name);
  // Suppliers who sell it: those who named the item before those who cover its category, then in the order added.
  const choicesFor = (x) => suppliers.filter((s) => offerFor(s, x)).sort((a, b) => listsItem(b, x) - listsItem(a, x));
  const orderLine = (x, supplier) => ({
    name: x.name, qty: x.qty, unit: x.unit, strength: x.strength || null, needed_by: x.needed_by || null, supplier: supplier.name,
    rush: x.rush || rushFor(x.name),
  });
  const supplierByName = (name) => suppliers.find((s) => s.name === name);
  const lineText = (l) => t('line', label(l), l.supplier);

  // Every line still to be ordered, with notes on what has to be left out.
  function orderLines(preferred, prepared = []) {
    const lines = [];
    const missing = [];
    S.list.filter((e) => e.qty > e.orderedQty).forEach((e) => {
      const queued = prepared.filter((l) => sameEntry(e, l) && l.unit === e.unit).reduce((sum, l) => sum + l.qty, 0);
      const x = Object.assign({}, e, { qty: round(e.qty - e.orderedQty - queued) });
      if (x.qty <= 0) return;
      const choices = choicesFor(x);
      if (!choices.length) return missing.push(itemName(e.name));
      const chosen = (picked[e.id] && choices.find((c) => c.name === picked[e.id])) || choices.find((c) => c.name === preferred) || choices[0];
      lines.push(Object.assign(orderLine(x, chosen), { entry: e.id }));
    });
    const blank = S.list.filter((e) => !e.qty).map((e) => itemName(e.name));
    const unsold = missing.length ? [t('noSupplier', missing.join(', '))] : [];
    return { lines, notes: [...unsold, ...(blank.length ? [t('noQtyOrder', blank.join(', '))] : [])] };
  }

  function orderList(preferred) {
    const open = S.list.some((e) => e.qty > e.orderedQty);
    const blank = S.list.some((e) => !e.qty);
    if (!open && !blank) return say(t(S.list.length ? 'allOrdered' : 'emptyList'));
    if (!suppliers.length) return say(t('addSupplier'));
    const { lines, notes } = orderLines(preferred);
    if (!lines.length) return say(notes.join(' '));
    pending = { step: 'send', lines };
    say([t('count', lines.length), ...lines.map(lineText), ...notes, t('confirmOrder')].join(' '));
  }

  // Each item goes to the supplier it was added under; naming another one overrides that.
  function orderOne(x, preferred) {
    S.lastItem = x.name;
    if (!suppliers.length) return say(t('addSupplier'));
    const choices = choicesFor(x);
    if (!choices.length) return say(t('noSupplier', itemName(x.name)));
    const line = orderLine(x, choices.find((c) => c.name === preferred) || choices[0]);
    pending = { step: 'send', lines: [line] };
    if (rushDue()) return undefined; // asked together with the rest of the list
    const spoken = label(line); // lowercased mid-sentence, except names like "ORS"
    say([t('single', line.supplier, ['hi', 'mr'].includes(S.language) ? spoken : spoken.replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())), t('confirmOrder')].join(' '));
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
      return orderLine(l, supplier);
    });
    if (!changed) return say([t('doesNotSell', supplier.name), t('confirmOrder')].join(' '));
    pending = { step: 'send', lines };
    const moved = lines.filter((l) => l.supplier === supplier.name && (!names.length || names.includes(l.name)));
    say([...moved.map(lineText), t('confirmOrder')].join(' '));
  }

  // Items and quantities only: rates are agreed with the supplier outside the app.
  function supplierMessage(supplier, lines) {
    const lang = supplier.language;
    const word = lang === 'mr'
      ? { hello: `नमस्कार ${supplier.name}, ऑर्डर:`, by: (d) => `${d} पर्यंत` }
      : lang === 'hi'
        ? { hello: `नमस्ते ${supplier.name}, ऑर्डर:`, by: (d) => `${d} तक` }
        : { hello: `Hello ${supplier.name}, new order:`, by: (d) => `by ${d}` };
    return [
      word.hello,
      ...(() => {
        const urgent = lines.find((l) => l.rush);
        if (!urgent) return [];
        const head = { hi: 'जल्दी चाहिए', mr: 'तातडीचं' }[lang] || 'Urgent';
        return [`${head}: ${whenText(urgent.rush, ['hi', 'mr'].includes(lang) ? lang : 'en')}`];
      })(),
      ...lines.map((l) => {
        const name = lang === 'hi' ? item(l.name).hi : lang === 'mr' ? item(l.name).mr : item(l.name).en;
        const unit = unitName(l.unit, l.qty, lang);
        const due = l.needed_by ? ` (${word.by(dayLabel(l.needed_by, lang))})` : '';
        return `- ${name}${strengthText(l)}: ${l.qty} ${unit}${due}`;
      }),
      '- StockBol',
    ].join('\n');
  }

  // Applied once the person has opened WhatsApp or the website for it: mark the list.
  function commitOrder(order) {
    order.status = 'sent';
    order.items.forEach((line) => {
      let entry = findEntry(line);
      if (!entry) {
        entry = { id: uid(), name: line.name, qty: line.qty, unit: line.unit, strength: line.strength, needed_by: line.needed_by, orderedQty: 0 };
        S.list.push(entry);
      }
      delete entry.urgent;
      entry.orderedQty = round(entry.orderedQty + line.qty);
      entry.qty = Math.max(entry.qty, entry.orderedQty);
    });
    log(L('Order bheja: {0}', order.supplier));
  }

  function buildOrder(name, mine) {
    const supplier = supplierByName(name);
    const website = supplier.contact.whatsapp ? null : supplier.contact.website;
    return {
      id: uid(), supplier: name, items: mine.map((l) => Object.assign({}, l)), at: Date.now(),
      status: website ? 'website' : 'whatsapp', website,
      phone: supplier.contact.whatsapp === 'demo' ? null : supplier.contact.whatsapp,
      message: supplierMessage(supplier, mine),
    };
  }

  // After "haan" each order waits for one tap: WhatsApp or the website opens with it, and the person sends it.
  function prepare() {
    const { lines } = pending;
    pending = null; // a second "haan" must not create the orders twice
    S.rush = null;
    const orders = [...new Set(lines.map((l) => l.supplier))].map((name) => {
      const order = buildOrder(name, lines.filter((l) => l.supplier === name));
      log(L(order.website ? 'Website pe order karna hai: {0}' : 'WhatsApp pe bhejna hai: {0}', name));
      return order;
    });
    S.orders.unshift(...orders);
    const web = orders.filter((o) => o.website).length;
    if (orders.length > web) say(t('ready', orders.length - web));
    if (web) say(t('webTodo', web));
    shown = orders.map((o) => o.id);
  }

  // The supplier's own chat; sample suppliers use the demo number.
  const orderLink = (order) => order.website || `https://wa.me/${order.phone || demoNumber}?text=${encodeURIComponent(order.message)}`;

  /* ---------- answering a pending question ---------- */
  function cancel() {
    const held = pending && pending.flow ? pending.flow.queue : pending && pending.step === 'batch' ? inState('held') : [];
    held.forEach((d) => mark(d, 'dropped'));
    pending = null;
    S.rush = null;
    say(t('cancelled'));
  }

  // Returns true when the utterance was an answer to the question on screen.
  async function answer(text) {
    // "Sharma kya bechta hai?" asks something; it must not swap a supplier or cancel.
    if (N.isQuestion(text)) return false;
    const p = pending;
    const yn = N.yesNo(text, S.language);
    const supplier = N.matchSupplier(text, suppliers);
    const found = N.findItems(text, catalog).found;
    const names = found.map((f) => f.item.name);
    const amt = N.parseAmount(text);
    const short = N.norm(text).split(' ').length <= 8 && N.isBareAmount(text, catalog);
    const draft = p.flow && p.flow.queue[0];
    const sameItem = !names.length || (draft && names.every((n) => n === draft.name));

    if (p.step === 'noqty') {
      const waiting = p.names.filter((n) => S.list.some((e) => e.name === n && !e.qty));
      if (yn === 'no') { pending = null; waiting.forEach((n) => say(t('leftBlank', itemName(n)))); return true; }
      const together = N.has(N.norm(text), ['dono', 'sab', 'both', 'all', 'each', 'दोनों', 'सब']);
      const targets = names.length ? waiting.filter((n) => names.includes(n)) : waiting.length === 1 || together ? waiting : [];
      if (!short || !amt.qty || !targets.length || names.some((n) => !waiting.includes(n))) return false;
      pending = null;
      targets.forEach((n) => {
        const info = item(n);
        const d = settle({ name: n, qty: amt.qty, unit: amt.unit || info.unit, strength: null, needed_by: null });
        const saved = inState('noqty').find((x) => x.name === n);
        // An unusual amount or unit is still checked.
        if (doubtful(d)) { advance({ kind: 'add', queue: [Object.assign(d, { bid: saved && saved.bid })] }); return; }
        commitAdd(d);
        if (saved) mark(Object.assign(saved, d), 'added');
      });
      const left = waiting.filter((n) => !targets.includes(n));
      if (!pending && left.length) pending = Object.assign({}, p, { names: left });
      if (!pending && p.order && !rushDue()) askOrderAll();
      return true;
    }

    if (p.urgent && !amt.qty) {
      if (N.wantsOnly(text)) { say(t('rushKept')); return true; }
      if (!names.length && N.wantsAll(text)) {
        const lines = p.lines.concat(p.others || []);
        pending = { step: 'send', lines };
        say(t('rushAll', listed(lines)));
        return true;
      }
      // "paneer bhi": already on the list, so it joins this order without being added again.
      if (names.length && !supplier && names.every((n) => (p.others || []).some((o) => o.name === n))) {
        noteRush(null, names);
        return true;
      }
    }

    // Items the model was unsure it had heard: "haan" saves them.
    if (p.step === 'batch' && yn === 'yes') { proceed(text); return true; }

    if (yn === 'no' && p.step !== 'item') { cancel(); return true; }

    switch (p.step) {
      case 'item':
        if (yn === 'yes') { draft.unsure = false; advance(p.flow); return true; }
        if (yn === 'no') { pending = null; say(t('unknown')); return true; }
        return false;
      case 'qty': {
        if (!short || !sameItem || (amt.qty === null && !amt.options)) return false;
        if (amt.options) { // not asked a second time
          if (p.flow.kind !== 'add' || clinicCheck(draft)) return false;
          p.flow.queue.shift();
          Object.assign(draft, { qty: null, options: null });
          addBlank(draft);
          say(t('leftBlank', itemName(draft.name)));
          pending = null;
          advance(p.flow);
          return true;
        }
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
      case 'send':
        if (supplier && !amt.qty) { swapSupplier(supplier.name, names); return true; }
        if (yn === 'yes') { prepare(); return true; }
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
      language: S.language,
      catalog: catalog.map((c) => ({ name: c.name, unit: c.unit, aliases: c.aliases })),
      suppliers: suppliers.map((s) => s.name),
      supplies: suppliers.map((s) => ({ name: s.name, items: s.items.map((o) => o.name), categories: s.categories || [] })),
      orders: S.orders.slice(0, 10).map((o) => ({
        supplier: o.supplier, date: N.isoDate(new Date(o.at)),
        status: o.received ? 'arrived' : o.status === 'sent' ? 'sent' : 'not sent yet',
        items: o.items.map((i) => `${i.name} ${i.qty} ${i.unit}${i.received ? ' (arrived)' : ''}`),
      })),
      chat: S.chat.slice(-8).map((c) => ({ user: c.me, app: c.bot })),
      pending: pending && { step: pending.step, question: pending.question, item: pending.flow && pending.flow.queue[0] && pending.flow.queue[0].name },
      batch: (batch() ? S.batch.items : []).map((d) => ({ name: d.name, qty: d.qty, unit: d.unit, state: d.state })),
    };
    try {
      const response = await fetch('/api/parse', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text, context }),
        signal: AbortSignal.timeout(10000),
      });
      if (response.ok) return await response.json();
      if (response.status === 503) keyMissing('ANTHROPIC_API_KEY');
    } catch { /* fall back to the on-device parser */ }
    return N.parseLocal(text, catalog, suppliers, new Date());
  }

  function act(result, text) {
    const unlisted = result.intent === 'order_list' && (result.items || []).some((r) => {
      const known = N.matchItem(r.name || '', catalog);
      return known && !S.list.some((e) => e.name === known.item.name);
    });
    const intent = unlisted ? 'order_one' : result.intent;
    const clarify = result.clarify;
    // While an order waits for its yes, anything unclear repeats the question.
    const unclear = () => {
      say(result.confidence > 0 && result.reply ? result.reply : t('garbled'));
      if (pending && pending.step === 'send' && !pending.once) say(t('yesOrNo'));
    };

    // A question changes nothing. An open question is asked again, so the next "haan" answers it.
    if (intent === 'answer' && result.reply) {
      say(result.reply);
      // An order waiting for "haan" is pointed out; other questions are not repeated.
      if (pending && pending.step === 'send' && !pending.once) say(t('yesOrNo'));
      return;
    }
    const several = (result.items || []).length > 1;
    if (clarify && clarify.type === 'unknown_item' && !several) return say(t('unknown'));
    const itemIntent = ['add', 'order_one', 'received'].includes(intent);
    // "Order mat karna" never starts an order, whatever the model says.
    if (['order_list', 'order_one'].includes(intent) && N.orderNow(text).value === 'no' && N.orderNow(text).negated && !several) return say(t('noOrder'));
    if (!(result.confidence >= 0.7) && !(clarify && itemIntent)) {
      // Items the model is unsure of are kept, so "jo bola wo karo" can save them. Nothing is listed yet.
      const kept = ['add', 'unclear'].includes(intent) ? (result.items || []).map(toDraft).filter(Boolean) : [];
      if (kept.length && result.reply) {
        S.batch = { at: Date.now(), orderNow: result.order_now || 'no', items: kept.map((d) => Object.assign(d, { bid: uid(), state: 'held' })) };
        pending = { step: 'batch', question: result.reply };
      }
      return unclear();
    }

    if (itemIntent) {
      const raw = (result.items || []).map((r) => Object.assign({}, r));
      // The on-device parser reports doubt per item; the model reports it once.
      // With several items the doubt belongs to the one missing that value, never to a clear one.
      const doubted = raw.length === 1 ? raw[0] : raw.find((r) => (clarify && clarify.type === 'unit' ? !r.unit : !r.qty));
      if (clarify && doubted && !raw.some((r) => r.options)) {
        if (clarify.type === 'qty') Object.assign(doubted, { qty: null, options: clarify.options });
        if (clarify.type === 'unit' && clarify.options.length > 1) doubted.unitOptions = clarify.options.slice(0, 2).map((u) => N.unitOf(N.norm(u)) || u);
      }
      const never = intent === 'received' || result.urgency === 'later' || (N.orderNow(text).negated && N.orderNow(text).value === 'no');
      const soon = never ? null : N.urgency(text) || (result.urgency === 'now' ? { kind: 'asap' } : null);
      // A time that was said ("2 ghante") is never a quantity.
      if (soon && soon.n) raw.filter((r) => !r.unit && Number(r.qty) === soon.n).forEach((r) => { r.qty = null; });
      const drafts = raw.map(toDraft);
      // "dono 2 kg" is also read on the phone, in case the model gave it to only one of the two.
      N.parseLocal(text, catalog, suppliers, new Date()).items.filter((i) => i.shared).forEach((i) => {
        drafts.filter((d) => d && d.name === i.name && !d.qty && !d.options).forEach((d) => Object.assign(d, { qty: i.qty, unit: i.unit }));
      });
      if (clarify && clarify.type === 'item') {
        const doubted = N.matchItem(clarify.options[0] || '', catalog);
        drafts.forEach((d) => { if (d && (!doubted || d.name === doubted.item.name)) d.unsure = true; });
      }
      // A medicine strength the speaker did say must never be dropped.
      if (drafts.length === 1 && drafts[0] && !drafts[0].strength) drafts[0].strength = N.parseAmount(text).strength;
      if (!drafts.length) return unclear();
      const known = drafts.filter(Boolean);
      if (!known.length) return say(t('unknown'));
      const lost = raw.filter((r, i) => !drafts[i]).map((r) => r.name);
      const held = pending;
      pending = null;
      const named = N.matchSupplier(result.supplier || '', suppliers);
      // Needed soon, or one more item while that question is open.
      const adding = held && held.urgent && intent !== 'received';
      if (soon || adding) noteRush(soon, (adding ? held.lines.map((l) => l.name) : []).concat(known.map((d) => d.name)));
      // Asked for something already listed, without a new amount: order it, don't list it twice.
      const onList = (d) => !d.qty && !doubtful(d) && S.list.some((e) => e.name === d.name && e.qty > e.orderedQty);
      if ((soon || adding) && known.every(onList)) return undefined;
      // Ordering is one item at a time; several at once go to the list first.
      if (intent === 'add' || (intent === 'order_one' && known.length > 1) || (soon && known.length === 1 && !known[0].qty && !findEntry(known[0]))) {
        if (lost.length) say(t('notUnderstood', lost.join(', ')));
        // Ordering is only asked about when the sentence itself mentions it.
        const ordering = result.order_now === 'unclear' && N.orderNow(text).value === 'no' && !N.orderNow(text).negated ? 'no' : result.order_now;
        const wasAsked = held && held.step === 'noqty' && held.order; // the quantity for an order
        addBatch(known, intent === 'order_one' || wasAsked ? 'yes' : ordering || 'no');
        // An order that was waiting for "haan" keeps waiting, now with what was just filled in.
        if (!pending && held && held.step === 'send' && held.once) {
          const { lines } = orderLines();
          if (lines.length) pending = Object.assign({}, held, { lines });
        }
        return undefined;
      }
      return advance({ kind: intent === 'order_one' ? 'order' : intent, queue: known, supplier: named && named.name });
    }

    switch (intent) {
      case 'remove': {
        const names = (result.items || []).map(toDraft).filter(Boolean).map((d) => d.name);
        if (!names.length) return unclear();
        pending = null;
        return names.forEach(remove);
      }
      case 'list':
        if (pending && pending.step === 'send') pending = null;
        return readBack();
      case 'order_list':
        pending = null;
        return orderList(result.supplier);
      case 'swap_supplier': {
        const supplier = N.matchSupplier(result.supplier || text, suppliers);
        if (!supplier) return unclear();
        const names = (result.items || []).map(toDraft).filter(Boolean).map((d) => d.name);
        return swapSupplier(supplier.name, names);
      }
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
    shown = [];
    const before = JSON.parse(JSON.stringify(S.list));

    if (!/[a-z0-9ऀ-ॿ]/i.test(text)) say(t('garbled'));
    else if (N.mode(text) && !N.isQuestion(text)) setMode(N.mode(text));
    else if (N.tab(text)) showTab(N.tab(text), true);
    else if (N.isReadBack(text)) readBack(); // reading changes nothing, so an open question stays open
    else if (batch() && N.isProceed(text, catalog)) proceed(text);
    else if (!(pending && await answer(text))) act(await parse(text), text);
    // Once nothing else is being asked, come back with what is needed soon.
    if (rushDue() && (!pending || pending.step === 'send')) askRush();

    const reply = replies.join(' ') || t('garbled');
    noteChanges(before);
    S.chat = [...S.chat, { at: Date.now(), me: text || '…', bot: reply }].slice(-50);
    showChat();
    save();
    render();
    setState(pending ? 'ask' : 'done');
    showLatest();
    speak(reply);
  }

  function submit(text) {
    const clean = String(text || '').trim();
    renderThread(S.chat); // the last exchange moves up into the chat
    $('transcript').textContent = clean || '…';
    $('heard').hidden = false;
    $('reply').textContent = '';
    $('actions').replaceChildren();
    understood = [];
    renderUnderstood();
    $('transcript').classList.toggle('long', clean.length > 60);
    setState('thinking');
    showLatest();
    busy = busy.then(() => handle(clean)).catch((error) => {
      console.error(error);
      pending = null;
      $('reply').textContent = t('garbled');
      setState('done');
    });
  }

  /* ---------- the conversation ---------- */
  function renderThread(turns) {
    $('thread').replaceChildren(...turns.flatMap((c) => [el('p', { class: 'said me' }, c.me), el('p', { class: 'said' }, c.bot)]));
    $('newchat').hidden = !S.chat.length;
  }

  // The newest exchange is shown large, under the earlier ones.
  function showChat() {
    const last = S.chat[S.chat.length - 1];
    renderThread(S.chat.slice(0, -1));
    $('heard').hidden = !last;
    if (!last) return greet();
    $('transcript').textContent = last.me;
    $('transcript').classList.toggle('long', last.me.length > 60);
    $('reply').textContent = last.bot;
    $('reply').classList.toggle('long', last.bot.length > 80);
  }

  // Scroll to the bottom, but never past the start of the newest exchange.
  function showLatest() {
    if (document.querySelector('[data-view="bolo"]').hidden) return;
    const start = $($('heard').hidden ? 'reply' : 'heard').getBoundingClientRect().top + window.scrollY - 8;
    window.scrollTo(0, Math.min(start, document.documentElement.scrollHeight - window.innerHeight));
  }

  function newChat() {
    pending = null;
    shown = [];
    S.chat = [];
    S.lastItem = null;
    S.rush = null;
    S.batch = null;
    understood = [];
    undo = null;
    stopSpeaking();
    save();
    render();
    showChat();
    setState('idle');
  }

  /* ---------- speech out: ElevenLabs through /api/speak; without it the big text is the reply ---------- */
  const SILENCE = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';
  const player = new Audio();
  const audioCache = new Map(); // reply already fetched -> audio URL, so repeats cost nothing
  let turn = 0; // only the newest reply may play
  let hasElevenLabs = true;

  function stopSpeaking() {
    turn++;
    player.pause();
  }

  // Phones only play sound that a tap has allowed: use the first tap to allow it.
  const unlockSound = () => { if (!player.src) { player.src = SILENCE; player.play().catch(() => {}); } };

  async function speak(text) {
    stopSpeaking();
    const mine = turn;
    const lang = S.language;
    if (!hasElevenLabs) return;
    try {
      const key = `${lang}|${text}`;
      let url = audioCache.get(key);
      if (!url) {
        const response = await fetch('/api/speak', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ text: text.slice(0, 1500), lang }),
          signal: AbortSignal.timeout(12000),
        });
        if (response.status === 503) keyMissing('ELEVENLABS_API_KEY');
        if (response.status === 503 || response.status === 404) hasElevenLabs = false;
        if (!response.ok) return;
        url = URL.createObjectURL(await response.blob());
        audioCache.set(key, url);
        if (audioCache.size > 30) {
          const [oldest, old] = audioCache.entries().next().value;
          audioCache.delete(oldest);
          URL.revokeObjectURL(old);
        }
      }
      if (mine !== turn) return;
      player.src = url;
      await player.play();
    } catch { /* offline or blocked: the reply is on screen */ }
  }

  /* ---------- screen ---------- */
  let shown = []; // orders on this screen that still need a tap
  const STATES = { idle: 'Taiyaar', listening: 'Sun raha hoon...', thinking: 'Soch raha hoon...', done: 'Ho gaya', ask: 'Jawab boliye' };
  function setState(state) {
    document.body.dataset.state = state;
    $('status').textContent = L(STATES[state]);
  }

  const empty = (text) => el('p', { class: 'empty' }, text);
  const time = (at) => new Date(at).toLocaleString(LOCALE[S.language], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  const shortLabel = (x) => label(x);
  const TABS = { bolo: 'Bolo', list: 'List', orders: 'Orders', suppliers: 'Suppliers', history: 'History' };

  function showTab(name, spoken) {
    document.querySelectorAll('[data-view]').forEach((v) => { v.hidden = v.dataset.view !== name; });
    document.querySelectorAll('nav [data-tab]').forEach((b) => b.setAttribute('aria-current', b.dataset.tab === name ? 'page' : 'false'));
    document.body.dataset.screen = name;
    if (name !== 'bolo') stopListening();
    if (name !== 'setup') { editingSupplier = false; renderSuppliers(); }
    window.scrollTo(0, 0);
    if (name === 'bolo' && !spoken) showLatest();
    if (spoken) say(t('showing', L(TABS[name])));
  }

  function setMode(mode) {
    S.mode = mode;
    pending = null;
    log(L('Mode: {0}', L(MODES[mode])));
    say(t('modeOn', L(MODES[mode])));
    save();
    render();
  }

  const sortedList = () => [...S.list].sort((a, b) => (a.needed_by || '9999').localeCompare(b.needed_by || '9999'));

  function copy(text) {
    const old = () => {
      const area = el('textarea', {}, text);
      document.body.append(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    };
    // The clipboard API needs https; a phone on the local network does not have it.
    if (navigator.clipboard) navigator.clipboard.writeText(text).catch(old);
    else old();
  }

  const waiting = (order) => order.status === 'whatsapp' || order.status === 'website';
  const handLink = (order) => el('a', {
    class: 'button', href: orderLink(order), target: '_blank', rel: 'noopener noreferrer',
    onclick: () => {
      if (order.website) copy(order.message);
      setTimeout(() => {
        if (!waiting(order)) return;
        commitOrder(order);
        save();
        render();
      }, 0);
    },
  }, L(order.website ? 'Website kholo: {0} (order copy hoga)' : 'WhatsApp se bhejo: {0}', order.supplier));

  function renderActions() {
    const p = pending;
    const nodes = [];
    const tap = (word, kind) => button(L(word), () => submit(L(word)), kind);
    const row = (...buttons) => el('div', { class: 'row' }, buttons);
    if (p && p.urgent) {
      [...new Set(p.lines.map((l) => l.supplier))].forEach((name) => {
        const order = buildOrder(name, p.lines.filter((l) => l.supplier === name));
        nodes.push(el('div', { class: 'preview urgent-order' }, el('small', { class: 'eyebrow' }, L('WhatsApp pe yeh jayega')), el('p', {}, order.message)),
          sendButton(order, `${L(order.website ? 'Website kholo' : 'WhatsApp pe bhejo')}: ${name}`));
      });
    } else if (p && p.lines) {
      nodes.push(el('div', { class: 'card' },
        p.lines.map((l) => el('div', { class: 'line' }, el('span', {}, shortLabel(l), el('small', {}, l.supplier))))));
    }
    if (p && (p.lines || p.step === 'clinic' || p.step === 'item')) nodes.push(row(tap('Haan'), tap('Nahi', 'secondary')));
    if (p && p.urgent && p.others.length) nodes.push(tap('Poori list', 'secondary'));
    S.orders.filter((o) => shown.includes(o.id) && waiting(o)).forEach((o) => nodes.push(handLink(o)));
    if (demoUnset && S.orders.some((o) => waiting(o) && !o.website && !o.phone)) keyMissing('DEMO_SUPPLIER_NUMBER');
    $('actions').replaceChildren(...nodes);
  }

  function badge(order) {
    if (order.received) return [[L('Received'), 'ok']];
    if (order.status === 'sent') {
      const come = order.items.filter((i) => i.received).length;
      return [[L('Sent'), 'ok'], ...(come ? [[L('{0}/{1} aaya', come, order.items.length), 'warn']] : [])];
    }
    return [[L(order.website ? 'Website pe bhejo' : 'WhatsApp pe bhejo'), 'warn']];
  }

  /* ---------- home: what has to be ordered ---------- */
  let filter = 'open';
  let openCard = null; // the list entry whose buttons are showing
  const isOpen = (e) => !e.qty || e.qty > e.orderedQty;
  function bilingual(e) {
    const main = itemName(e.name) + strengthText(e);
    const other = S.language === 'en' ? e.name : item(e.name).en;
    return other && other.toLowerCase() !== itemName(e.name).toLowerCase() ? `${main} · ${other}` : main;
  }
  function tagFor(e) {
    if (!e.qty) return [L('qty baaki'), ''];
    if (!isOpen(e)) return [L('Order ho gaya'), 'ok'];
    if (!e.needed_by) return null;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const days = Math.round((new Date(e.needed_by + 'T00:00:00') - today) / 86400000);
    if (days <= 0) return [L('Aaj'), 'urgent'];
    return [days === 1 ? L('Kal') : L('{0} din', days), days === 1 ? 'urgent' : ''];
  }

  function nextStep(e) {
    if (!e.qty) return L('Quantity batayein');
    if (S.orders.some((o) => waiting(o) && o.items.some((i) => i.name === e.name))) return L('WhatsApp pe bhejein');
    if (!isOpen(e)) return L('Delivery ka intezaar');
    if (e.urgent) return L('Abhi order karein ({0})', whenText(e.urgent));
    return e.needed_by ? L('{0} tak order karein', dayLabel(e.needed_by)) : L('Order karein');
  }
  function itemCard(e) {
    const tag = tagFor(e);
    const need = !e.qty ? L('Kitna?') : isOpen(e) ? L('{0} chahiye', amount(Object.assign({}, e, { qty: round(e.qty - e.orderedQty) }))) : amount(e);
    const details = [need, e.orderedQty > 0 && isOpen(e) && L('{0} order hua', e.orderedQty), e.needed_by && L('{0} tak', dayLabel(e.needed_by))].filter(Boolean).join(', ');
    return el('div', { class: 'item-card card-entry' },
      el('button', { type: 'button', class: 'item-main', 'aria-expanded': String(openCard === e.id), onclick: () => { openCard = openCard === e.id ? null : e.id; renderHome(); } },
        el('span', {}, el('strong', {}, bilingual(e)), el('small', {}, details), el('small', { class: 'next' }, L('Agla kaam: {0}', nextStep(e)))),
        tag && el('span', { class: `tag ${tag[1]}` }, tag[0])),
      openCard === e.id && el('div', { class: 'buttons' },
        e.orderedQty > 0 && button(L('Aa gaya'), () => {
          replies = [];
          receive(e.name);
          tapped();
        }, 'small'),
        button(L('Delete'), () => deleteEntry(e), 'secondary small')));
  }

  function renderHome() {
    const open = S.list.filter(isOpen);
    const ordered = S.list.filter((e) => e.orderedQty > 0);
    const shownList = { open, ordered, all: S.list }[filter];
    $('today').textContent = ` · ${new Date().toLocaleDateString(LOCALE[S.language], { weekday: 'long' })}`;
    $('headline').textContent = !S.list.length ? L('List khali hai') : !open.length ? L('Sab order ho gaya') : L(open.length === 1 ? '{0} cheez order karni hai' : '{0} cheezein order karni hain', open.length);
    $('filters').replaceChildren(...[['open', 'Baaki', open], ['ordered', 'Ordered', ordered], ['all', 'Sab', S.list]].map(([key, text, rows]) => el('button', {
      type: 'button', 'data-filter': key, 'aria-pressed': String(filter === key), onclick: () => { filter = key; renderHome(); },
    }, `${L(text)} (${rows.length})`)));
    const rows = sortedList().filter((e) => shownList.includes(e));
    $('list').replaceChildren(...(rows.length ? rows.map(itemCard)
      : [empty(S.list.length ? L('Yahan kuch nahi') : L('Neeche mic dabaake boliye kya chahiye.'))]));
    $('list-count').textContent = open.length || '';
    const first = suppliers.flatMap((s) => s.items)[0] || { name: 'Tamatar', unit: 'kg' };
    $('hint').textContent = L('“5 {0} {1} Friday tak chahiye”', unitName(first.unit, 5), itemName(first.name).toLowerCase());
  }

  /* ---------- order bhejo: one block per supplier ---------- */
  let picked = {}; // list entry id -> supplier chosen with "Badlo"
  let changing = null; // the supplier block whose alternatives are showing
  // The person's tap, after reading the preview, is their yes. They still press send in WhatsApp.
  function sendButton(order, text) {
    return el('a', {
      class: 'button accent send', href: orderLink(order), target: '_blank', rel: 'noopener noreferrer',
      onclick: () => {
        if (order.website) copy(order.message);
        setTimeout(() => {
          if (S.orders.some((o) => o.id === order.id)) return;
          order.at = Date.now();
          S.orders.unshift(order);
          commitOrder(order);
          S.batch = null;
          S.rush = null;
          tapped();
        }, 0);
      },
    }, text || L(order.website ? 'Website kholo' : 'WhatsApp pe bhejo'));
  }
  function renderDrafts() {
    const prepared = S.orders.filter(waiting).flatMap((o) => o.items);
    const { lines, notes } = S.profile && suppliers.length ? orderLines(undefined, prepared) : { lines: [], notes: [] };
    const blocks = [...new Set(lines.map((l) => l.supplier))].map((name) => {
      const mine = lines.filter((l) => l.supplier === name);
      const supplier = supplierByName(name);
      const order = buildOrder(name, mine.map(({ entry, ...line }) => line));
      const others = suppliers.filter((s) => s !== supplier && mine.some((l) => offerFor(s, l)));
      const send = sendButton(order);
      return el('div', { class: 'draft' },
        el('div', { class: 'who' }, el('span', { class: 'avatar', 'aria-hidden': 'true' }, name.charAt(0).toUpperCase()),
          el('div', {}, el('strong', {}, name), el('small', {}, contactText(supplier))),
          others.length ? el('button', { type: 'button', class: 'button secondary small', onclick: () => { changing = changing === name ? null : name; renderDrafts(); } }, L('Badlo')) : null),
        changing === name && others.map((other) => button(other.name, () => {
          mine.filter((l) => offerFor(other, l)).forEach((l) => { picked[l.entry] = other.name; });
          changing = null;
          pending = null;
          save();
          render();
        }, 'secondary')),
        el('div', { class: 'card' }, mine.map((l) => el('div', {}, el('strong', {}, itemName(l.name) + strengthText(l)),
          el('small', {}, [amount(l), l.needed_by && L('{0} tak', dayLabel(l.needed_by))].filter(Boolean).join(' · '))))),
        el('div', { class: 'preview' }, el('small', { class: 'eyebrow' }, L(order.website ? 'Yeh order copy hoga' : 'WhatsApp pe yeh jayega')), el('p', {}, order.message)),
        send);
    });
    $('drafts').replaceChildren(...blocks, ...notes.map((n) => el('p', { class: 'empty' }, n)));
    if (!blocks.length && !notes.length) $('drafts').replaceChildren(empty(L('Bhejne ke liye kuch nahi')));
  }

  /* ---------- listening: what was understood from the last sentence ---------- */
  let understood = []; // list lines changed by the last sentence, then any still waiting
  let undo = null; // the list as it was before the last sentence that added something
  function noteChanges(before) {
    const old = new Map(before.map((e) => [e.id, e]));
    const changed = S.list.filter((e) => { const was = old.get(e.id); return !was || was.qty !== e.qty || was.unit !== e.unit; });
    const held = inState('held').map((d) => Object.assign({ held: true }, d));
    understood = changed.length ? changed.concat(held) : [];
    if (changed.length) undo = { list: before, orders: S.orders.length };
  }
  function renderUnderstood() {
    const box = $('understood');
    box.hidden = !understood.length;
    if (!understood.length) return box.replaceChildren();
    return box.replaceChildren(el('small', {}, L('Maine yeh samjha')), ...understood.map((e) => el('div', { class: 'got' },
      el('div', {}, el('strong', {}, itemName(e.name) + strengthText(e)),
        el('small', {}, e.held ? L('Sawaal baaki') : e.needed_by ? L('{0} tak', dayLabel(e.needed_by)) : L('List mein'))),
      el('span', {}, amount(e)))), el('p', {}, L('Galat hai? “Phir se” dabaake dobara bolo.')));
  }
  // "Phir se": take back what the last sentence added, and listen again.
  function takeBack() {
    if (undo && S.orders.length === undo.orders) {
      S.list = undo.list;
      S.batch = null;
      pending = null;
      log(L('Phir se: pichla hata diya'));
      $('reply').textContent = L('Pichla hata diya. Dobara boliye.');
    }
    undo = null;
    understood = [];
    save();
    render();
  }

  /* ---------- suppliers tab and profile ---------- */
  function supplierChanged() {
    pending = null; // an order being prepared may use old items
    refresh();
    save();
    editingSupplier = false;
    render();
    window.scrollTo(0, 0);
  }

  function editSupplier(old) {
    editingSupplier = true;
    window.Setup.supplierForm($('suppliers'), {
      supplier: old,
      catalog,
      domain: S.profile.type,
      takenNames: suppliers.filter((s) => s !== old).map((s) => s.name),
      onSave: ({ supplier, newItems }) => {
        S.items.push(...newItems);
        if (old) S.suppliers[S.suppliers.indexOf(old)] = supplier;
        else S.suppliers.push(supplier);
        log(L('Supplier save: {0}', supplier.name));
        supplierChanged();
      },
      onCancel: () => { editingSupplier = false; renderSuppliers(); window.scrollTo(0, 0); },
    });
    window.scrollTo(0, 0);
  }

  const contactText = (s) => (s.contact.website ? s.contact.website.replace(/^https?:\/\//, '').replace(/\/$/, '')
    : s.contact.whatsapp === 'demo' ? L('WhatsApp (demo number)') : `WhatsApp +${s.contact.whatsapp}`);

  function renderSuppliers() {
    if (editingSupplier || !S.profile) return;
    const cards = suppliers.map((s) => el('div', { class: 'card supplier-card' },
      el('h3', {}, s.name),
      el('small', {}, contactText(s)),
      el('p', {}, [...(s.categories || []).map((c) => L(window.Setup.CATEGORIES[c])),
        ...s.items.map((o) => `${itemName(o.name)}${strengthText(o)} (${unitName(o.unit, 1)})`)].join(', ')),
      el('div', { class: 'buttons' },
        button(L('Badlo'), () => editSupplier(s), 'secondary small'),
        button(L('Hatao'), () => {
          if (!window.confirm(L('{0} ko hata dein?', s.name))) return;
          S.suppliers = S.suppliers.filter((x) => x !== s);
          log(L('Supplier hataya: {0}', s.name));
          supplierChanged();
        }, 'secondary small'))));
    $('suppliers').replaceChildren(button(L('Supplier jodo'), () => editSupplier(null)),
      ...(cards.length ? cards : [empty(L('Abhi koi supplier nahi. Pehla jodiye.'))]));
  }

  const languagePicker = () => el('div', { class: 'segment', role: 'group', 'aria-label': L('Bhasha') }, Object.entries(window.I18N.LANGUAGES).map(([key, text]) => el('button', {
    type: 'button', 'data-language': key, 'aria-pressed': String(S.language === key),
    onclick: () => {
      S.language = key;
      save();
      window.location.reload();
    },
  }, text)));
  function openLanguages() {
    const sheet = $('sheet');
    sheet.replaceChildren(el('div', { class: 'stack' }, el('h3', {}, L('Bhasha')), languagePicker(), button(L('Band karo'), () => sheet.close())));
    sheet.showModal();
  }

  function openProfile() {
    const sheet = $('sheet');
    const { profile } = S;
    const close = () => sheet.close();
    const modes = el('div', { class: 'segment', role: 'group', 'aria-label': 'Mode' }, Object.entries(MODES).map(([key, text]) => el('button', {
      type: 'button', 'data-mode-button': key, 'aria-pressed': String(S.mode === key),
      onclick: () => {
        close();
        replies = [];
        setMode(key);
        showTab('bolo');
        $('reply').textContent = replies.join(' ');
      },
    }, L(text))));
    const languages = languagePicker();
    const others = otherAccounts();
    const online = cloud();
    sheet.replaceChildren(el('div', { class: 'stack' },
      el('h3', {}, profile.business),
      el('small', {}, [profile.name, L(MODES[profile.type]), profile.kind && L(profile.kind)].filter(Boolean).join(', ')),
      modes,
      el('div', { class: 'field' }, el('span', {}, L('Bhasha')), languages),
      others.length ? el('div', { class: 'field' }, el('span', {}, L('Dusre account')),
        others.map((a) => button(a.business, () => switchAccount(a.key), 'secondary'))) : null,
      button(L('History dekho'), () => { close(); showTab('history'); }, 'secondary'),
      button(L('Profile badlo'), () => { close(); showSetup(true); }, 'secondary'),
      online
        ? el('p', { class: 'login-state' }, L(syncFailed ? 'Login: +{0}. Abhi sync nahi hua.' : 'Login: +{0}. Sab save hai.', online.phone))
        : button(L('Phone login banao'), () => { close(); showLogin('register'); }),
      button(L('Log out'), () => { close(); logOut(); }, 'secondary'),
      button(L('Account delete karo'), () => { close(); deleteAccount(); }, 'secondary'),
      button(L('Band karo'), close)));
    sheet.showModal();
  }

  function render() {
    document.body.dataset.mode = S.mode;
    renderActions();
    renderSuppliers();

    renderHome();
    renderDrafts();
    renderUnderstood();

    const orders = S.orders.map((o) => el('div', { class: 'card order' },
      el('div', { class: 'line' }, el('strong', {}, o.supplier), el('span', {}, badge(o).map(([text, kind]) => el('span', { class: `badge ${kind}` }, text)))),
      o.items.map((line) => el('div', { class: 'line track' }, el('span', {}, shortLabel(line)),
        line.received || o.received ? el('span', { class: 'badge ok' }, L('Aa gaya'))
          : o.status === 'sent' && button(L('Aa gaya'), () => arrive(o, line), 'small'))),
      waiting(o) && handLink(o),
      el('div', { class: 'line' }, el('small', {}, time(o.at)), button(L('Delete'), () => deleteOrder(o), 'secondary small'))));
    $('orders').replaceChildren(...(orders.length ? orders : [empty(L('Abhi koi order nahi'))]));

    $('history').replaceChildren(...(S.history.length
      ? S.history.map((h) => el('div', { class: 'event' }, el('time', {}, time(h.at)), el('span', {}, h.text)))
      : [empty(L('Abhi kuch nahi'))]));
  }

  /* ---------- voice in ---------- */
  function setupBox() {
    const box = $('box');
    box.addEventListener('focus', () => { stopSpeaking(); setState('listening'); });
    box.addEventListener('blur', () => { if (!box.value.trim() && document.body.dataset.state === 'listening') setState(pending ? 'ask' : 'idle'); });
    const dictation = autoSubmit(box, submit, () => { stopSpeaking(); setState('listening'); });
    $('again').addEventListener('click', () => {
      stopListening();
      dictation.clear();
      takeBack();
      box.focus();
      setState('listening');
    });
  }

  let recording = null;
  let discard = false;
  function stopListening() {
    if (!recording) return;
    discard = true;
    recording.stop();
  }
  const micText = () => { $('mic').textContent = L(recording ? 'Rok do' : 'Dabaake bolo'); };
  function startListening() {
    const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Recognition || recording) return;
    stopSpeaking();
    $('box').blur();
    const recognition = new Recognition();
    recognition.lang = { en: 'en-IN', mr: 'mr-IN' }[S.language] || 'hi-IN';
    recognition.interimResults = true;
    recognition.continuous = true; // pauses between items must not cut a long sentence
    let heard = '';
    let failed = null;
    discard = false;
    recognition.onresult = (event) => {
      heard = Array.from(event.results).map((r) => r[0].transcript).join(' ');
      $('box').value = heard;
    };
    recognition.onerror = (event) => { failed = event.error; };
    recognition.onend = () => {
      recording = null;
      micText();
      $('box').value = '';
      if (discard) return setState(pending ? 'ask' : 'idle');
      if (['not-allowed', 'service-not-allowed', 'audio-capture', 'network'].includes(failed)) {
        $('reply').textContent = L('Mic nahi chala. Box mein Wispr se boliye.');
        return setState('idle');
      }
      return heard.trim() ? submit(heard) : setState(pending ? 'ask' : 'idle');
    };
    try {
      recognition.start();
      recording = recognition;
      micText();
      setState('listening');
    } catch { setState('idle'); }
  }
  const finishListening = () => { if (recording) recording.stop(); };

  // Held: records until released. Tapped: the mic button toggles; the big button only opens the screen.
  function holdable(button, onTap) {
    let timer = null;
    let held = false;
    button.addEventListener('pointerdown', () => {
      held = false;
      if (recording) return;
      timer = setTimeout(() => { held = true; showTab('bolo'); startListening(); }, 350);
    });
    const release = () => { clearTimeout(timer); if (held) finishListening(); };
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    button.addEventListener('contextmenu', (e) => e.preventDefault());
    button.addEventListener('click', () => { if (!held) onTap(); });
  }

  function setupMic() {
    holdable($('hold'), () => {});
    if (!(window.SpeechRecognition || window.webkitSpeechRecognition)) return;
    $('mic').hidden = false;
    holdable($('mic'), () => (recording ? finishListening() : startListening()));
  }

  /* ---------- setup, then the main screens ---------- */
  const modeFor = (type) => (type === 'clinic' || type === 'shop' ? type : 'restaurant');

  function greet() {
    const first = suppliers.flatMap((s) => s.items)[0];
    const example = first || { name: 'Tamatar', unit: 'kg' };
    $('reply').textContent = L('Boliye: “Add 2 {0} {1}”', unitName(example.unit, 2), itemName(example.name));
    $('reply').classList.remove('long');
  }

  // Text that is in the page itself, in the chosen language.
  function translatePage() {
    window.I18N.code = S.language;
    document.documentElement.lang = S.language === 'hinglish' ? 'hi-Latn' : S.language;
    document.querySelectorAll('[data-t]').forEach((n) => { n.textContent = L(n.dataset.t); });
    document.querySelectorAll('[data-t-label]').forEach((n) => n.setAttribute('aria-label', L(n.dataset.tLabel)));
    $('box').placeholder = L('Tap karo, Wispr se bolo');
  }

  function enter() {
    refresh();
    delete document.body.dataset.setup;
    $('board-name').textContent = S.profile.business;
    $('box').disabled = false;
    showTab(pending ? 'bolo' : 'list');
    render();
    showChat();
    setState(pending ? 'ask' : 'idle');
    showLatest();
  }

  function showSetup(editing) {
    pending = null;
    document.body.dataset.setup = '';
    $('board-name').textContent = 'StockBol';
    $('box').disabled = true;
    showTab('setup');
    window.Setup.start($('setup'), {
      profile: editing ? S.profile : null,
      catalog: baseCatalog.concat(S.items),
      accounts: editing ? [] : otherAccounts(),
      onAccount: switchAccount,
      onLogin: () => showLogin('login'),
      onLanguage: (code) => {
        S.language = code;
        save();
        translatePage();
        showSetup(false);
      },
      onCancel: enter,
      onSample: () => {
        claim();
        Object.assign(S, {
          profile: { name: 'Meena', business: 'Demo Rasoi', type: 'restaurant', kind: 'Dhaba' },
          suppliers: sampleSuppliers.map((x) => Object.assign({}, x, { contact: { whatsapp: 'demo', website: null } })),
          mode: 'restaurant',
        });
        save();
        enter();
      },
      onDone: (draft) => {
        claim();
        S.profile = draft.profile;
        S.mode = modeFor(draft.profile.type);
        if (!editing) {
          S.suppliers = draft.suppliers;
          S.items.push(...draft.items.filter((i) => !S.items.some((x) => x.name === i.name)));
        }
        save();
        enter();
        if (draft.wantsLogin) showLogin('register');
      },
    });
  }

  async function start() {
    [baseCatalog, sampleSuppliers] = await Promise.all(['data/catalog.json', 'data/suppliers.json'].map((url) => fetch(url).then((r) => r.json())));
    refresh();
    translatePage();
    // Orders saved by the earlier automatic sending that never went out wait for a tap instead.
    S.orders.forEach((o) => { if (['sending', 'failed'].includes(o.status)) o.status = o.website ? 'website' : 'whatsapp'; });
    fetch('/api/demo').then((r) => r.json()).then((d) => { demoNumber = d.number || ''; demoUnset = !demoNumber; render(); }).catch(() => {});
    document.querySelectorAll('[data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
    $('profile').addEventListener('click', openProfile);
    $('language').addEventListener('click', openLanguages);
    document.addEventListener('pointerdown', unlockSound, { once: true });
    setupBox();
    setupMic();
    $('newchat').addEventListener('click', newChat);
    // An unanswered question comes back after a reload, as phones often do after switching to WhatsApp.
    if (S.open && Date.now() - S.open.at < OPEN_FOR) pending = S.open.pending;
    if (S.profile) enter();
    else showSetup(false);
    // Fetch changes made on another device: now, on coming back to the app, and every few seconds while open.
    sync();
    document.addEventListener('visibilitychange', () => sync());
    window.addEventListener('online', () => sync());
    setInterval(() => { if (document.visibilityState === 'visible') sync(); }, 15000);
  }

  start().catch((error) => {
    console.error(error);
    document.querySelector('main').replaceChildren(el('p', { class: 'form-error' }, 'App load nahi hua. Page refresh karein.'));
  });
})();
