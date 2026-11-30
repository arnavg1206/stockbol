/* Keeping one account the same on several devices. No DOM; also used by Node tests. */
(function (root) {
  'use strict';

  // What travels between devices. A half-answered question stays on the device that asked it.
  const FIELDS = ['profile', 'suppliers', 'items', 'mode', 'language', 'list', 'orders', 'history', 'chat', 'lastItem'];
  const KEY = {
    suppliers: (x) => x.name, items: (x) => x.name, list: (x) => x.id, orders: (x) => x.id,
    history: (x) => `${x.at}|${x.text}`, chat: (x) => `${x.at}|${x.me}`,
  };
  const NEWEST_FIRST = { orders: true, history: true };
  const LIMIT = { history: 300, chat: 50 };

  // The database does not keep the order of object keys, so compare with them sorted.
  const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]`
    : v && typeof v === 'object' ? `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`
      : JSON.stringify(v === undefined ? null : v));
  const equal = (a, b) => stable(a) === stable(b);
  const snapshot = (state) => JSON.parse(JSON.stringify(Object.fromEntries(FIELDS.map((f) => [f, state[f] === undefined ? null : state[f]]))));

  /* Three-way merge of a list: each side's additions, edits and deletions since "base" are kept.
     If both edited the same entry, this device wins. */
  function mergeList(field, base, mine, theirs) {
    const key = KEY[field];
    const index = (list) => new Map((list || []).map((x) => [key(x), x]));
    const was = index(base);
    const here = index(mine);
    const there = index(theirs);
    const result = [];
    new Set([...there.keys(), ...here.keys()]).forEach((id) => {
      const [b, m, t] = [was.get(id), here.get(id), there.get(id)];
      if (m && t) result.push(equal(m, b) ? t : m);
      else if (m) { if (!b || !equal(m, b)) result.push(m); } // gone there: keep only if new or changed here
      else if (!b || !equal(t, b)) result.push(t);
    });
    if (field === 'history' || field === 'chat' || field === 'orders') result.sort((a, b) => (NEWEST_FIRST[field] ? b.at - a.at : a.at - b.at));
    const max = LIMIT[field];
    return max ? (NEWEST_FIRST[field] ? result.slice(0, max) : result.slice(-max)) : result;
  }

  function merge(base, mine, theirs) {
    const old = base || {};
    return Object.fromEntries(FIELDS.map((f) => {
      if (KEY[f]) return [f, mergeList(f, old[f], mine[f], theirs[f])];
      return [f, equal(mine[f], old[f]) ? theirs[f] : mine[f]];
    }));
  }

  const api = { FIELDS, snapshot, merge, equal };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Sync = api;
})(typeof window !== 'undefined' ? window : globalThis);
