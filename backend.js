/* Таверна статика: связь с базой Supabase и вход через Discord.
   Сайт писался под claude.ai и просит у страницы window.claude.use('db') и use('user').
   Здесь эти два объекта сделаны поверх Supabase, поэтому логика сайта не меняется.
   db.collection(c).onSnapshot(fn) · db.collection(c).doc() · db.doc('c/id').set/update/delete
   user.isOwner() · user.id()                                                        */
(function () {
  'use strict';
  var CFG = window.TAVERN_CONFIG || {};
  var configured = !!(CFG.supabaseUrl && CFG.supabaseAnonKey && !/ВСТАВЬ/.test(CFG.supabaseUrl + CFG.supabaseAnonKey));
  var SB = (configured && window.supabase && window.supabase.createClient)
    ? window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: 'pkce' },
        realtime: { params: { eventsPerSecond: 20 } }
      })
    : null;
  window.TAVERN = { configured: configured, client: SB, me: null, rlExists: false, isRL: false,
    /* database functions the page calls directly (Discord settings); errors come back with their Postgres code */
    rpc: async function (name, args) {
      if (!SB) throw new Error('offline');
      var r = await SB.rpc(name, args || {});
      if (r.error) { var x = new Error(r.error.message || 'error'); x.code = r.error.code; throw x; }
      return r.data;
    } };

  /* ---------- who is here ---------- */
  var session = null, admins = [], authDone = false;
  function nameOf(u) {
    var m = (u && u.user_metadata) || {}, cc = m.custom_claims || {};
    return String(cc.global_name || m.full_name || m.name || m.user_name || 'Игрок').slice(0, 40);
  }
  var authReady = (async function () {
    if (!SB) return;
    try { var s = await SB.auth.getSession(); session = (s && s.data && s.data.session) || null; } catch (e) { session = null; }
    try { var a = await SB.from('admins').select('uid'); admins = ((a && a.data) || []).map(function (x) { return x.uid; }); } catch (e) { admins = []; }
    /* после входа Discord возвращает на сайт с ?code=… — убираем это из адреса */
    try {
      var u = new URL(location.href);
      if (u.searchParams.has('code') || u.searchParams.has('error')) {
        var err = u.searchParams.get('error_description');
        ['code', 'error', 'error_code', 'error_description', 'state'].forEach(function (k) { u.searchParams.delete(k); });
        history.replaceState(null, '', u.pathname + (u.search || '') + u.hash);
        if (err) window.TAVERN.loginError = err;
      }
    } catch (e) {}
    var me = session && session.user;
    window.TAVERN.me = me ? { id: me.id, name: nameOf(me), avatar: (me.user_metadata || {}).avatar_url || '' } : null;
    window.TAVERN.rlExists = admins.length > 0;
    window.TAVERN.isRL = !!me && admins.indexOf(me.id) >= 0;
    authDone = true;
    SB.auth.onAuthStateChange(function (ev, s) {
      if (!authDone) return;
      var was = session && session.user && session.user.id, now = s && s.user && s.user.id;
      session = s || null;
      if (ev === 'SIGNED_OUT' || (now && was !== now)) location.reload();
    });
  })();

  /* ---------- documents: local copy of the whole base + live updates ---------- */
  var cache = {}, stamp = {}, subs = {}, emitT = {}, started = false, loadedOnce = false, loadSeq = 0;
  function ens(c) { if (!cache[c]) cache[c] = {}; if (!stamp[c]) stamp[c] = {}; if (!subs[c]) subs[c] = []; }
  function deepFreeze(o) { Object.keys(o).forEach(function (k) { var v = o[k]; if (v && typeof v === 'object') deepFreeze(v); }); return Object.freeze(o); }
  function snap(c) {
    ens(c);
    return { metadata: { fromCache: !loadedOnce }, docs: Object.keys(cache[c]).map(function (id) {
      var raw = cache[c][id];
      return { id: id, data: function () { return deepFreeze(JSON.parse(JSON.stringify(raw))); } };
    }) };
  }
  function emit(c) {
    ens(c); if (emitT[c]) return;
    emitT[c] = setTimeout(function () {
      emitT[c] = null; var s = snap(c);
      subs[c].slice().forEach(function (h) { try { h.next(s); } catch (e) { console.error(e); } });
    }, 0);
  }
  function newer(c, id, at) { var old = stamp[c] && stamp[c][id]; return !old || !at || Date.parse(at) >= Date.parse(old); }
  function put(c, id, data, at) { ens(c); if (!newer(c, id, at)) return; cache[c][id] = data; if (at) stamp[c][id] = at; emit(c); }
  function drop(c, id) { ens(c); if (id in cache[c]) { delete cache[c][id]; delete stamp[c][id]; emit(c); } }

  async function loadAll() {
    var seq = ++loadSeq, rows = [], from = 0, STEP = 1000;
    for (;;) {
      var r = await SB.from('docs').select('coll,id,data,updated_at').order('coll').order('id').range(from, from + STEP - 1);
      if (r.error) throw r.error;
      rows = rows.concat(r.data || []);
      if (!r.data || r.data.length < STEP) break;
      from += STEP;
    }
    if (seq !== loadSeq) return;
    var fresh = {};
    rows.forEach(function (row) { (fresh[row.coll] = fresh[row.coll] || {})[row.id] = row; });
    var colls = {}; Object.keys(cache).concat(Object.keys(fresh)).concat(Object.keys(subs)).forEach(function (c) { colls[c] = 1; });
    loadedOnce = true;
    Object.keys(colls).forEach(function (c) {
      ens(c); var f = fresh[c] || {};
      Object.keys(cache[c]).forEach(function (id) { if (!f[id]) { delete cache[c][id]; delete stamp[c][id]; } });
      Object.keys(f).forEach(function (id) { cache[c][id] = f[id].data; stamp[c][id] = f[id].updated_at; });
      emit(c);
    });
  }
  function failAll(e) { Object.keys(subs).forEach(function (c) { subs[c].forEach(function (h) { if (h.error) try { h.error(e); } catch (x) {} }); }); }
  var hiddenAt = 0, wasDown = false;
  function start() {
    if (started || !SB) return; started = true;
    SB.channel('tavern-docs')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'docs' }, function (p) {
        if (p.eventType === 'DELETE') { var o = p.old || {}; if (o.coll && o.id) drop(o.coll, o.id); return; }
        var n = p.new; if (n && n.coll && n.id) put(n.coll, n.id, n.data || {}, n.updated_at);
      })
      .subscribe(function (status) {
        if (status === 'SUBSCRIBED') { if (wasDown) { wasDown = false; loadAll().catch(function () {}); } }
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') wasDown = true;
      });
    loadAll().catch(function (e) { console.error(e); failAll(e); });
    document.addEventListener('visibilitychange', function () {
      if (document.hidden) { hiddenAt = Date.now(); return; }
      if (hiddenAt && Date.now() - hiddenAt > 60000) loadAll().catch(function () {});
    });
  }

  function err(e) {
    var x = new Error((e && e.message) || 'error'), c = e && e.code;
    x.code = (c === '42501' || c === '23514' || c === 'PGRST301' || /row-level security|permission denied|violates check/i.test(x.message)) ? 'invalid_argument' : 'unavailable';
    return x;
  }
  function denied() { var x = new Error('rule'); x.code = 'invalid_argument'; return x; }
  function plain(d) { return JSON.parse(JSON.stringify(d || {})); }
  function needLogin() { if (!session) return Promise.reject(denied()); return null; }
  function docRef(c, id) {
    return {
      id: id, path: c + '/' + id,
      set: async function (d) {
        var n = needLogin(); if (n) return n;
        var data = plain(d);
        var r = await SB.from('docs').upsert({ coll: c, id: id, data: data }, { onConflict: 'coll,id' }).select('updated_at');
        if (r.error) throw err(r.error);
        if (!r.data || !r.data.length) throw denied();
        put(c, id, data, r.data[0].updated_at);
      },
      update: async function (d) {
        var n = needLogin(); if (n) return n;
        var r = await SB.rpc('doc_update', { p_coll: c, p_id: id, p_patch: plain(d) });
        if (r.error) throw err(r.error);
        if (r.data && typeof r.data === 'object') { ens(c); cache[c][id] = r.data; delete stamp[c][id]; emit(c); }
      },
      delete: async function () {
        var n = needLogin(); if (n) return n;
        var r = await SB.from('docs').delete().eq('coll', c).eq('id', id).select('id');
        if (r.error) throw err(r.error);
        if ((!r.data || !r.data.length) && cache[c] && cache[c][id]) throw denied();
        drop(c, id);
      }
    };
  }
  function autoId() { var s = '', a = 'abcdefghijklmnopqrstuvwxyz0123456789'; for (var i = 0; i < 20; i++) s += a[Math.floor(Math.random() * a.length)]; return s; }
  var db = {
    collection: function (c) {
      return {
        onSnapshot: function (next, error) {
          ens(c); var h = { next: next, error: error }; subs[c].push(h); start();
          if (loadedOnce) emit(c);
          return function () { var i = subs[c].indexOf(h); if (i >= 0) subs[c].splice(i, 1); };
        },
        doc: function (id) { return docRef(c, id || autoId()); }
      };
    },
    doc: function (path) { var i = path.indexOf('/'); return docRef(path.slice(0, i), path.slice(i + 1)); }
  };
  var user = {
    isOwner: async function () { await authReady; return !!session && admins.indexOf(session.user.id) >= 0; },
    id: async function () { await authReady; return session ? session.user.id : null; },
    can: async function () { await authReady; return !!session; }
  };
  window.claude = { use: async function (name) {
    if (!SB) return null;
    await authReady;
    return name === 'db' ? db : name === 'user' ? user : null;
  } };

  /* ---------- the sign-in bar in the header ---------- */
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  async function login() {
    try {
      var back = location.origin + location.pathname;
      var r = await SB.auth.signInWithOAuth({ provider: 'discord', options: { redirectTo: back } });
      if (r && r.error) throw r.error;
    } catch (e) { alert('Не получилось открыть вход через Discord: ' + ((e && e.message) || e)); }
  }
  async function logout() { try { await SB.auth.signOut(); } catch (e) {} location.reload(); }
  async function becomeRL(b) {
    b.disabled = true;
    try {
      var r = await SB.rpc('claim_rl');
      if (r.error) throw r.error;
      if (r.data === true) location.reload();
      else { alert('РЛ у сайта уже есть. Если это ошибка — смотри инструкцию, раздел «Сменить РЛа».'); b.remove(); }
    } catch (e) { b.disabled = false; alert('Не получилось: ' + ((e && e.message) || e)); }
  }
  async function renderBar() {
    var host = document.getElementById('authbar'); if (!host) return;
    host.textContent = '';
    if (!configured) { host.appendChild(el('span', 'auth-warn', 'Сайт ещё не подключён к базе: впиши адрес и ключ в config.js')); return; }
    if (!SB) { host.appendChild(el('span', 'auth-warn', 'Не загрузилась библиотека базы. Обнови страницу.')); return; }
    await authReady;
    var T = window.TAVERN;
    if (T.loginError) host.appendChild(el('span', 'auth-warn', 'Вход не удался: ' + T.loginError));
    if (!T.me) {
      var b = el('button', 'btn sm discord', 'Войти через Discord'); b.type = 'button';
      b.addEventListener('click', login); host.appendChild(b);
      return;
    }
    var who = el('span', 'auth-who');
    if (T.me.avatar && /^https:\/\/cdn\.discordapp\.com\//.test(T.me.avatar)) { var img = el('img'); img.src = T.me.avatar; img.alt = ''; img.width = 22; img.height = 22; who.appendChild(img); }
    who.appendChild(el('span', null, T.me.name + (T.isRL ? ' · РЛ' : '')));
    host.appendChild(who);
    if (!T.rlExists) {
      var rb = el('button', 'btn sm', 'Я РЛ — забрать управление'); rb.type = 'button';
      rb.title = 'Работает один раз: первый, кто нажмёт, становится РЛом сайта';
      rb.addEventListener('click', function () { becomeRL(rb); }); host.appendChild(rb);
    }
    var lo = el('button', 'ghost sm', 'Выйти'); lo.type = 'button'; lo.addEventListener('click', logout); host.appendChild(lo);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', renderBar); else renderBar();
})();
