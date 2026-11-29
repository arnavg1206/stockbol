/* StockBol offline understanding: text helpers, local rules and a fallback parser.
   Used by app.js in the browser and by Node tests. No DOM access. */
(function (root) {
  'use strict';

  const DIGITS = '०१२३४५६७८९';

  function norm(text) {
    return String(text || '')
      .normalize('NFC')
      .toLowerCase()
      .replace(/[०-९]/g, (d) => DIGITS.indexOf(d))
      .replace(/़/g, '') // nukta: प्याज़ == प्याज
      .replace(/(\d),(\d{3})\b/g, '$1$2')
      .replace(/[!?"'।“”’()]/g, ' ')
      .replace(/\.(?!\d)/g, ' ')
      .replace(/(\d)([a-zऀ-ॿ])/g, '$1 $2')
      .replace(/\s+/g, ' ')
      .trim();
  }

  // Padded match: JS \b does not understand Devanagari.
  const has = (t, words) => words.some((w) => (' ' + t.replace(/,/g, ' ').replace(/\s+/g, ' ') + ' ').includes(' ' + norm(w) + ' '));

  const NUMBERS = {
    ek: 1, one: 1, do: 2, two: 2, teen: 3, tin: 3, three: 3, char: 4, chaar: 4, four: 4,
    paanch: 5, panch: 5, five: 5, chhe: 6, chah: 6, che: 6, six: 6, saat: 7, seven: 7,
    aath: 8, eight: 8, nau: 9, nine: 9, das: 10, dus: 10, ten: 10, gyarah: 11, eleven: 11,
    barah: 12, twelve: 12, pandrah: 15, fifteen: 15, bees: 20, bis: 20, twenty: 20,
    pachees: 25, pachis: 25, tees: 30, thirty: 30, chalis: 40, chalees: 40, forty: 40,
    pachas: 50, pachaas: 50, fifty: 50, saath: 60, sattar: 70, assi: 80, nabbe: 90,
    sau: 100, hundred: 100, aadha: 0.5, adha: 0.5, half: 0.5, dedh: 1.5, dhai: 2.5, paav: 0.25,
    'एक': 1, 'दो': 2, 'तीन': 3, 'चार': 4, 'पांच': 5, 'पाँच': 5, 'छह': 6, 'छः': 6, 'सात': 7,
    'आठ': 8, 'नौ': 9, 'दस': 10, 'ग्यारह': 11, 'बारह': 12, 'पंद्रह': 15, 'बीस': 20,
    'पच्चीस': 25, 'तीस': 30, 'चालीस': 40, 'पचास': 50, 'सौ': 100, 'आधा': 0.5, 'डेढ़': 1.5,
    'ढाई': 2.5, 'पाव': 0.25,
  };
  // Mishearings that sit between "paanch" (5) and "pachaas" (50).
  const CONFUSABLE = { paach: [5, 50], pachan: [5, 50], panchas: [5, 50], paachas: [5, 50], pachch: [5, 50], 'पाच': [5, 50], 'पंचास': [5, 50] };

  const UNITS = {
    kg: ['kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms', 'killo', 'किलो', 'किलोग्राम'],
    g: ['g', 'gm', 'gms', 'gram', 'grams', 'ग्राम'],
    litre: ['litre', 'litres', 'liter', 'liters', 'ltr', 'l', 'लीटर', 'लिटर'],
    packet: ['packet', 'packets', 'pkt', 'paket', 'pouch', 'पैकेट', 'पाकिट'],
    strip: ['strip', 'strips', 'patta', 'patte', 'स्ट्रिप', 'पत्ता', 'पत्ते'],
    bottle: ['bottle', 'bottles', 'botal', 'बोतल'],
    box: ['box', 'boxes', 'dabba', 'dabbe', 'डब्बा', 'डिब्बा', 'डब्बे'],
    dozen: ['dozen', 'darjan', 'दर्जन'],
    piece: ['piece', 'pieces', 'pc', 'pcs', 'पीस', 'नग'],
  };
  const unitOf = (word) => Object.keys(UNITS).find((u) => UNITS[u].includes(word)) || null;

  function distance(a, b) {
    const row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let prev = row[0];
      row[0] = i;
      for (let j = 1; j <= b.length; j++) {
        const keep = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = keep;
      }
    }
    return row[b.length];
  }
  const squash = (w) => w.replace(/(.)\1+/g, '$1').replace(/w/g, 'v').replace(/z/g, 'j');

  // Ordinary words that must never be "corrected" into an item name.
  const STOP = new Set(('add karo kar do order list chahiye khatam ho raha rahi hai gaya gayi aa mil kam kya abhi aur and by tak ' +
    'friday monday tuesday sunday today tomorrow kal aaj parso please likho dikhao mode clinic restaurant se ka ki ke ko mein me ' +
    'the is it to of for need we i low running out received delivered phir bolo nahi haan upi udhaar cancel sabse sasta wala ' +
    'orders history strip strips packet kilo mangao mangwao bhejo lao rupaye total today what show open all sab bhi thoda aur ' +
    'doosra dusra pehla teesra traders dairy veg fresh mandi sharma patil gupta shree apollo medplus jain pharma stock').split(' '));

  /* All items mentioned in the text, left to right. exact=false means "ask: did you say X?" */
  function findItems(text, catalog) {
    const words = norm(text).replace(/,/g, ' , ').split(/\s+/);
    const found = [];
    for (let i = 0; i < words.length; i++) {
      let hit = null;
      for (let len = 3; len >= 1 && !hit; len--) {
        const phrase = words.slice(i, i + len).join(' ');
        const item = catalog.find((c) => c.aliases.some((a) => norm(a) === phrase));
        if (item) hit = { item, exact: true, start: i, end: i + len };
      }
      const w = words[i];
      if (!hit && w.length >= 4 && !STOP.has(w) && !(w in NUMBERS) && !unitOf(w)) {
        let best = null;
        for (const item of catalog) {
          for (const alias of item.aliases) {
            const a = norm(alias);
            if (a.length < 4 || a.includes(' ')) continue;
            const d = distance(squash(w), squash(a));
            if (!best || d < best.d) best = { item, d, len: a.length };
          }
        }
        if (best && (best.d === 0 || (best.d === 1 && best.len >= 6))) hit = { item: best.item, exact: true, start: i, end: i + 1 };
        else if (best && (best.d === 1 || (best.d === 2 && best.len >= 5))) hit = { item: best.item, exact: false, start: i, end: i + 1 };
      }
      if (hit) {
        found.push(hit);
        i = hit.end - 1;
      }
    }
    return { words, found };
  }

  function matchItem(name, catalog) {
    const { found } = findItems(name, catalog);
    return found[0] || null;
  }

  /* Quantity, unit, strength. "500 mg" is a strength, never a quantity. */
  function parseAmount(text) {
    let t = norm(text);
    let strength = null;
    const s = t.match(/(\d+(?:\.\d+)?) ?(mg|mcg|ml|एमजी|मिलीग्राम)(?![a-z])/);
    if (s) {
      strength = s[1] + ' ' + (s[2] === 'एमजी' || s[2] === 'मिलीग्राम' ? 'mg' : s[2]);
      t = t.replace(s[0], ' ');
    }
    const words = t.replace(/,/g, ' ').split(/\s+/).filter(Boolean);
    const candidates = [];
    words.forEach((w, i) => {
      const unit = unitOf(words[i + 1] || '');
      let qty = null;
      let options = null;
      if (/^\d+(\.\d+)?$/.test(w)) qty = Number(w);
      else if (w in CONFUSABLE) options = CONFUSABLE[w];
      // "do" also means "give": only a number when a unit follows or it stands alone.
      else if (w in NUMBERS && (!['do', 'दो'].includes(w) || unit || words.length === 1)) qty = NUMBERS[w];
      if (qty !== null || options) candidates.push({ qty, options, unit });
    });
    const best = candidates.find((c) => c.unit) || candidates[0];
    const loneUnit = words.map(unitOf).find(Boolean) || null;
    return {
      qty: best ? best.qty : null,
      options: best ? best.options : null,
      unit: best && best.unit ? best.unit : loneUnit,
      strength,
    };
  }

  const FILLER = ('chahiye kar karo do de dijiye daal dalo daalo add bas sirf only hai ho please ji haan ha aur arre bhai total lagbhag around ' +
    'kam se bhej mangao likh likho lo wala ka ki ke ko mg mcg ml about just need we i चाहिए कर करो दो दे दीजिए डाल डालो बस सिर्फ है जी हां हाँ और भाई एमजी मिलीग्राम')
    .split(' ').map((w) => w.normalize('NFC').replace(/\u093c/g, ''));
  /* True when the sentence is only an amount (plus the named items and filler), so it can answer "how much?". */
  function isBareAmount(text, catalog) {
    const { words, found } = findItems(text, catalog);
    return words.every((w, i) => w === ',' || /^\d+(\.\d+)?$/.test(w) || w in NUMBERS || w in CONFUSABLE || unitOf(w) ||
      FILLER.includes(w) || found.some((f) => f.exact && i >= f.start && i < f.end));
  }

  const WEEKDAYS = [
    ['sunday', 'ravivar', 'itvar', 'रविवार', 'इतवार'], ['monday', 'somvar', 'somwar', 'सोमवार'],
    ['tuesday', 'mangalvar', 'mangalwar', 'मंगलवार'], ['wednesday', 'budhvar', 'budhwar', 'बुधवार'],
    ['thursday', 'guruvar', 'guruwar', 'गुरुवार'], ['friday', 'shukravar', 'shukrawar', 'jumma', 'शुक्रवार'],
    ['saturday', 'shanivar', 'shaniwar', 'शनिवार'],
  ];
  const isoDate = (d) => [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  function parseDate(text, today) {
    const t = norm(text);
    const plus = (n) => { const d = new Date(today || new Date()); d.setDate(d.getDate() + n); return isoDate(d); };
    if (has(t, ['parso', 'परसों', 'day after tomorrow'])) return plus(2);
    if (has(t, ['kal', 'tomorrow', 'कल'])) return plus(1);
    if (has(t, ['aaj', 'today', 'आज', 'abhi', 'अभी'])) return plus(0);
    const day = WEEKDAYS.findIndex((names) => has(t, names));
    if (day >= 0) return plus(((day - (today || new Date()).getDay() + 6) % 7) + 1);
    return null;
  }

  /* ---- short replies, decided without the model ---- */
  const YES = ['haan', 'ha', 'haa', 'han', 'haanji', 'haan ji', 'ha ji', 'yes', 'yes please', 'haan haan', 'haan kar do', 'haan karo', 'yes order', 'haan sahi hai', 'sahi hai', 'haan bhej do', 'हां', 'हाँ', 'हा', 'हाँ जी', 'हां जी', 'हाँ कर दो', 'सही है'];
  const NO = ['nahi', 'nahin', 'nai', 'no', 'cancel', 'mat', 'ruko', 'rehne do', 'stop', 'band karo', 'galat', 'नहीं', 'नही', 'मत', 'कैंसल', 'रहने दो', 'रुको', 'गलत'];
  // Strict on purpose: only a whole utterance that is a yes counts. Any "no" word wins.
  function yesNo(text) {
    const t = norm(text).replace(/,/g, '').replace(/\s+/g, ' ');
    // "tamatar nahi hai" reports a shortage; it is not a "no".
    if (has(t, NO) && !has(t, ['nahi hai', 'नहीं है']) && t.split(' ').length <= 5) return 'no';
    return YES.map(norm).includes(t) ? 'yes' : null;
  }

  function payment(text) {
    const t = norm(text);
    const upi = has(t, ['upi', 'u p i', 'gpay', 'phonepe', 'paytm', 'online', 'यूपीआई', 'यू पी आई']);
    const credit = has(t, ['udhaar', 'udhar', 'udaar', 'credit', 'khata', 'khate', 'उधार', 'क्रेडिट', 'खाता', 'खाते']);
    return upi === credit ? null : upi ? 'upi' : 'udhaar';
  }

  function mode(text) {
    const t = norm(text);
    if (t.split(' ').length > 5 || /\d/.test(t)) return null;
    if (has(t, ['clinic', 'klinik', 'clinik', 'क्लिनिक'])) return 'clinic';
    if (has(t, ['restaurant', 'restraunt', 'resturant', 'hotel', 'kitchen', 'रेस्टोरेंट', 'होटल', 'किचन'])) return 'restaurant';
    return null;
  }

  const SHOW = ['dikhao', 'dikha do', 'dikha', 'kholo', 'show', 'open', 'tab', 'page', 'screen', 'पे जाओ', 'pe jao', 'दिखाओ', 'खोलो'];
  function tab(text) {
    const t = norm(text);
    if (t.split(' ').length > 5) return null;
    const names = {
      orders: ['orders', 'order', 'ऑर्डर', 'आर्डर'], list: ['list', 'लिस्ट', 'सूची'],
      history: ['history', 'हिस्ट्री', 'इतिहास'], bolo: ['bolo', 'home', 'mic', 'बोलो', 'होम'],
    };
    const key = Object.keys(names).find((k) => has(t, names[k]));
    if (!key) return null;
    if (has(t, SHOW) || (t.split(' ').length === 1 && key !== 'order' && t !== 'order')) return key;
    return null;
  }

  function matchSupplier(text, suppliers) {
    const t = norm(text);
    return suppliers.find((s) => has(t, [s.name, ...s.aliases])) || null;
  }

  /* "sabse sasta" -> 'cheapest', "doosra wala" -> 1 */
  function pickRank(text) {
    const t = norm(text);
    if (has(t, ['sasta', 'sabse sasta', 'sasta wala', 'cheapest', 'cheap', 'सस्ता'])) return 'cheapest';
    const ranks = [
      ['pehla', 'pahla', 'pehle', 'first', '1st', 'number one', 'पहला', 'पहले'],
      ['doosra', 'dusra', 'dusara', 'doosre', 'second', '2nd', 'number two', 'दूसरा', 'दूसरे'],
      ['teesra', 'tisra', 'teesre', 'third', '3rd', 'number three', 'तीसरा', 'तीसरे'],
    ];
    const i = ranks.findIndex((r) => has(t, r));
    return i >= 0 ? i : null;
  }

  const HINDI = ('hai hain karo kar kya chahiye khatam raha rahi gaya gayi abhi tak aur mein se ka ki ke ko nahi haan udhaar dikhao ' +
    'bolo mangao bhejo kitna kam wala sasta aaj kal parso likho do lao tamatar pyaaz aloo doodh chawal').split(' ');
  const ENGLISH = ['what', 'please', 'i need', 'we need', 'we are', 'show me', 'is there', 'running low', 'running out', 'has arrived', 'have arrived', 'can you', 'which'];
  /* null means "no signal": keep the previous language. */
  function detectLang(text) {
    if (/[ऄ-ह]/.test(text)) return 'hi';
    const t = norm(text);
    if (has(t, HINDI)) return 'hinglish';
    return has(t, ENGLISH) ? 'en' : null;
  }

  /* Fallback when /api/parse is unavailable. Returns the same shape as the API. */
  function parseLocal(text, catalog, suppliers, today) {
    const t = norm(text);
    const out = { intent: 'unclear', items: [], confidence: 0, reply: '', supplier: null, payment: null, tab: null, mode: null, clarify: null };
    const done = (intent, extra) => Object.assign(out, { intent, confidence: 0.9 }, extra);
    if (!t) return out;

    const { words, found } = findItems(text, catalog);
    const supplier = matchSupplier(text, suppliers);
    const orderWord = has(t, ['order', 'mangao', 'mangwao', 'manga do', 'mangwa do', 'bhejo', 'ऑर्डर', 'आर्डर', 'मंगाओ', 'मंगवाओ']);

    // Items, each with the words around it. Split between two items at "aur"/"and"/",",
    // otherwise by whether this speaker puts the number before or after the item.
    const numberFirst = found.length > 0 && parseAmount(words.slice(0, found[0].start).join(' ')).qty !== null;
    const cuts = found.slice(1).map((next, i) => {
      const gap = words.slice(found[i].end, next.start);
      const k = gap.findIndex((w) => ['aur', 'and', 'और', 'plus', ','].includes(w));
      if (k >= 0) return found[i].end + k;
      return numberFirst ? found[i].end : next.start;
    });
    const segments = found.map((f, i) => words.slice(i ? cuts[i - 1] : 0, i < cuts.length ? cuts[i] : words.length).join(' '));
    const items = found.map((f, i) => {
      const a = parseAmount(segments[i]);
      return { name: f.item.name, qty: a.qty, unit: a.unit, strength: a.strength, needed_by: parseDate(text, today), exact: f.exact, options: a.options };
    });
    const unsure = items.find((it) => !it.exact);
    const finish = (intent, extra) => {
      done(intent, Object.assign({ items }, extra));
      if (unsure) out.clarify = { type: 'item', options: [unsure.name] };
      else {
        const amb = items.find((it) => it.options);
        if (amb) out.clarify = { type: 'qty', options: amb.options.map(String) };
      }
      return out;
    };

    if (items.length && has(t, ['aa gaya', 'aa gya', 'aagaya', 'aa gayi', 'aa gaye', 'mil gaya', 'mil gayi', 'pahunch gaya', 'received', 'delivered', 'arrived', 'आ गया', 'आ गई', 'आ गए', 'मिल गया'])) return finish('received');
    if (items.length && supplier && !orderWord && items.every((it) => it.qty === null)) return finish('swap_supplier', { supplier: supplier.name });
    if (!items.length && (has(t, ['kya kam', 'kya kya', 'kya chahiye', 'kya khatam', 'list sunao', 'list padho', 'list batao', 'what is low', 'whats low', 'what s low', 'running low', 'क्या कम', 'क्या चाहिए', 'लिस्ट सुनाओ']))) return done('list');
    if (!items.length && orderWord && has(t, ['list', 'sab', 'saara', 'sara', 'all', 'everything', 'लिस्ट', 'सब'])) return done('order_list');
    if (items.length) {
      const now = has(t, ['abhi', 'turant', 'urgent', 'now', 'अभी', 'तुरंत']);
      if ((now && has(t, ['chahiye', 'need', 'चाहिए'])) || orderWord) return finish('order_one', { supplier: supplier ? supplier.name : null });
      const addWord = has(t, ['add', 'jodo', 'daalo', 'dalo', 'likho', 'likh lo', 'khatam', 'kam', 'nahi hai', 'नहीं है', 'chahiye', 'need', 'low', 'finished', 'lana', 'lao', 'le aana', 'जोड़ो', 'डालो', 'लिखो', 'खत्म', 'ख़त्म', 'कम', 'चाहिए']);
      if (addWord || items.some((it) => it.qty !== null || it.options)) return finish('add');
      if (unsure) return finish('add');
      return out;
    }
    if (orderWord) return done('order_list');
    // A clear request about something that is not in the catalog.
    if (has(t, ['add karo', 'add', 'chahiye', 'khatam', 'जोड़ो', 'चाहिए'])) return Object.assign(out, { clarify: { type: 'unknown_item', options: [] } });
    return out;
  }

  const api = { norm, has, distance, unitOf, findItems, matchItem, parseAmount, isBareAmount, parseDate, isoDate, yesNo, payment, mode, tab, matchSupplier, pickRank, detectLang, parseLocal };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NLU = api;
})(typeof window !== 'undefined' ? window : globalThis);
