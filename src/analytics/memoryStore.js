// The same store kept in memory: used by the tests and by `npm run demo`,
// so neither ever writes to the real database.
export function memoryAnalytics() {
  const db = { installs: new Map(), events: [], actives: new Map(), stats: new Map(), visitors: new Set(), surveys: new Map(), payments: new Map() };
  const copy = (v) => structuredClone(v);
  const within = (from, envs) => (d) => d.day >= from && envs.includes(d.env);

  return {
    db,
    async upsertInstall(id, { onCreate, always }) {
      const isNew = !db.installs.has(id);
      db.installs.set(id, { ...(db.installs.get(id) || { id, ...onCreate }), ...copy(always) });
      return isNew;
    },
    async addEvents(events) { db.events.push(...copy(events)); },
    async addActive(day, installId, env) { db.actives.set(`${day}|${installId}`, { day, installId, env }); },
    async increment(scope, day, env, inc) {
      const key = `${scope}|${day}|${env}`;
      if (!db.stats.has(key)) db.stats.set(key, { scope, day, env, counts: {}, dims: {} });
      for (const [path, n] of Object.entries(inc)) {
        const parts = path.split('.');
        let at = db.stats.get(key);
        for (const part of parts.slice(0, -1)) { at[part] ??= {}; at = at[part]; }
        at[parts.at(-1)] = (at[parts.at(-1)] || 0) + n;
      }
    },
    async addVisitor(v) {
      const key = `${v.day}|${v.env}|${v.visitorId}|${v.action}`;
      if (db.visitors.has(key)) return false;
      db.visitors.add(key);
      return true;
    },
    async addSurvey(s) {
      const key = `${s.installId}|${s.attemptId}`;
      if (db.surveys.has(key)) return false;
      db.surveys.set(key, copy(s));
      return true;
    },
    async addPayment({ eventId, ...p }) {
      if (db.payments.has(eventId)) return false;
      db.payments.set(eventId, { _id: eventId, ...p });
      return true;
    },
    async stats(scope, from, envs) { return copy([...db.stats.values()].filter((d) => d.scope === scope).filter(within(from, envs))); },
    async actives(from, envs) { return [...db.actives.values()].filter(within(from, envs)); },
    async countInstalls(envs) { return [...db.installs.values()].filter((i) => envs.includes(i.env)).length; },
    async installs(since, envs, limit = 20000) {
      return copy([...db.installs.values()].filter((i) => i.lastSeen >= since && envs.includes(i.env)).sort((a, b) => b.lastSeen - a.lastSeen).slice(0, limit));
    },
    async uniqueUsers(from, envs) {
      const sets = {};
      for (const e of db.events.filter(within(from, envs))) (sets[e.name] ??= new Set()).add(e.installId);
      return Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, v.size]));
    },
    async installEvents(installId, limit = 300) {
      return db.events.filter((e) => e.installId === installId).sort((a, b) => b.ts - a.ts).slice(0, limit).map(({ name, ts, props }) => ({ name, ts, props }));
    },
    async surveys(from, envs) { return copy([...db.surveys.values()].filter(within(from, envs)).sort((a, b) => b.at - a.at)); },
    async payments(from, envs) { return copy([...db.payments.values()].filter(within(from, envs)).sort((a, b) => b.at - a.at)); },
  };
}
