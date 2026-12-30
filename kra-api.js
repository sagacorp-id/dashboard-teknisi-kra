/* KRA standalone: pengganti window.claude (konektor Google Sheets/Drive, database, AI) lewat Apps Script "KRA Dashboard API". */
(function () {
  'use strict';
  var URL_API = window.KRA_API_URL || '';
  var SESI_KEY = 'aiGilangSesi', INFO_KEY = 'kraSesiInfo';
  var siapURL = /^https:\/\/script\.google(usercontent)?\.com\//.test(URL_API);

  function token() { try { return sessionStorage.getItem(SESI_KEY) || localStorage.getItem(SESI_KEY); } catch (e) { return null; } }
  function info() { try { return JSON.parse(localStorage.getItem(INFO_KEY) || '{}') || {}; } catch (e) { return {}; } }
  function simpanInfo(o) { try { localStorage.setItem(INFO_KEY, JSON.stringify(o)); } catch (e) {} }

  function kirim(body) {
    if (!siapURL) return Promise.reject({ code: 'server_unavailable', message: 'Alamat server belum diisi di config.js' });
    return fetch(URL_API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(body), redirect: 'follow', cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw { code: 'upstream_error', message: 'Server menjawab HTTP ' + r.status }; return r.json(); },
        function () { throw { code: 'server_unavailable', message: 'Server dashboard tidak terjangkau. Cek internet.' }; });
  }

  /* ---- sesi berakhir di server → kembali ke layar masuk ---- */
  var habisSekali = false;
  function sesiHabis() {
    if (habisSekali) return; habisSekali = true;
    var t = token(), inf = info(); if (t) { delete inf[t]; simpanInfo(inf); }
    try { localStorage.removeItem(SESI_KEY); sessionStorage.removeItem(SESI_KEY); } catch (e) {}
    setTimeout(function () {
      var app = document.getElementById('app'), b = document.getElementById('logoutBtn');
      if (app && !app.hidden && b) b.click();
      var m = document.getElementById('gateMsg'); if (m) m.textContent = 'Sesi berakhir. Silakan masuk lagi dengan kode akses.';
      habisSekali = false;
    }, 50);
  }

  /* ---- antrean: panggilan dalam ±25 ms dikirim sekali jalan ---- */
  var antre = [], tm = 0;
  function panggil(op, args) {
    if (!token()) return Promise.reject({ code: 'not_granted', message: 'Belum masuk' });
    return new Promise(function (ok, no) { antre.push({ op: op, args: args || {}, ok: ok, no: no }); if (!tm) tm = setTimeout(siram, 25); });
  }
  function siram() {
    tm = 0; var a = antre.splice(0, 40); if (antre.length) tm = setTimeout(siram, 0);
    var t = token(); if (!t) { a.forEach(function (x) { x.no({ code: 'not_granted', message: 'Belum masuk' }); }); return; }
    kirim({ aksi: 'batch', token: t, calls: a.map(function (x) { return { op: x.op, args: x.args }; }) }).then(function (res) {
      if (!res || !res.ok) { if (res && res.code === 'sesi_habis' && t === token()) sesiHabis(); a.forEach(function (x) { x.no({ code: (res && res.code) || 'upstream_error', message: res && res.message }); }); return; }
      (res.hasil || []).forEach(function (h, i) { if (!a[i]) return; if (h.ok) a[i].ok(h.hasil); else a[i].no({ code: h.code || 'tool_error', message: h.message || '' }); });
    }, function (e) { a.forEach(function (x) { x.no(e); }); });
  }

  /* ---- penjaga langganan: berhenti saat tab tersembunyi, langsung segar saat tampil lagi ---- */
  var penjaga = [];
  function jaga(fn, jeda) {
    var w = { fn: fn, jeda: jeda, akhir: 0, tm: 0, mati: false };
    w.jalan = function () { if (w.mati) return; clearTimeout(w.tm); w.akhir = Date.now(); try { fn(); } catch (e) {} w.tm = setTimeout(w.cek, w.jeda); };
    w.cek = function () { if (w.mati) return; if (document.hidden) { w.tm = setTimeout(w.cek, 5000); return; } w.jalan(); };
    penjaga.push(w); setTimeout(w.jalan, 0);
    return function () { w.mati = true; clearTimeout(w.tm); var i = penjaga.indexOf(w); if (i >= 0) penjaga.splice(i, 1); };
  }
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) return;
    penjaga.forEach(function (w) { if (Date.now() - w.akhir > 15000) w.jalan(); });
  });

  /* ---- "mcp": Google Sheets & Drive ---- */
  var mcp = {
    callTool: function (server, tool, input) { return panggil(tool, input).then(function (p) { return { payload: p }; }); },
    watchTool: function (server, tool, input, cb, opts) {
      var w = { tool: tool }, lepas = jaga(function () {
        panggil(tool, input).then(function (p) { if (!w.mati) cb({ type: 'data', result: { payload: p, cache: { storedAt: Date.now() } } }); },
          function (e) { if (!w.mati && e.code !== 'not_granted') cb({ type: 'error', error: e }); });
      }, (opts && opts.refetchInterval) || 60000);
      return function () { w.mati = true; lepas(); };
    },
    invalidate: function () { penjaga.forEach(function (w) { w.akhir = 0; }); setTimeout(function () { penjaga.forEach(function (w) { if (!w.mati && Date.now() - w.akhir > 2000) w.jalan(); }); }, 300); return Promise.resolve(); }
  };

  /* ---- "db": tiruan sederhana gaya Firestore di atas tab DB ---- */
  var dbPantau = {};
  function salin(x) { return x === undefined ? undefined : JSON.parse(JSON.stringify(x)); }
  function snapDoc(path, r) {
    var id = path.split('/').pop(), ada = !!(r && r.exists);
    return { id: id, exists: ada, data: function () { return ada ? salin(r.data) : undefined; }, ref: docRef(path) };
  }
  function senggol(path) {   // setelah menulis: pemantau dokumen/koleksi itu dibaca ulang
    var kol = path.split('/')[0];
    setTimeout(function () { [path, kol + '/*'].forEach(function (k) { (dbPantau[k] || []).forEach(function (f) { f(); }); }); }, 150);
  }
  function pantau(kunci, jeda, ambil, cb, err) {
    var akhir = null, mati = false;
    var tarik = function () { ambil().then(function (s) { if (mati) return; var j = JSON.stringify(s.__j); if (j === akhir) return; akhir = j; cb(s); }, function (e) { if (!mati && e.code !== 'not_granted' && err) err(e); }); };
    (dbPantau[kunci] = dbPantau[kunci] || []).push(tarik);
    var lepas = jaga(tarik, jeda);
    return function () { mati = true; lepas(); var l = dbPantau[kunci] || [], i = l.indexOf(tarik); if (i >= 0) l.splice(i, 1); };
  }
  function docRef(path) {
    var r = {
      id: path.split('/').pop(), path: path,
      get: function () { return panggil('db_get', { path: path }).then(function (x) { return snapDoc(path, x); }); },
      set: function (d) { return panggil('db_set', { path: path, data: salin(d) }).then(function () { senggol(path); }); },
      update: function (d) { return panggil('db_update', { path: path, data: salin(d) }).then(function () { senggol(path); }); },
      delete: function () { return panggil('db_delete', { path: path }).then(function () { senggol(path); }); },
      onSnapshot: function (cb, err) {
        return pantau(path, 15000, function () { return panggil('db_get', { path: path }).then(function (x) { var s = snapDoc(path, x); s.__j = x; return s; }); }, cb, err);
      }
    };
    return r;
  }
  function kolRef(nama) {
    var daftar = function () {
      return panggil('db_list', { koleksi: nama }).then(function (rows) {
        var docs = (rows || []).map(function (x) { return snapDoc(nama + '/' + x.id, { exists: true, data: x.data }); });
        return { docs: docs, empty: !docs.length, size: docs.length, forEach: function (f) { docs.forEach(f); }, __j: rows };
      });
    };
    return {
      id: nama, doc: function (id) { return docRef(nama + '/' + id); },
      get: daftar,
      add: function (d) { return panggil('db_add', { koleksi: nama, data: salin(d) }).then(function (x) { senggol(nama + '/' + x.id); return docRef(nama + '/' + x.id); }); },
      onSnapshot: function (cb, err) { return pantau(nama + '/*', 30000, daftar, cb, err); }
    };
  }
  var db = { doc: docRef, collection: kolRef };

  /* ---- "sample": Tanya asisten lewat server (Gemini / Groq, bergantian bila satu kena limit) ---- */
  function sample(input, opts) {
    opts = opts || {};
    var msgs = (typeof input === 'string' ? [{ role: 'user', content: input }] : input.map(function (m) { return { role: m.role, content: String(m.content) }; }));
    var gabung = []; msgs.forEach(function (m) { var a = gabung[gabung.length - 1]; if (a && a.role === m.role && typeof a.content === 'string') a.content += '\n\n' + m.content; else gabung.push(m); });
    var alat = (opts.tools || []).map(function (t) { return { name: t.name, description: t.description, input_schema: t.inputSchema || { type: 'object', properties: {} } }; });
    var semua = '', putaran = 0, sig = opts.signal, penyedia = '', cadangan = false;
    function batal() { return { code: 'cancelled', message: 'Dihentikan', text: semua }; }
    function langkah() {
      if (sig && sig.aborted) return Promise.reject(batal());
      var t = token(); if (!t) return Promise.reject({ code: 'not_granted', message: 'Belum masuk' });
      return kirim({ aksi: 'ai', token: t, messages: gabung, tools: alat.length ? alat : undefined, penyedia: penyedia || undefined }).then(function (res) {
        if (sig && sig.aborted) throw batal();
        if (!res || !res.ok) { if (res && res.code === 'sesi_habis') sesiHabis(); throw { code: (res && res.code) || 'upstream_error', message: res && res.message, text: semua || undefined }; }
        var m = res.hasil || {}; if (m.penyedia) { penyedia = m.penyedia; if (m.cadangan) cadangan = true; }
        var isi = m.content || [], teks = isi.filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('');
        if (teks) { var delta = (semua ? '\n\n' : '') + teks; semua += delta; if (opts.onText) try { opts.onText({ text: semua, delta: delta }); } catch (e) {} }
        var pakai = isi.filter(function (b) { return b.type === 'tool_use'; });
        if (m.stop_reason === 'tool_use' && pakai.length && putaran++ < 5) {
          gabung.push({ role: 'assistant', content: isi });
          return Promise.all(pakai.map(function (b) {
            var tool = (opts.tools || []).filter(function (x) { return x.name === b.name; })[0];
            return Promise.resolve().then(function () { if (!tool) throw new Error('alat tidak ada'); return tool.execute(b.input || {}, { signal: sig || new AbortController().signal }); })
              .then(function (h) { return { type: 'tool_result', tool_use_id: b.id, content: typeof h === 'string' ? h : JSON.stringify(h === undefined ? null : h).slice(0, 32000) }; },
                function (e) { return { type: 'tool_result', tool_use_id: b.id, is_error: true, content: 'Error: ' + ((e && e.message) || e) }; });
          })).then(function (hasil) { gabung.push({ role: 'user', content: hasil }); return langkah(); });
        }
        if (!semua) throw { code: 'empty_completion', message: 'Jawaban kosong' };
        var model = String(m.model || '');
        return { text: semua, truncated: m.stop_reason === 'max_tokens', modelTierApplied: 'default', penyedia: penyedia, model: model, cadangan: cadangan };
      });
    }
    return Promise.resolve().then(langkah);
  }
  sample.json = function (input, opts) { return sample(input, opts).then(function (r) { var t = r.text, m = t.match(/```(?:json)?\s*([\s\S]*?)```/); try { return JSON.parse(m ? m[1] : t.slice(Math.min.apply(null, [t.indexOf('{'), t.indexOf('[')].filter(function (i) { return i >= 0; })))); } catch (e) { throw { code: 'invalid_json', message: 'Bukan JSON', text: t }; } }); };
  sample.limits = function () { return Promise.resolve({ maxPromptBytes: 262144, modelTiers: ['default', 'quick', 'complex'] }); };

  /* ---- window.claude pengganti ---- */
  window.claude = { use: function (n) { return Promise.resolve(n === 'mcp' ? mcp : n === 'db' ? db : n === 'sample' ? sample : null); } };

  /* ---- masuk/keluar: dipakai halaman (lihat build.py) ---- */
  function sesiKirim(body) {   // aksi akun/AI yang butuh sesi; server lama (API-1.0) menjawab "Aksi tidak dikenal"
    var t = token(); if (!t) return Promise.reject({ code: 'not_granted', message: 'Belum masuk' });
    body.token = t;
    return kirim(body).then(function (r) {
      if (r && r.code === 'sesi_habis') { sesiHabis(); throw { code: 'sesi_habis', message: r.message }; }
      if (r && r.ok === false && /Aksi tidak dikenal/i.test(r.message || '')) return { ok: false, message: 'Server dashboard masih versi lama. Jalankan UPDATE_DASHBOARD.bat untuk memperbaruinya.' };
      return r;
    });
  }
  var AKSES = {}, NAMA = {};
  (function () { var inf = info(), skr = Date.now(), t = token(); Object.keys(inf).forEach(function (k) { if (inf[k] && inf[k].exp > skr) { AKSES[k] = inf[k].peran; NAMA[k] = inf[k].nama; } else delete inf[k]; }); simpanInfo(inf);
    if (t && !AKSES[t]) { try { localStorage.removeItem(SESI_KEY); sessionStorage.removeItem(SESI_KEY); } catch (e) {} } })();
  /* FU Teknisi (folder fu/): kode akses dashboard = PIN FU, jadi sesi FU dibuat sekalian saat login. PIN tetap diperiksa server FU. */
  window.KRA_FU_API = 'https://script.google.com/macros/s/AKfycbyvkm798JC-NozoODjmtWOng7Kt9PC2-FXgDNlLrk6DqV0yDq9YzmEt-ywWxqzDHuPO/exec';
  var FU_KODE = { GILANG: 'SG', FUAD: 'FU', RYAN: 'RY' };
  var fuUrut = 0;
  function fuMasuk(peran, pin) {
    var urut = ++fuUrut;
    var kode = FU_KODE[peran]; if (!kode || !window.KRA_FU_API) return null;
    var batas = new Promise(function (ok) { setTimeout(ok, 8000); });
    var kerja = fetch(window.KRA_FU_API, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ action: 'masuk', arg: { kode: kode, pin: String(pin).trim() }, token: null }) })
      .then(function (r) { return r.json(); }).then(function (j) {
        if (!j || !j.ok || !j.data || !j.data.token || urut !== fuUrut) return;
        localStorage.setItem('ikk-sesi', JSON.stringify({ kode: j.data.kode, token: j.data.token, exp: j.data.exp })); localStorage.setItem('kraFuOto', kode);
      }).catch(function () {});
    return Promise.race([kerja, batas]);
  }
  window.KRA = {
    standalone: true,
    aksesAwal: function () { return AKSES; },
    namaAwal: function () { return NAMA; },
    masuk: function (kode, ingat) {
      return kirim({ aksi: 'masuk', kode: kode, ingat: !!ingat }).then(function (r) {
        if (!r || !r.ok) { var e = new Error((r && r.message) || 'Gagal masuk'); e.code = r && r.code; throw e; }
        if (!r.peran) return null;
        AKSES[r.token] = r.peran; NAMA[r.token] = r.nama || r.peran;
        var inf = info(); inf[r.token] = { peran: r.peran, nama: r.nama || r.peran, exp: r.exp }; simpanInfo(inf);
        window.KRA.fuSiap = fuMasuk(r.peran, kode);
        return r.token;
      });
    },
    gantiKode: function (lama, baru) { return sesiKirim({ aksi: 'gantiKode', lama: lama, baru: baru }); },
    aiInfo: function () { return sesiKirim({ aksi: 'aiInfo' }); },
    aiAtur: function (o) { return sesiKirim({ aksi: 'aiAtur', urutan: o && o.urutan, kunci: o && o.kunci, model: o && o.model }); },
    aiTes: function (k) { return sesiKirim({ aksi: 'aiTes', penyedia: k }); },
    stokMasuk: function () { return sesiKirim({ aksi: 'stokMasuk' }); },
    stokAtur: function (sandi) { return sesiKirim({ aksi: 'stokAtur', sandi: sandi || '' }); },
    keluar: function () {
      fuUrut++;
      var t = token(); if (!t) return;
      var inf = info(); delete inf[t]; simpanInfo(inf); delete AKSES[t];
      kirim({ aksi: 'keluar', token: t }).catch(function () {});
    }
  };
  document.addEventListener('click', function (e) { var b = e.target && e.target.closest && e.target.closest('#logoutBtn'); if (b) window.KRA.keluar(); }, true);

  /* ---- aplikasi terpasang (PWA) ---- */
  if ('serviceWorker' in navigator && location.protocol === 'https:') window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () {}); });
})();
