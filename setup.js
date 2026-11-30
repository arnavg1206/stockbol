/* Shared screen helpers, the first-run setup and the supplier form (used by setup and the Suppliers tab). */
(function () {
  'use strict';

  const N = window.NLU;
  const L = (key, ...args) => window.I18N.t(key, ...args);
  const IDLE_MS = 1500;
  const DRAFT = 'stockbol.setup';

  /* ---------- helpers ---------- */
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

  /* Submits once the dictated text has stopped changing. */
  function autoSubmit(box, submit, onTyping) {
    let timer = null;
    const flush = () => {
      clearTimeout(timer);
      const text = box.value.trim();
      box.value = '';
      if (text) submit(text);
    };
    box.addEventListener('input', () => {
      clearTimeout(timer);
      if (!box.value.trim()) return;
      if (onTyping) onTyping();
      timer = setTimeout(flush, IDLE_MS);
    });
    box.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); flush(); } });
    return { flush, clear: () => { clearTimeout(timer); box.value = ''; } };
  }

  /* One line for each key a feature has found missing. The app carries on without it. */
  const KEY_NOTES = {
    ANTHROPIC_API_KEY: '{0}: key not set. Sirf basic samajh, isi phone pe.',
    ELEVENLABS_API_KEY: '{0}: key not set. Jawab likha hua dikhega, awaaz nahi.',
    DEMO_SUPPLIER_NUMBER: '{0}: key not set. WhatsApp mein contact khud chuniye.',
  };
  const missing = new Set();
  function keyMissing(name) {
    missing.add(name);
    const note = document.getElementById('keynote');
    note.replaceChildren(...[...missing].map((key) => el('p', {}, L(KEY_NOTES[key], key))));
    note.hidden = false;
  }

  const TYPES = {
    restaurant: { label: 'Restaurant', ask: 'Kis tarah ka restaurant?', hint: 'Dhaba, cafe, hotel', kinds: ['Dhaba', 'Cafe', 'Mithai', 'Cloud kitchen'] },
    clinic: { label: 'Clinic', ask: 'Kis tarah ka clinic?', hint: 'Doctor, dentist, pharmacy', kinds: ['General', 'Dental', 'Bachchon ka', 'Pharmacy'] },
    shop: { label: 'Shop', ask: 'Kis tarah ki dukaan?', hint: 'Kirana, medical, bakery', kinds: ['Kirana', 'Medical store', 'Bakery', 'Sabzi', 'Hardware', 'Aur kuch'] },
  };
  const UNITS = ['kg', 'g', 'litre', 'packet', 'strip', 'bottle', 'box', 'dozen', 'piece'];
  const MESSAGE_LANGUAGES = { hi: 'हिन्दी', en: 'English', mr: 'मराठी' };
  const CATEGORIES = { vegetables: 'Saari sabzi', fruits: 'Saare phal', dairy: 'Saara dairy', grocery: 'Saara kirana', medicines: 'Saari dawai' };

  const field = (label, control, hint) => el('label', { class: 'field' }, el('span', {}, label), control, hint && el('small', {}, hint));
  const input = (attributes) => el('input', Object.assign({ type: 'text', class: 'input', autocomplete: 'off' }, attributes));
  // Dictation adds full stops to names.
  const tidy = (text) => String(text || '').trim().replace(/[.।,]+$/, '').trim();

  /* A row of buttons where one is chosen. */
  function choice(options, value, onChange, kind) {
    const group = el('div', { class: kind || 'chips', role: 'group' });
    const draw = () => group.replaceChildren(...options.map(([key, ...content]) => el('button', {
      type: 'button', 'data-value': key, 'aria-pressed': String(value === key),
      onclick: () => { value = key; draw(); onChange(key); },
    }, content)));
    draw();
    return group;
  }

  /* ---------- supplier form ---------- */
  async function readItems(body, catalog) {
    let response = null;
    try {
      response = await fetch('/api/items', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(body.url ? 16000 : 10000),
      });
      if (response.ok) {
        const { items, categories = [] } = await response.json();
        // The phrase check on the phone backs up the model.
        return { items, categories: [...new Set([...categories, ...(body.text ? N.parseCategories(body.text) : [])])] };
      }
    } catch { /* offline */ }
    if (response && response.status === 503) keyMissing('ANTHROPIC_API_KEY');
    // Spoken lists can always be read on the phone; websites cannot.
    if (body.text) return { items: N.parseItemsLocal(body.text, catalog), categories: N.parseCategories(body.text) };
    if (response && response.status === 503) return { items: [], categories: [], error: 'Website padhne ke liye ANTHROPIC_API_KEY chahiye. Bolke add karo.' };
    const data = response && await response.json().catch(() => null);
    return { items: [], categories: [], error: (data && data.error) || 'Website se items nahi mile. Bolke add karo.' };
  }

  /* options: {supplier, catalog, domain, takenNames, onSave(built), onCancel} */
  function supplierForm(container, options) {
    const old = options.supplier;
    const catalog = options.catalog;
    let contactType = old && old.contact.website ? 'website' : 'whatsapp';
    let rows = old ? old.items.map((o) => ({ name: o.name + (o.strength ? ` ${o.strength}` : ''), unit: o.unit })) : [];
    const categories = new Set((old && old.categories) || []);
    let work = Promise.resolve();
    let saved = false;

    const name = input({ id: 's-name', value: old ? old.name : '', placeholder: L('Jaise Sharma Traders') });
    const number = old && old.contact.whatsapp !== 'demo' ? old.contact.whatsapp : null;
    const whatsapp = input({ id: 's-whatsapp', type: 'tel', inputmode: 'tel', value: number ? `+${number}` : '', placeholder: '98765 43210' });
    const website = input({ id: 's-website', inputmode: 'url', autocapitalize: 'off', value: (old && old.contact.website) || '', placeholder: 'sharmatraders.com' });
    const language = el('select', { id: 's-language', class: 'input' }, Object.entries(MESSAGE_LANGUAGES).map(([key, label]) =>
      el('option', { value: key, selected: key === ((old && old.language) || 'hi') }, label)));

    const whatsappField = field(L('WhatsApp number'), whatsapp);
    const websiteField = field(L('Website'), website);
    const readSite = button(L('Website se padho'), () => {
      const url = N.webAddress(website.value);
      if (!url) return problem('Sahi website likhiye, jaise sharmatraders.com');
      take({ url });
    }, 'secondary small');
    readSite.id = 's-read';
    const showContact = () => {
      whatsappField.hidden = contactType !== 'whatsapp';
      websiteField.hidden = readSite.hidden = contactType !== 'website';
    };

    const status = el('p', { id: 's-status', class: 'form-status', role: 'status' });
    const error = el('p', { id: 's-error', class: 'form-error', role: 'alert', hidden: true });
    const problem = (text) => {
      error.textContent = text ? L(text) : '';
      error.hidden = !text;
      if (text) error.scrollIntoView({ block: 'nearest' });
    };

    // Whole categories, switched on by voice or by tapping.
    const groups = el('div', { class: 'chips', role: 'group', 'aria-label': L('Poori category') });
    function drawGroups() {
      groups.replaceChildren(...Object.entries(CATEGORIES).map(([key, label]) => el('button', {
        type: 'button', 'data-value': key, 'aria-pressed': String(categories.has(key)),
        onclick: () => { if (!categories.delete(key)) categories.add(key); drawGroups(); },
      }, L(label))));
    }

    const list = el('div', { class: 'rows' });
    function drawRows() {
      list.replaceChildren(...rows.map((row, i) => el('div', { class: 'item-row' },
        input({ class: 'input item-name', value: row.name, 'aria-label': L('Item {0} ka naam', i + 1), oninput: (e) => { row.name = e.target.value; } }),
        el('select', { class: 'input item-unit', 'aria-label': L('{0} ki unit', row.name), onchange: (e) => { row.unit = e.target.value; } },
          UNITS.map((u) => el('option', { value: u, selected: u === row.unit }, u))),
        el('button', { type: 'button', class: 'remove', 'aria-label': L('{0} hatao', row.name), onclick: () => { rows.splice(i, 1); drawRows(); } }, '×'))));
    }

    function merge(found) {
      found.forEach((f) => {
        const known = catalog.find((c) => c.name === f.name);
        const full = f.name + (f.strength ? ` ${f.strength}` : '');
        const row = rows.find((r) => N.norm(r.name) === N.norm(full));
        if (row) row.unit = f.unit || row.unit;
        else rows.push({ name: full, unit: f.unit || (known && known.unit) || 'piece' });
      });
      drawRows();
    }

    function take(body) {
      problem('');
      status.textContent = L(body.url ? 'Website padh raha hoon...' : 'Soch raha hoon...');
      work = work.then(async () => {
        const { items, categories: found, error: failure } = await readItems(body, catalog);
        merge(items);
        found.filter((c) => CATEGORIES[c]).forEach((c) => categories.add(c));
        drawGroups();
        const heard = [...found.map((c) => L(CATEGORIES[c])), items.length && L('{0} item', items.length)].filter(Boolean);
        status.textContent = heard.length ? L('{0} mil gaya. Check kar lijiye.', heard.join(', ')) : '';
        if (!heard.length) problem(failure || 'Item samajh nahi aaya. Aise boliye: tamatar, pyaaz, atta');
      });
    }

    const box = el('textarea', {
      id: 's-box', class: 'big-box', rows: '3', placeholder: L('Wispr se bolo: saari sabzi aur fruits, ya atta, surf excel packet'),
      'aria-label': L('Is supplier ke items bolo'), autocapitalize: 'off', spellcheck: 'false',
    });
    const dictation = autoSubmit(box, (text) => take({ text }));

    async function save() {
      dictation.flush();
      await work;
      if (saved) return; // a second tap while items were still being read
      const title = tidy(name.value);
      const phone = contactType === 'whatsapp' ? N.phoneNumber(whatsapp.value) : null;
      const site = contactType === 'website' ? N.webAddress(website.value) : null;
      const keptDemo = old && old.contact.whatsapp === 'demo' && contactType === 'whatsapp' && !whatsapp.value.trim();
      const filled = rows.filter((r) => r.name.trim());
      if (!title) return problem('Supplier ka naam likhiye.');
      if (options.takenNames.map(N.norm).includes(N.norm(title))) return problem('Is naam ka supplier pehle se hai.');
      if (contactType === 'whatsapp' && !phone && !keptDemo) return problem('10 ank ka WhatsApp number likhiye.');
      if (contactType === 'website' && !site) return problem('Sahi website likhiye, jaise sharmatraders.com');
      if (!filled.length && !categories.size) return problem('Kam se kam ek item ya category add karein.');
      saved = true;
      options.onSave(N.buildSupplier({
        name: title, items: filled, categories: [...categories], language: language.value,
        whatsapp: keptDemo ? 'demo' : phone, website: site,
      }, catalog, options.domain));
    }

    container.replaceChildren(el('div', { class: 'form' },
      el('h3', {}, L(old ? 'Supplier badlo' : 'Naya supplier')),
      field(L('Supplier ka naam'), name),
      el('div', { class: 'field' }, el('span', {}, L('Order kaise bhejein?')),
        choice([['whatsapp', 'WhatsApp'], ['website', L('Website')]], contactType, (v) => { contactType = v; showContact(); }, 'segment')),
      whatsappField, websiteField,
      el('div', { class: 'slab' }, el('h3', {}, L('Kya kya milta hai?')), box, status, readSite),
      el('div', { class: 'field' }, el('span', {}, L('Poori category')), groups),
      list,
      field(L('Message ki bhasha'), language),
      error,
      button(L('Supplier save karo'), save),
      button(L('Wapas'), options.onCancel, 'secondary')));
    showContact();
    drawGroups();
    drawRows();
  }

  /* ---------- phone + PIN ---------- */
  /* options: {mode: 'login'|'register', onSubmit(phone, pin) -> error text or null, onCancel(), cancelText} */
  function loginForm(container, options) {
    const register = options.mode === 'register';
    const phone = input({ id: 'l-phone', type: 'tel', inputmode: 'tel', autocomplete: 'tel', placeholder: '98765 43210', class: 'input big' });
    const secret = (id) => input({ id, type: 'password', inputmode: 'numeric', maxlength: '6', autocomplete: register ? 'new-password' : 'current-password', class: 'input big' });
    const pin = secret('l-pin');
    const again = register && secret('l-again');
    const error = el('p', { id: 'l-error', class: 'form-error', role: 'alert', hidden: true });
    const problem = (text) => { error.textContent = text ? L(text) : ''; error.hidden = !text; };
    const go = el('button', { type: 'submit', class: 'button' }, L(register ? 'Login banao' : 'Login karo'));
    const submit = async (e) => {
      e.preventDefault();
      const number = N.phoneNumber(phone.value);
      if (!number) return problem('10 ank ka phone number likhiye.');
      if (!/^\d{6}$/.test(pin.value)) return problem('PIN 6 ank ka hona chahiye.');
      if (register && pin.value !== again.value) return problem('Dono PIN ek jaise nahi hain.');
      problem('');
      go.disabled = true;
      const failure = await options.onSubmit(number, pin.value);
      go.disabled = false;
      if (failure) problem(failure);
    };
    container.replaceChildren(el('div', { class: 'step' }, el('form', { class: 'form', onsubmit: submit, novalidate: true },
      el('h2', {}, L(register ? 'Apna login banao' : 'Login karo')),
      register && el('p', { class: 'lead' }, L('Isi phone number aur PIN se kisi bhi phone pe aapka data khulega.')),
      field(L('Phone number'), phone), field(L('6 ank ka PIN'), pin), again && field(L('PIN dobara'), again),
      error, go, button(L(options.cancelText || 'Wapas'), options.onCancel, 'secondary'))));
    window.scrollTo(0, 0);
  }

  /* ---------- first-run setup ---------- */
  /* options: {profile (when editing), catalog, accounts, onAccount(key), onLanguage(code), onDone(draft), onSample(), onCancel()} */
  function start(container, options) {
    const editing = Boolean(options.profile);
    let draft = { step: editing ? 'name' : 'welcome', profile: Object.assign({}, options.profile), suppliers: [], items: [] };
    if (!editing) {
      try { draft = Object.assign(draft, JSON.parse(localStorage.getItem(DRAFT) || '{}')); } catch { /* start over */ }
    }
    const profile = draft.profile;
    const keep = () => { if (!editing) try { localStorage.setItem(DRAFT, JSON.stringify(draft)); } catch { /* private mode */ } };
    const go = (step) => { draft.step = step; keep(); draw(); window.scrollTo(0, 0); };
    const catalog = () => options.catalog.concat(draft.items);
    const finish = () => { localStorage.removeItem(DRAFT); options.onDone(draft); };

    // One question, one box. Enter or the button moves on.
    function textStep(title, key, placeholder, next, back) {
      const box = input({ id: 'setup-input', class: 'input big', value: profile[key] || '', placeholder: L(placeholder), 'aria-label': L(title) });
      const error = el('p', { class: 'form-error', role: 'alert', hidden: true }, L('Yahan likhiye ya Wispr se boliye.'));
      const submit = (e) => {
        e.preventDefault();
        const value = tidy(box.value);
        if (!value) { error.hidden = false; return; }
        profile[key] = value;
        go(next);
      };
      return [el('form', { class: 'form', onsubmit: submit }, el('h2', {}, L(title)), box, error,
        el('button', { type: 'submit', class: 'button' }, L('Aage')), back)];
    }
    const backTo = (step) => button(L('Peeche'), () => go(step), 'secondary');
    const cancel = () => button(L('Rehne do'), options.onCancel, 'secondary');

    const steps = {
      welcome: () => {
        const accounts = options.accounts || [];
        const languages = choice(Object.entries(window.I18N.LANGUAGES), window.I18N.code, options.onLanguage, 'segment languages');
        languages.setAttribute('aria-label', L('Bhasha'));
        return [
          languages,
          el('h2', {}, L(accounts.length ? 'Apna account chuniye' : 'Apni dukaan set karo')),
          !accounts.length && el('p', { class: 'lead' }, L('Naam bataiye, supplier jodiye, phir bas boliye. Sab isi phone mein yaad rahega.')),
          el('div', { class: 'tiles' }, accounts.map((a) => el('button', { type: 'button', class: 'account', onclick: () => options.onAccount(a.key) },
            el('strong', {}, a.business), el('small', {}, a.name)))),
          button(L(accounts.length ? 'Naya account' : 'Shuru karo'), () => go('name'), accounts.length ? 'secondary' : ''),
          button(L('Phone number se login'), options.onLogin, 'secondary'),
          button(L('Sample data se dekho'), () => { localStorage.removeItem(DRAFT); options.onSample(); }, 'secondary'),
        ];
      },
      name: () => textStep('Aapka naam?', 'name', 'Jaise Meena', 'business', editing ? cancel() : backTo('welcome')),
      business: () => textStep('Business ka naam?', 'business', 'Jaise Meena Kirana', 'type', backTo('name')),
      type: () => [
        el('h2', {}, L('Kya chalate ho?')),
        choice(Object.entries(TYPES).map(([key, t]) => [key, el('strong', {}, L(t.label)), el('small', {}, L(t.hint))]),
          profile.type, (type) => {
            if (profile.type !== type) Object.assign(profile, { type, kind: '', sells: '' });
            go('kind');
          }, 'tiles'),
        backTo('business'),
      ],
      kind: () => {
        const type = TYPES[profile.type];
        const sells = profile.type === 'shop' && el('textarea', {
          id: 'setup-sells', class: 'big-box', rows: '3', placeholder: L('Jaise atta, chawal, sabun, biscuit'), oninput: (e) => { profile.sells = e.target.value; keep(); },
        });
        if (sells) sells.value = profile.sells || '';
        return [
          el('h2', {}, L(type.ask)),
          choice(type.kinds.map((k) => [k, L(k)]), profile.kind, (kind) => { profile.kind = kind; keep(); }),
          sells && field(L('Kya kya bechte ho?'), sells),
          button(L('Aage'), () => (editing ? finish() : go('suppliers'))),
          backTo('type'),
        ];
      },
      suppliers: () => [
        el('h2', {}, L('Aapke supplier')),
        !draft.suppliers.length && el('p', { class: 'lead' }, L('Jinse saamaan mangate ho, unhe jodiye. WhatsApp number ya website, dono chalega.')),
        draft.suppliers.map((s, i) => el('div', { class: 'card entry' },
          el('div', {}, el('strong', {}, s.name),
            el('small', {}, [...(s.categories || []).map((c) => L(CATEGORIES[c])), ...s.items.map((o) => o.name)].join(', '))),
          button(L('Badlo'), () => form(i), 'secondary small'))),
        button(L('Supplier jodo'), () => form(null), draft.suppliers.length ? 'secondary' : ''),
        draft.suppliers.length ? button(L('Ho gaya'), () => go('done')) : button(L('Baad mein jodunga'), () => go('done'), 'secondary'),
        backTo('kind'),
      ],
      done: () => [
        el('h2', {}, L('Sab yaad rakh liya')),
        el('p', { class: 'lead' }, L('{0}: {1} supplier. Ab bas boliye.', profile.business, draft.suppliers.length)),
        el('p', { class: 'lead' }, L('Dusre phone pe bhi chahiye? Phone number aur PIN banaiye.')),
        button(L('Login banao'), () => { draft.wantsLogin = true; finish(); }),
        button(L('Bina login shuru karein'), finish, 'secondary'),
        backTo('suppliers'),
      ],
    };

    function form(index) {
      const old = index === null ? null : draft.suppliers[index];
      supplierForm(container, {
        supplier: old,
        catalog: catalog(),
        domain: profile.type,
        takenNames: draft.suppliers.filter((s) => s !== old).map((s) => s.name),
        onSave: ({ supplier, newItems }) => {
          draft.items.push(...newItems);
          if (old) draft.suppliers[index] = supplier;
          else draft.suppliers.push(supplier);
          go('suppliers');
        },
        onCancel: () => go('suppliers'),
      });
      window.scrollTo(0, 0);
    }

    function draw() {
      // A saved draft can point past an answer that is missing.
      if (['kind', 'suppliers', 'done'].includes(draft.step) && !TYPES[profile.type]) draft.step = 'type';
      const nodes = (steps[draft.step] || steps.welcome)().flat().filter(Boolean);
      container.replaceChildren(el('div', { class: 'step' }, nodes));
      const first = container.querySelector('#setup-input');
      if (first) first.focus();
    }
    draw();
  }

  window.UI = { el, button, autoSubmit, keyMissing };
  window.Setup = { start, supplierForm, loginForm, TYPES, CATEGORIES };
})();
