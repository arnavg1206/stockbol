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
    'पच्चीस': 25, 'तीस': 30, 'चालीस': 40, 'पचास': 50, 'साठ': 60, 'सत्तर': 70, 'अस्सी': 80, 'नब्बे': 90, 'सौ': 100, 'आधा': 0.5, 'डेढ़': 1.5,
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
    'hatao hata delete remove nikalo nikal sabzi sabji vegetable vegetables fruit fruits phal cheez cheezein andar mangwa manga mangva mangta mangte ' +
    'orders history strip strips packet kilo mangao mangwao bhejo lao rupaye total today what show open all sab bhi thoda aur ' +
    'doosra dusra pehla teesra traders dairy veg fresh mandi sharma patil gupta shree apollo medplus jain pharma stock').split(' '));

  /* All items mentioned in the text, left to right. exact=false means "ask: did you say X?" */
  function findItems(text, catalog) {
    const words = norm(text).replace(/,/g, ' , ').split(/\s+/);
    const found = [];
    for (let i = 0; i < words.length; i++) {
      let hit = null;
      for (let len = Math.min(5, words.length - i); len >= 1 && !hit; len--) {
        const phrase = words.slice(i, i + len).join(' ');
        const item = catalog.find((c) => c.aliases.some((a) => norm(a) === phrase));
        if (item) hit = { item, exact: true, start: i, end: i + len };
      }
      const w = words[i];
      if (!hit && w.length >= 4 && !STOP.has(w) && !(w in NUMBERS) && !unitOf(w)) {
        let best = null;
        // Only the core items are guessed from near-misses: with many items, ordinary words start matching.
        for (const item of catalog.filter((c) => c.fuzzy !== false)) {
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

  const list = (words) => words.split(' ').map((w) => w.normalize('NFC').replace(/\u093c/g, ''));
  const ALL = list('sab saare saari sare sari sara saara all सब सारे सारी सारा');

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
      // "saare aath" means all eight things, not 8 of one.
      if (!unit && ALL.includes(words[i - 1] || '')) return;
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

  const FILLER = ('each dono sab both all दोनों सब chahiye kar karo do de dijiye daal dalo daalo add bas sirf only hai ho please ji haan ha aur arre bhai total lagbhag around ' +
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

  /* ---- ordering words: "order karo" is a yes, "order mat karna" a no, both together unclear ---- */
  const ORDER = '(?:order|ऑर्डर|आर्डर)';
  const NOT = '(?:nahi|nahin|mat|nako|नहीं|नही|मत|नको|नका)';
  const NEGATED = new RegExp(`(?:${ORDER} (?:abhi |अभी )?${NOT}(?: (?:karna|karo|kar|karni|करना|करो|कर|करायची))?)|(?:(?:mat|मत|don t|do not|dont) ${ORDER})`, 'g');
  const plain = (text) => norm(text).replace(/[,:\-–]/g, ' ').replace(/\s+/g, ' ').trim();
  function orderNow(text) {
    const t = plain(text);
    const negated = (t.match(NEGATED) || []).length > 0;
    const wanted = has(t.replace(NEGATED, ' '), ['order', 'ऑर्डर', 'आर्डर', 'mangao', 'mangwao', 'मंगाओ', 'मंगवाओ']);
    return { negated, value: wanted ? (negated ? 'unclear' : 'yes') : 'no' };
  }

  /* "2 ghante mein", "jaldi", "aaj chahiye": needed soon. Returns {kind, n} or null. */
  const HOURS = /(\d+|ek|do|teen|char|chaar|paanch|aadha|adha|one|two|three|four|five|half|an|एक|दो|तीन|चार|पांच|पाँच|आधा) ?(?:an )?(ghante|ghanta|ghnte|hours?|hrs?|घंटे|घंटा|घंटों|तासात|तासांत|तास|minutes?|mins?|मिनट)(?: (?:mein|me|mai|ke andar|tak|में|के अंदर|तक|आत))?(?![a-zऀ-ॿ])/;
  const withoutTime = (text) => norm(text).replace(new RegExp(`(?:within |in )?${HOURS.source}`, 'g'), ' ').replace(/\s+/g, ' ').trim();
  function urgency(text) {
    const t = plain(text);
    const ordering = orderNow(text);
    if (ordering.negated && ordering.value === 'no') return null; // "order mat karna"
    if (isQuestion(text) || has(t, ['nahi chahiye', 'नहीं चाहिए', 'aa gaya', 'आ गया'])) return null;
    const time = t.match(HOURS);
    if (time) {
      const n = /^\d+$/.test(time[1]) ? Number(time[1]) : ['an'].includes(time[1]) ? 1 : NUMBERS[time[1]];
      return { kind: /^(min|मिनट)/.test(time[2]) ? 'minutes' : 'hours', n: n || 1 };
    }
    if (has(t, ['jaldi', 'jald se jald', 'asap', 'as soon as possible', 'urgent', 'urgently', 'turant', 'foran', 'immediately', 'right now', 'right away', 'जल्दी', 'तुरंत', 'फौरन', 'अर्जेंट', 'लवकर', 'तातडीने', 'लगेच'])) return { kind: 'asap' };
    const needs = has(t, ['chahiye', 'chahie', 'chaiye', 'chaahiye', 'need', 'needed', 'want', 'mangta', 'चाहिए', 'पाहिजे', 'हवं', 'हवे', 'हवा']);
    if (has(t, ['tonight', 'aaj raat', 'raat tak', 'raat ko chahiye', 'आज रात', 'रात तक', 'आज रात्री', 'रात्रीपर्यंत'])) return { kind: 'tonight' };
    if (has(t, ['aaj', 'today', 'आज', 'आजच']) && (needs || ordering.value !== 'no')) return { kind: 'today' };
    if (needs && has(t, ['abhi', 'now', 'अभी', 'आत्ता'])) return { kind: 'asap' };
    return null;
  }
  /* Answers to "only these, or the whole list?". Neither confirms anything. */
  const wantsAll = (text) => has(plain(text), ['poori list', 'puri list', 'pura list', 'full list', 'whole list', 'sab', 'sab kuch', 'sab bhej do', 'baaki bhi', 'sab bhi', 'everything', 'all', 'पूरी लिस्ट', 'सब', 'सब कुछ', 'बाकी भी', 'पूर्ण यादी', 'सगळं']);
  const wantsOnly = (text) => has(plain(text), ['sirf yeh', 'sirf ye', 'sirf yahi', 'bas yeh', 'bas ye', 'bas yahi', 'yahi bas', 'only this', 'only these', 'just these', 'just this', 'nothing else', 'aur kuch nahi', 'bas itna', 'सिर्फ यह', 'सिर्फ ये', 'बस यही', 'बस ये', 'और कुछ नहीं', 'फक्त हे', 'बाकी काही नाही']);

  /* "padh ke sunao": read back what has been said and saved. */
  const isReadBack = (text) => !/\d/.test(norm(text)) && has(plain(text), ['sunao', 'suna do', 'sunaiye', 'padho', 'padh ke', 'padhke', 'padh do', 'read back', 'read it', 'read the list', 'सुनाओ', 'सुना दो', 'पढ़ो', 'पढ़ के', 'पढ़के', 'वाचा', 'वाचून']);

  /* "jo bola wo karo", "sab add kar do", "saare aath kar do": go ahead with what is already known.
     It never answers an order confirmation. */
  function isProceed(text, catalog) {
    const t = plain(text);
    const rest = t.replace(NEGATED, ' ');
    if (findItems(rest, catalog).found.length || isReadBack(text)) return false;
    if (parseAmount(rest).unit) return false; // "sab 2 kg" is a quantity
    if (has(rest, ['order', 'ऑर्डर', 'आर्डर', 'bhejo', 'bhej do', 'mangao', 'delete', 'remove', 'hatao', 'hata do', 'aa gaya', 'kya', 'क्या', 'haan', 'हाँ', 'हां'])) return false;
    const said = /(?:^| )(?:jo|jitna|jitne|जो|जितना|जितने) .{0,24}?(?:bola|kaha|bataya|बोला|कहा|बताया)/.test(t);
    const all = has(t, ALL.concat(['sabko', 'सबको', 'dono', 'दोनों']));
    const doIt = has(t, ['add', 'ऐड', 'ad', 'karo', 'kar do', 'kardo', 'kar dijiye', 'daal do', 'dal do', 'daalo', 'jodo', 'jod do', 'likh do', 'करो', 'कर दो', 'डाल दो', 'डालो', 'जोड़ो', 'जोड़ दो', 'लिख दो', 'टाका']);
    return (said && (doIt || all)) || (all && doIt);
  }

  /* ---- short replies, decided without the model ---- */
  const YES = ['haan', 'ha', 'haa', 'han', 'haanji', 'haan ji', 'ha ji', 'yes', 'yes please', 'haan haan', 'haan kar do', 'haan karo', 'yes order', 'haan sahi hai', 'sahi hai', 'haan bhej do', 'हां', 'हाँ', 'हा', 'हाँ जी', 'हां जी', 'हाँ कर दो', 'सही है'];
  const NO = ['nahi', 'nahin', 'nai', 'no', 'cancel', 'mat', 'ruko', 'rehne do', 'stop', 'band karo', 'galat', 'नहीं', 'नही', 'नाही', 'नको', 'nako', 'मत', 'कैंसल', 'रहने दो', 'रुको', 'गलत'];
  // "ho" is a yes only in Marathi; in Hindi it is an ordinary word.
  const YES_MR = ['हो', 'होय', 'ho', 'hoy', 'हो पाठवा', 'हो करा'];
  // Strict on purpose: only a whole utterance that is a yes counts. Any "no" word wins.
  function yesNo(text, lang) {
    const t = norm(text).replace(/,/g, '').replace(/\s+/g, ' ');
    // "tamatar nahi hai" reports a shortage; it is not a "no".
    if (has(t, NO) && !has(t, ['nahi hai', 'नहीं है']) && t.split(' ').length <= 5) return 'no';
    return YES.concat(lang === 'mr' ? YES_MR : []).map(norm).includes(t) ? 'yes' : null;
  }

  function mode(text) {
    const t = norm(text);
    if (t.split(' ').length > 5 || /\d/.test(t)) return null;
    if (has(t, ['clinic', 'klinik', 'clinik', 'क्लिनिक'])) return 'clinic';
    if (has(t, ['restaurant', 'restraunt', 'resturant', 'hotel', 'kitchen', 'रेस्टोरेंट', 'होटल', 'किचन'])) return 'restaurant';
    // "dukaan" alone is an ordinary word, so the shop needs "mode" said with it.
    if (has(t, ['mode', 'मोड']) && has(t, ['shop', 'dukaan', 'dukan', 'दुकान', 'शॉप'])) return 'shop';
    return null;
  }

  const SHOW = ['दाखवा', 'उघडा', 'dakhva', 'dikhao', 'dikha do', 'dikha', 'kholo', 'show', 'open', 'tab', 'page', 'screen', 'पे जाओ', 'pe jao', 'दिखाओ', 'खोलो'];
  function tab(text) {
    const t = norm(text);
    if (t.split(' ').length > 5) return null;
    const names = {
      orders: ['orders', 'order', 'ऑर्डर', 'आर्डर'], list: ['list', 'लिस्ट', 'सूची', 'यादी'],
      history: ['history', 'हिस्ट्री', 'इतिहास'], suppliers: ['suppliers', 'supplier', 'सप्लायर', 'पुरवठादार'], bolo: ['bolo', 'home', 'mic', 'बोलो', 'होम'],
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

  /* Fallback when /api/parse is unavailable. Returns the same shape as the API. */
  function parseLocal(text, catalog, suppliers, today) {
    text = withoutTime(text); // "2 ghante" is a time, never a quantity
    const t = norm(text);
    const out = { intent: 'unclear', items: [], confidence: 0, reply: '', supplier: null, tab: null, mode: null, clarify: null };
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
      // A dash separates entries ("cherry tomato, 1 kg - cheeni, 5 kg"), so it wins over a comma.
      const dash = gap.findIndex((w) => w === '-' || w === '–');
      if (dash >= 0) return found[i].end + dash;
      const k = gap.findIndex((w) => ['aur', 'and', 'और', 'plus', ','].includes(w));
      if (k >= 0) return found[i].end + k;
      return numberFirst ? found[i].end : next.start;
    });
    // The item's own words are masked, so a number in a name ("Maggi 70 g") is not read as a quantity.
    const segments = found.map((f, i) => {
      const from = i ? cuts[i - 1] : 0;
      const to = i < cuts.length ? cuts[i] : words.length;
      return [...words.slice(from, f.start), 'item', ...words.slice(f.end, to)].join(' ') +
        (parseAmount(words.slice(f.start, f.end).join(' ')).strength ? ` ${parseAmount(words.slice(f.start, f.end).join(' ')).strength}` : '');
    });
    const items = found.map((f, i) => {
      const a = parseAmount(segments[i]);
      return { name: f.item.name, qty: a.qty, unit: a.unit, strength: a.strength, needed_by: parseDate(text, today), exact: f.exact, options: a.options };
    });
    // "moong aur arhar dono 2 kg": 2 kg each. "dono" is the last two named, "sab" every one before it.
    words.forEach((w, at) => {
      if (!['dono', 'दोनों', 'dono ', 'both', 'sab', 'सब', 'each'].includes(w)) return;
      const shared = parseAmount(words.slice(at + 1, at + 3).join(' '));
      if (shared.qty === null || !shared.unit) return;
      const before = items.filter((it, i) => found[i].end <= at);
      const both = ['dono', 'दोनों', 'both'].includes(w);
      (both ? before.slice(-2) : before.filter((it) => it.qty === null)).forEach((it) => Object.assign(it, { qty: shared.qty, unit: shared.unit, options: null, shared: true }));
    });
    const ordering = orderNow(text);
    out.order_now = ordering.value;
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

    if (items.length && has(t, ['hatao', 'hata do', 'hata dijiye', 'delete', 'remove', 'nikal do', 'nikalo', 'हटाओ', 'हटा दो', 'डिलीट', 'काढून टाका', 'काढा', 'हटवा'])) return finish('remove');
    if (items.length && has(t, ['aa gaya', 'aa gya', 'aagaya', 'aa gayi', 'aa gaye', 'mil gaya', 'mil gayi', 'pahunch gaya', 'received', 'delivered', 'arrived', 'आ गया', 'आ गई', 'आ गए', 'मिल गया', 'आला', 'आली', 'मिळाला', 'मिळाली', 'पोहोचला'])) return finish('received');
    if (items.length && supplier && !orderWord && items.every((it) => it.qty === null)) return finish('swap_supplier', { supplier: supplier.name });
    if (!items.length && (has(t, ['kya kam', 'kya kya', 'kya chahiye', 'kya khatam', 'list sunao', 'list padho', 'list batao', 'what is low', 'whats low', 'what s low', 'running low', 'क्या कम', 'क्या चाहिए', 'लिस्ट सुनाओ', 'काय कमी', 'काय हवं', 'यादी वाचा']))) return done('list');
    if (!items.length && orderWord && has(t, ['list', 'sab', 'saara', 'sara', 'all', 'everything', 'लिस्ट', 'सब', 'यादी', 'सगळं'])) return done('order_list');
    // Several things in one breath go on the list first; ordering is asked about afterwards.
    if (items.length > 1 || (items.length && ordering.negated)) {
      const spoken = ['add', 'chahiye', 'चाहिए', 'karo', 'करो'];
      if (items.some((it) => it.qty !== null || it.options) || has(t, spoken) || ordering.negated) return finish('add');
    }
    if (items.length) {
      const now = has(t, ['abhi', 'turant', 'urgent', 'now', 'अभी', 'तुरंत']);
      if ((now && has(t, ['chahiye', 'need', 'चाहिए'])) || orderWord) return finish('order_one', { supplier: supplier ? supplier.name : null });
      const addWord = has(t, ['add', 'jodo', 'daalo', 'dalo', 'likho', 'likh lo', 'khatam', 'kam', 'nahi hai', 'नहीं है', 'chahiye', 'need', 'low', 'finished', 'lana', 'lao', 'le aana', 'जोड़ो', 'डालो', 'लिखो', 'खत्म', 'ख़त्म', 'कम', 'चाहिए', 'टाका', 'पाहिजे', 'हवे', 'हवं', 'संपला', 'संपले']);
      if (addWord || items.some((it) => it.qty !== null || it.options)) return finish('add');
      if (unsure) return finish('add');
      return out;
    }
    if (orderWord) return done('order_list');
    // A clear request about something that is not in the catalog.
    if (has(t, ['add karo', 'add', 'chahiye', 'khatam', 'जोड़ो', 'चाहिए'])) return Object.assign(out, { clarify: { type: 'unknown_item', options: [] } });
    return out;
  }

  /* ---- a supplier's items, spoken: "tamatar, pyaaz, surf excel packet". Any price said is dropped. ---- */
  const CURRENCY = ['rupaye', 'rupaya', 'rupees', 'rupee', 'rupay', 'rupye', 'rs', 'inr', 'रुपये', 'रुपए', 'रुपया'];
  const NOISE = ('ka ke ki ko per prati har hai hain milta milti milte bechte bechta bhi price daam dam bhav rate mein me sirf bas se ' +
    'का के की है हैं में भाव दाम प्रति').split(' ').concat(CURRENCY);
  const STRENGTH = /(\d+(?:\.\d+)?) ?(mg|mcg|ml|एमजी|मिलीग्राम)(?![a-z])/;
  const numberValue = (w) => (/^\d+(\.\d+)?$/.test(w) ? Number(w) : w in NUMBERS ? NUMBERS[w] : null);
  // Capital first letters, leaving units alone: "Maggi 70 g".
  const titleCase = (name) => name.split(' ').map((w) => (unitOf(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ');

  /* The known item that is the whole name, not just a word inside it ("aloo bhujia" is not Aloo). */
  function wholeItem(name, catalog) {
    const { words, found } = findItems(name, catalog);
    const [first] = found;
    return first && first.exact && first.start === 0 && first.end === words.length ? first.item : null;
  }

  /* "saari sabzi aur fruits" names whole categories, not items. */
  const CATEGORIES = {
    vegetables: 'sabzi sabji sabzee subzi subji sabziyan sabjiyan sabzian sabjian sabjiya vegetable vegetables veggies bhaji bhajya सब्जी सब्जि सब्जियां सब्जियाँ सब्जीयां तरकारी भाजी भाज्या',
    fruits: 'fruit fruits phal fal phalon falon phale फल फलों फळ फळे फ्रूट फ्रूट्स',
    dairy: 'dairy डेयरी डेअरी',
    grocery: 'grocery groceries kirana ration किराना किराणा राशन',
    medicines: 'medicine medicines dawai dawa dawaiyan dawaiyaan davai davaiyan दवा दवाई दवाइयां दवाइयाँ औषध औषधे',
  };
  // Words that can surround a category without turning it into a product ("vegetable oil" is one).
  const AROUND = ('all the of and every everything types type kinds sab saare saari sare sari sara saara sabhi har tarah kism ke ki ka items item ' +
    'products product wala wale wali saman samaan he she they supplier this guy has have sells sell supplies supply can be sourced from ' +
    'him her them yeh ye woh wo iske inke paas pe se hai hain milta milti milte milega milegi milenge mil jata jati jate jayega jayegi jayenge ' +
    'bechta bechte bhi deta dete deti fresh available सब सारी सारे सारा सभी हर तरह की के का है हैं मिलता मिलती मिलते भी इनके इसके पास से')
    .split(' ').map((w) => w.normalize('NFC').replace(/\u093c/g, ''));
  const categoryOf = (word) => Object.keys(CATEGORIES).find((c) => norm(CATEGORIES[c]).split(' ').includes(word)) || null;
  const itemParts = (text) => String(text || '')
    .replace(/(\d),(\d{3})\b/g, '$1$2')
    .replace(/₹\s*(\d+(?:\.\d+)?)/g, ' $1 rupaye ')
    .replace(/\/-?/g, ' ')
    .split(/[,;\n।]|\.(?!\d)|\s(?:aur|and|और)\s/i);
  /* The categories a part names, if it names nothing else. */
  function categoriesIn(part) {
    const words = norm(part).split(' ').filter(Boolean);
    const named = words.map(categoryOf).filter(Boolean);
    return named.length && words.every((w) => categoryOf(w) || AROUND.includes(w)) ? named : [];
  }
  const parseCategories = (text) => [...new Set(itemParts(text).flatMap(categoriesIn))];

  function parseItemsLocal(text, catalog) {
    const parts = itemParts(text).filter((part) => !categoriesIn(part).length);
    const items = [];
    parts.forEach((part) => {
      let t = norm(part);
      const s = t.match(STRENGTH);
      const strength = parseAmount(t).strength;
      if (s) t = t.replace(s[0], ' ');
      const words = t.split(/\s+/).filter(Boolean);
      // "do" is only a price when rupees are said with it.
      const numbers = words.map((w, i) => i).filter((i) => numberValue(words[i]) !== null &&
        (!['do', 'दो'].includes(words[i]) || CURRENCY.includes(words[i + 1] || '')));
      // A price is a number said with rupees, or one trailing the name. "70 g" and "7 up" are part of a name.
      const price = numbers.find((i) => CURRENCY.includes(words[i + 1] || '') || CURRENCY.includes(words[i - 1] || '')) ??
        numbers.filter((i) => i > 0 && !unitOf(words[i + 1] || '')).pop();
      const drop = new Set(price === undefined ? [] : [price]);
      let unit = null;
      words.forEach((w, i) => {
        if (!unitOf(w)) return;
        const before = i - 1 !== price && numbers.includes(i - 1) ? numberValue(words[i - 1]) : null;
        if (before !== null && before !== 1) return; // part of the name: "70 g"
        if (before === 1) drop.add(i - 1);
        unit = unitOf(w);
        drop.add(i);
      });
      const name = words.filter((w, i) => !drop.has(i) && !NOISE.includes(w)).join(' ');
      if (!/[a-zऀ-ॿ]/i.test(name)) return;
      const known = wholeItem(name, catalog);
      items.push({ name: known ? known.name : titleCase(name), unit, strength });
    });
    return items;
  }

  /* Turns the setup form into a stored supplier, adding catalog entries for items not seen before. */
  function buildSupplier(form, catalog, domain) {
    const all = catalog.slice();
    const newItems = [];
    const offers = new Map();
    form.items.forEach((row) => {
      const strength = parseAmount(row.name).strength;
      const bare = norm(row.name).replace(STRENGTH, ' ').replace(/\s+/g, ' ').trim();
      if (!bare) return;
      let item = wholeItem(bare, all);
      if (!item) {
        const name = titleCase(bare);
        item = { name, en: name, hi: name, mr: name, aliases: [bare], domain, unit: row.unit || 'piece', max: null };
        all.push(item);
        newItems.push(item);
      }
      const offer = { name: item.name, unit: row.unit || item.unit, strength };
      offers.set([offer.name, offer.unit, offer.strength].join('|'), offer);
    });
    const name = form.name.trim();
    const first = norm(name).split(' ')[0];
    // The first word works as a short name ("Sharma"), unless it is generic or an item.
    const short = first.length >= 4 && !['shri', 'shree', 'new', 'the', 'super'].includes(first) && !wholeItem(first, all);
    const supplier = {
      name,
      aliases: [...new Set([norm(name), ...(short ? [first] : [])])],
      items: [...offers.values()],
      categories: form.categories || [],
      language: form.language || 'hi',
      contact: { whatsapp: form.whatsapp || null, website: form.website || null },
    };
    return { supplier, newItems };
  }

  /* "98765 43210" -> "919876543210"; null if it is not a phone number. */
  function phoneNumber(text) {
    const digits = norm(text).replace(/\D/g, '').replace(/^0+/, '');
    if (digits.length === 10) return '91' + digits;
    return digits.length >= 11 && digits.length <= 15 ? digits : null;
  }

  /* A spoken or typed web address -> "https://..."; null if it is not one. */
  function webAddress(text) {
    const raw = String(text || '').trim().replace(/\s+dot\s+/gi, '.').replace(/\s+/g, '').replace(/[.।]+$/, '');
    try {
      const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
      return /^https?:$/.test(url.protocol) && url.hostname.includes('.') ? url.href : null;
    } catch { return null; }
  }

  const QUESTION = ('kya kaun kon kaunsa kaunsi kab kitna kitni kitne kyu kyun kyon kahan kaise what which who when why how where ' +
    'क्या कौन कौनसा कब कितना कितनी कितने क्यों कहाँ कहां कैसे काय कोण कोणता कधी किती कुठे').split(' ');
  const isQuestion = (text) => has(norm(text), QUESTION);

  const api = { urgency, wantsAll, wantsOnly, withoutTime, orderNow, isReadBack, isProceed, wholeItem, isQuestion, parseCategories, parseItemsLocal, buildSupplier, phoneNumber, webAddress, norm, has, distance, unitOf, findItems, matchItem, parseAmount, isBareAmount, parseDate, isoDate, yesNo, mode, tab, matchSupplier, parseLocal };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.NLU = api;
})(typeof window !== 'undefined' ? window : globalThis);
