/**
 * KRA Dashboard API — server untuk "AI Asisten Teknisi Karanganyar" versi standalone (GitHub Pages).
 * Halaman memanggil web app ini (doPost) untuk: masuk dengan kode akses, ganti kode akses, baca/tulis Google Sheets,
 * cari file di Drive, simpan data aplikasi (pengganti database artifact), dan Tanya asisten (Gemini / Groq).
 *
 * Rahasia TIDAK ditulis di kode ini. Semua di Project Settings › Script Properties:
 *   KODE_ADMIN, KODE_MANAGER, KODE_GILANG, KODE_FUAD, KODE_RYAN  → kode akses (otomatis diubah jadi hash lalu dihapus)
 *   GEMINI_API_KEY, GROQ_API_KEY → kunci Tanya asisten (bisa diisi dari dashboard: Pengaturan › Tanya Asisten)
 *   AI_URUTAN (mis. GEMINI,GROQ), GEMINI_MODEL, GROQ_MODEL → opsional
 *   STOK_SANDI         → sandi administrator Stok PL Inter (diisi dari dashboard: Pengaturan › Stok PL Inter)
 *   DB_ID              → dibuat otomatis oleh pasang(): spreadsheet "KRA Dashboard DB"
 * File Kunci.js (bila ada) hanya dipakai sekali untuk memindahkan kunci ke Script Properties, lalu dihapus
 * pada pembaruan berikutnya. File itu tidak pernah ikut ke GitHub.
 */
var KRA = {
  VERSI: 'API-1.4',
  PERAN: ['ADMIN', 'MANAGER', 'GILANG', 'FUAD', 'RYAN'],
  SESI_INGAT_HARI: 30,          // "Ingat di perangkat ini"
  SESI_SINGKAT_JAM: 14,         // tanpa centang Ingat
  AI_PER_JAM: 80,               // batas panggilan AI per sesi per jam
  CACHE_DETIK: 20               // umur cache baca sheet (dibuang saat ada tulisan ke file yang sama)
};
var PROP = PropertiesService.getScriptProperties();
var dbMemo_ = null;

/* ================= pintu masuk ================= */
function doGet() { return json_({ ok: true, app: 'KRA Dashboard API', versi: KRA.VERSI }); }

function doPost(e) {
  dbMemo_ = null;
  var req;
  try { req = JSON.parse(e && e.postData && e.postData.contents || '{}'); } catch (x) { return json_({ ok: false, code: 'invalid_request', message: 'Permintaan rusak' }); }
  try {
    if (req.aksi === 'masuk') return json_(masuk_(req));
    if (req.aksi === 'info') { kunciAwalPindah_(); return json_({ ok: true, versi: KRA.VERSI, ai: aiAda_() }); }
    var s = sesi_(req.token);
    if (!s) return json_({ ok: false, code: 'sesi_habis', message: 'Sesi berakhir, silakan masuk lagi.' });
    if (req.aksi === 'keluar') { PROP.deleteProperty('S_' + req.token); return json_({ ok: true }); }
    if (req.aksi === 'ai') return json_(ai_(req, s));
    if (req.aksi === 'gantiKode') return json_(gantiKode_(req, s));
    if (req.aksi === 'aiInfo') return json_(aiInfo_(s));
    if (req.aksi === 'aiAtur') return json_(aiAtur_(req, s));
    if (req.aksi === 'aiTes') return json_(aiTes_(req, s));
    if (req.aksi === 'stokMasuk') return json_(stokMasuk_(s));
    if (req.aksi === 'stokAtur') return json_(stokAtur_(req, s));
    if (req.aksi === 'batch') {
      var hasil = (req.calls || []).slice(0, 60).map(function (c) {
        try { return { ok: true, hasil: jalan_(c.op, c.args || {}, s) }; } catch (x) { return galat_(x); }
      });
      return json_({ ok: true, hasil: hasil });
    }
    return json_({ ok: false, code: 'invalid_request', message: 'Aksi tidak dikenal' });
  } catch (x) { return json_(galat_(x)); }
}

function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function galat_(x) { return { ok: false, code: (x && x.code) || 'tool_error', message: String((x && x.message) || x) }; }
function salah_(code, msg) { var e = new Error(msg); e.code = code; return e; }

/* ================= kode akses & sesi ================= */
function hex_(bytes) { return bytes.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join(''); }
function hash_(teks) { return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, teks, Utilities.Charset.UTF_8)); }
function norm_(k) { return String(k || '').replace(/\s+/g, '').toUpperCase(); }
function acak_() { return hex_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, Utilities.getUuid() + Math.random() + Date.now(), Utilities.Charset.UTF_8)); }

function kodeSiap_() {   // KODE_<PERAN> (teks biasa) → HASH_<PERAN>, lalu teks biasanya dihapus
  var salt = PROP.getProperty('SALT');
  if (!salt) { salt = acak_().slice(0, 24); PROP.setProperty('SALT', salt); }
  KRA.PERAN.forEach(function (p) {
    var k = PROP.getProperty('KODE_' + p);
    if (k && norm_(k)) { PROP.setProperty('HASH_' + p, hash_(salt + norm_(k))); PROP.deleteProperty('KODE_' + p); }
  });
  return salt;
}

function masuk_(req) {
  var cache = CacheService.getScriptCache(), gagal = +(cache.get('gagal') || 0);
  if (gagal >= 20) return { ok: false, code: 'terkunci', message: 'Terlalu banyak percobaan. Coba lagi 5 menit lagi.' };
  var salt = kodeSiap_(), h = hash_(salt + norm_(req.kode)), peran = null;
  KRA.PERAN.forEach(function (p) { if (!peran && PROP.getProperty('HASH_' + p) === h) peran = p; });
  if (!peran || !norm_(req.kode)) { cache.put('gagal', String(gagal + 1), 300); Utilities.sleep(400); return { ok: true, peran: null }; }
  bersihSesi_();
  var token = acak_(), exp = Date.now() + (req.ingat ? KRA.SESI_INGAT_HARI * 864e5 : KRA.SESI_SINGKAT_JAM * 36e5);
  PROP.setProperty('S_' + token, JSON.stringify({ r: peran, n: peran, exp: exp }));
  return { ok: true, token: token, peran: peran, nama: peran, exp: exp, ai: aiAda_() };
}

function sesi_(token) {
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  var raw = PROP.getProperty('S_' + token); if (!raw) return null;
  try { var s = JSON.parse(raw); if (s.exp > Date.now()) return s; } catch (x) {}
  PROP.deleteProperty('S_' + token); return null;
}

function bersihSesi_() {
  var semua = PROP.getProperties(), skr = Date.now();
  Object.keys(semua).forEach(function (k) {
    if (k.indexOf('S_') !== 0) return;
    try { if (JSON.parse(semua[k]).exp < skr) PROP.deleteProperty(k); } catch (x) { PROP.deleteProperty(k); }
  });
}

function gantiKode_(req, s) {   // teknisi mengganti kode aksesnya sendiri dari Pengaturan
  var cache = CacheService.getScriptCache(), ck = 'gk:' + s.r, n = +(cache.get(ck) || 0);
  if (n >= 8) return { ok: false, code: 'terkunci', message: 'Terlalu banyak percobaan. Coba lagi 10 menit lagi.' };
  var salt = kodeSiap_(), lama = norm_(req.lama), baru = norm_(req.baru);
  if (!lama || PROP.getProperty('HASH_' + s.r) !== hash_(salt + lama)) { cache.put(ck, String(n + 1), 600); Utilities.sleep(400); return { ok: false, message: 'Password sekarang salah.' }; }
  if (baru.length < 4) return { ok: false, message: 'Password baru minimal 4 karakter.' };
  if (baru === lama) return { ok: false, message: 'Password baru sama dengan yang lama.' };
  var hb = hash_(salt + baru), bentrok = KRA.PERAN.some(function (p) { return p !== s.r && PROP.getProperty('HASH_' + p) === hb; });
  if (bentrok) return { ok: false, message: 'Password itu sudah dipakai akun lain. Pilih yang berbeda.' };
  PROP.setProperty('HASH_' + s.r, hb); cache.remove(ck);
  return { ok: true };
}

/* ================= Stok PL Inter: masuk administrator tanpa sandi di halaman web ================= */
var STOK_API = 'https://script.google.com/macros/s/AKfycbwF9ssRSlPRhbFgaI2MeWdUpr0iWULOfOWB7vo00-nIMUSW9EqWSepFz93u2P5hrClabg/exec';
var STOK_PERAN = ['GILANG', 'FUAD', 'RYAN', 'ADMIN', 'MANAGER'];
function stokCoba_(sandi, s) {
  var r = UrlFetchApp.fetch(STOK_API, { method: 'post', contentType: 'text/plain;charset=utf-8', payload: JSON.stringify({ fn: 'login', args: ['admin', sandi, 'kra-' + s.r.toLowerCase()] }), muteHttpExceptions: true, followRedirects: true });
  var j; try { j = JSON.parse(r.getContentText()); } catch (x) { return { ok: false, message: 'Server Stok PL tidak menjawab (HTTP ' + r.getResponseCode() + ').' }; }
  var d = j && j.ok ? j.data : null;
  if (d && d.ok && d.token) return { ok: true, token: d.token };
  return { ok: false, salah: !!(d && !d.locked), message: d && d.locked ? 'Stok PL terkunci sebentar karena sandi salah. Coba lagi 10 detik lagi.' : d ? 'Sandi administrator Stok PL tidak cocok.' : 'Server Stok PL menolak permintaan.' };
}
function stokMasuk_(s) {
  if (STOK_PERAN.indexOf(s.r) < 0) return { ok: false, message: 'Login ini memakai Stok PL sebagai pengunjung.' };
  var sandi = PROP.getProperty('STOK_SANDI'); if (!sandi) return { ok: false, message: 'Isi sandi administrator di Pengaturan › Stok PL Inter.' };
  if (PROP.getProperty('STOK_SALAH')) return { ok: false, message: 'Sandi administrator Stok PL sudah berganti. Isi ulang di Pengaturan › Stok PL Inter.' };
  var h = stokCoba_(sandi, s); if (h.salah) PROP.setProperty('STOK_SALAH', '1');   // jangan mencoba sandi salah berulang-ulang
  return h;
}
function stokAtur_(req, s) {
  if (AI_ATUR.indexOf(s.r) < 0) return { ok: false, message: 'Sandi Stok PL hanya bisa diisi oleh Gilang, admin, atau manager.' };
  var v = String(req.sandi || ''); if (!v) return { ok: true, ada: !!PROP.getProperty('STOK_SANDI') && !PROP.getProperty('STOK_SALAH') };
  if (v.length > 100) return { ok: false, message: 'Sandi terlalu panjang.' };
  var h = stokCoba_(v, s); if (!h.ok) return { ok: false, message: h.message };
  PROP.setProperty('STOK_SANDI', v); PROP.deleteProperty('STOK_SALAH');
  return { ok: true, ada: true };
}

/* ================= operasi ================= */
function jalan_(op, a, s) {
  switch (op) {
    case 'get_values': return bacaNilai_(a);
    case 'get_spreadsheet': {
      var f = a.fields; if (Array.isArray(f)) f = f.join(',');
      return Sheets.Spreadsheets.get(idSheet_(a.spreadsheetId), f ? { fields: f } : {});
    }
    case 'update_values': {
      var r = Sheets.Spreadsheets.Values.update({ values: a.values }, idSheet_(a.spreadsheetId), a.range, { valueInputOption: a.valueInputOption || 'USER_ENTERED' });
      ubahVersi_(a.spreadsheetId); return r;
    }
    case 'append_values': {
      var r2 = Sheets.Spreadsheets.Values.append({ values: a.values }, idSheet_(a.spreadsheetId), a.range, { valueInputOption: a.valueInputOption || 'USER_ENTERED', insertDataOption: a.insertDataOption || 'INSERT_ROWS' });
      ubahVersi_(a.spreadsheetId); return r2;
    }
    case 'update_spreadsheet': {
      var r3 = Sheets.Spreadsheets.batchUpdate({ requests: a.requests || [] }, idSheet_(a.spreadsheetId));
      ubahVersi_(a.spreadsheetId); return r3;
    }
    case 'search_files': return cariFile_(a);
    case 'db_get': return dbGet_(a.path);
    case 'db_set': return dbSet_(a.path, a.data, s, false);
    case 'db_update': return dbSet_(a.path, a.data, s, true);
    case 'db_delete': return dbHapus_(a.path);
    case 'db_list': return dbDaftar_(a.koleksi);
    case 'db_add': { var id = Utilities.getUuid().replace(/-/g, '').slice(0, 20); dbSet_(a.koleksi + '/' + id, a.data, s, false); return { id: id }; }
    case 'saya': return { peran: s.r, nama: s.n, exp: s.exp };
  }
  throw salah_('invalid_request', 'Operasi tidak dikenal: ' + op);
}

function idSheet_(id) { id = String(id || ''); if (!/^[A-Za-z0-9_-]{20,}$/.test(id)) throw salah_('tool_error', 'ID spreadsheet tidak sah'); return id; }

function bacaNilai_(a) {
  var id = idSheet_(a.spreadsheetId), cache = CacheService.getScriptCache();
  var opsi = {}; ['valueRenderOption', 'dateTimeRenderOption', 'majorDimension'].forEach(function (k) { if (a[k]) opsi[k] = a[k]; });
  var kunci = 'v:' + hash_(id + '|' + (cache.get('ver:' + id) || '0') + '|' + a.range + '|' + JSON.stringify(opsi)).slice(0, 40);
  var ada = cache.get(kunci); if (ada) return JSON.parse(ada);
  var r = Sheets.Spreadsheets.Values.get(id, a.range, opsi);
  var o = { range: r.range, majorDimension: r.majorDimension, values: r.values || [] };
  try { var t = JSON.stringify(o); if (t.length < 95000) cache.put(kunci, t, KRA.CACHE_DETIK); } catch (x) {}
  return o;
}
function ubahVersi_(id) { try { CacheService.getScriptCache().put('ver:' + id, String(Date.now()), 3600); } catch (x) {} }

function cariFile_(a) {   // halaman hanya memakai bentuk "parentId = '<folder>'"
  var m = String(a.query || '').match(/parentId\s*=\s*'([A-Za-z0-9_-]+)'/);
  if (!m) throw salah_('tool_error', 'Kueri Drive tidak didukung');
  var folder = DriveApp.getFolderById(m[1]), out = [], it;
  it = folder.getFolders(); while (it.hasNext() && out.length < 200) { var d = it.next(); if (!d.isTrashed()) out.push({ id: d.getId(), title: d.getName(), mimeType: 'application/vnd.google-apps.folder' }); }
  it = folder.getFiles(); while (it.hasNext() && out.length < 400) { var f = it.next(); if (!f.isTrashed()) out.push({ id: f.getId(), title: f.getName(), mimeType: f.getMimeType() }); }
  return { files: out };
}

/* ================= database aplikasi (tab DB di spreadsheet DB_ID) =================
   Satu baris per dokumen: A PATH, B DIUBAH, C OLEH, D.. isi JSON dipotong per 45.000 karakter. */
var DB_TAB = 'DB', DB_KOLOM = 26, DB_POTONG = 45000;
function dbId_() { var id = PROP.getProperty('DB_ID'); if (!id) throw salah_('capability_disabled', 'DB belum dipasang: jalankan pasang() sekali'); return id; }
function kolom_(n) { var s = ''; while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; }
function dbSemua_() {
  if (dbMemo_) return dbMemo_;
  var r = Sheets.Spreadsheets.Values.get(dbId_(), DB_TAB + '!A2:' + kolom_(DB_KOLOM), { valueRenderOption: 'UNFORMATTED_VALUE' });
  var peta = {}; (r.values || []).forEach(function (b, i) { if (b[0]) peta[String(b[0])] = { baris: i + 2, json: b.slice(3).join('') }; });
  dbMemo_ = { peta: peta, jumlah: (r.values || []).length };
  return dbMemo_;
}
function cekPath_(p) { p = String(p || ''); if (!/^[A-Za-z0-9_\-]+(\/[A-Za-z0-9_\-.]+)+$/.test(p) || p.length > 200) throw salah_('invalid_request', 'Path data tidak sah'); return p; }
function dbGet_(path) {
  path = cekPath_(path); var d = dbSemua_().peta[path];
  if (!d) return { exists: false, id: path.split('/').pop() };
  return { exists: true, id: path.split('/').pop(), data: JSON.parse(d.json || 'null') };
}
function dbDaftar_(kol) {
  kol = String(kol || ''); var p = dbSemua_().peta, out = [];
  Object.keys(p).forEach(function (k) { var i = k.indexOf('/'); if (k.slice(0, i) === kol && k.indexOf('/', i + 1) < 0) out.push({ id: k.slice(i + 1), data: JSON.parse(p[k].json || 'null') }); });
  return out;
}
function dbTulisBaris_(path, json, oleh) {
  var sel = [path, new Date().toISOString(), oleh], i;
  for (i = 0; i < json.length; i += DB_POTONG) sel.push(json.slice(i, i + DB_POTONG));
  if (sel.length > DB_KOLOM) throw salah_('prompt_too_large', 'Data terlalu besar untuk disimpan');
  while (sel.length < DB_KOLOM) sel.push('');
  var d = dbSemua_().peta[path];
  if (d) Sheets.Spreadsheets.Values.update({ values: [sel] }, dbId_(), DB_TAB + '!A' + d.baris + ':' + kolom_(DB_KOLOM) + d.baris, { valueInputOption: 'RAW' });
  else Sheets.Spreadsheets.Values.append({ values: [sel] }, dbId_(), DB_TAB + '!A1', { valueInputOption: 'RAW', insertDataOption: 'INSERT_ROWS' });
}
function dbSet_(path, data, s, gabung) {
  path = cekPath_(path);
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    dbMemo_ = null;
    var lama = dbSemua_().peta[path], isi = data;
    if (gabung) {
      if (!lama) throw salah_('tool_error', 'Dokumen tidak ada: ' + path);
      isi = JSON.parse(lama.json || '{}') || {}; Object.keys(data || {}).forEach(function (k) { isi[k] = data[k]; });
    }
    dbTulisBaris_(path, JSON.stringify(isi === undefined ? null : isi), s ? s.r : '');
    dbMemo_ = null; return { ok: true };
  } finally { lock.releaseLock(); }
}
function dbHapus_(path) {
  path = cekPath_(path);
  var lock = LockService.getScriptLock(); lock.waitLock(25000);
  try {
    dbMemo_ = null; var d = dbSemua_().peta[path];
    if (d) { var kosong = []; for (var i = 0; i < DB_KOLOM; i++) kosong.push(''); Sheets.Spreadsheets.Values.update({ values: [kosong] }, dbId_(), DB_TAB + '!A' + d.baris + ':' + kolom_(DB_KOLOM) + d.baris, { valueInputOption: 'RAW' }); }
    dbMemo_ = null; return { ok: true };
  } finally { lock.releaseLock(); }
}

/* ================= Tanya asisten: Gemini & Groq (gratis), bergantian bila satu kena limit ================= */
var AI_P = {
  GEMINI: { kunci: 'GEMINI_API_KEY', model: 'GEMINI_MODEL', cadangan: ['gemini-flash-lite-latest', 'gemini-2.5-flash-lite', 'gemini-flash-latest'] },
  GROQ: { kunci: 'GROQ_API_KEY', model: 'GROQ_MODEL', cadangan: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'] }
};
var AI_ATUR = ['ADMIN', 'MANAGER', 'GILANG'];
function aiUrutan_() {
  var u = String(PROP.getProperty('AI_URUTAN') || 'GROQ,GEMINI').toUpperCase().split(',').map(function (x) { return x.trim(); }).filter(function (x) { return AI_P[x]; });
  Object.keys(AI_P).forEach(function (k) { if (u.indexOf(k) < 0) u.push(k); });
  return u;
}
function aiAda_() { return Object.keys(AI_P).some(function (k) { return !!PROP.getProperty(AI_P[k].kunci); }); }
function aiModel_(k) { return PROP.getProperty(AI_P[k].model) || AI_P[k].cadangan[0]; }
function aiBawaanV13_() {   // sekali saja: Groq jadi nomor 1 (paling cepat), Gemini pakai Flash Lite
  try {
    if (PROP.getProperty('AI_BAWAAN_V13')) return;
    PROP.setProperty('AI_URUTAN', 'GROQ,GEMINI');
    var gm = PROP.getProperty('GEMINI_MODEL'); if (gm && !/lite/i.test(gm)) PROP.deleteProperty('GEMINI_MODEL');
    PROP.setProperty('AI_BAWAAN_V13', '1');
  } catch (x) {}
}
function kunciAwalPindah_() {   // Kunci.js (dibuat .bat dari api-keys.ini) → Script Properties, sekali saja
  try {
    if (typeof KUNCI_AWAL_ !== 'function') return;
    var k = KUNCI_AWAL_() || {}, tanda = String(k.TANDA || '');
    if (!tanda || PROP.getProperty('KUNCI_AWAL_TANDA') === tanda) return;
    ['GEMINI_API_KEY', 'GROQ_API_KEY'].forEach(function (n) { if (k[n]) PROP.setProperty(n, String(k[n]).trim()); });
    if (k.AI_URUTAN) PROP.setProperty('AI_URUTAN', String(k.AI_URUTAN));
    PROP.setProperty('KUNCI_AWAL_TANDA', tanda);
  } catch (x) {}
  finally { aiBawaanV13_(); }
}
function aiInfo_(s) {
  kunciAwalPindah_();
  var boleh = AI_ATUR.indexOf(s.r) >= 0, ada = {}, ekor = {}, model = {};
  Object.keys(AI_P).forEach(function (k) { var v = PROP.getProperty(AI_P[k].kunci) || ''; ada[k] = !!v; ekor[k] = boleh && v ? '••••' + v.slice(-4) : ''; model[k] = aiModel_(k); });
  var akhir = null; try { akhir = JSON.parse(PROP.getProperty('AI_TERAKHIR') || 'null'); } catch (x) {}
  return { ok: true, urutan: aiUrutan_(), ada: ada, ekor: ekor, model: model, terakhir: akhir, boleh: boleh };
}
function aiAtur_(req, s) {
  if (AI_ATUR.indexOf(s.r) < 0) return { ok: false, message: 'Hanya admin, manager, atau Gilang yang boleh mengubah pengaturan AI.' };
  if (Array.isArray(req.urutan)) PROP.setProperty('AI_URUTAN', req.urutan.filter(function (k) { return AI_P[k]; }).join(','));
  var kunci = req.kunci || {};
  Object.keys(kunci).forEach(function (k) { var v = String(kunci[k] || '').trim(); if (AI_P[k] && v.length >= 20 && v.length < 300 && !/\s/.test(v)) PROP.setProperty(AI_P[k].kunci, v); });
  var model = req.model || {};
  Object.keys(model).forEach(function (k) { var v = String(model[k] || '').trim(); if (AI_P[k] && /^[A-Za-z0-9._\/:-]{3,80}$/.test(v)) PROP.setProperty(AI_P[k].model, v); });
  return aiInfo_(s);
}
function aiTes_(req, s) {
  var k = String(req.penyedia || '').toUpperCase(); if (!AI_P[k]) return { ok: false, message: 'Penyedia tidak dikenal' };
  if (!PROP.getProperty(AI_P[k].kunci)) return { ok: false, message: 'Kunci belum diisi' };
  var t0 = Date.now(), r = aiPanggil_(k, { messages: [{ role: 'user', content: 'Balas satu kata: OK' }], max_tokens: 2048 });   // model berpikir (gpt-oss, gemini flash) butuh ruang token untuk berpikir dulu
  return r.ok ? { ok: true, ms: Date.now() - t0, model: r.model } : { ok: false, message: r.message };
}
function ai_(req, s) {
  kunciAwalPindah_();
  if (!aiAda_()) return { ok: false, code: 'sampling_disabled', message: 'Asisten AI belum diaktifkan: isi kunci Gemini atau Groq di Pengaturan › Tanya Asisten.' };
  var cache = CacheService.getScriptCache(), ck = 'ai:' + s.r, n = +(cache.get(ck) || 0);
  if (n >= KRA.AI_PER_JAM) return { ok: false, code: 'rate_limited', message: 'Batas pertanyaan AI per jam tercapai.' };
  cache.put(ck, String(n + 1), 3600);
  var pesan = [], pertama = true;
  var urut = aiUrutan_().filter(function (k) { return PROP.getProperty(AI_P[k].kunci) && !cache.get('aiistirahat:' + k); });
  var lanjut = String(req.penyedia || '').toUpperCase(); if (AI_P[lanjut] && urut.indexOf(lanjut) > 0) { urut.splice(urut.indexOf(lanjut), 1); urut.unshift(lanjut); }   // lanjutan percakapan alat: tetap di penyedia yang sama
  if (!urut.length) urut = aiUrutan_().filter(function (k) { return PROP.getProperty(AI_P[k].kunci); });
  for (var i = 0; i < urut.length; i++) {
    var k = urut[i], r = aiPanggil_(k, req);
    if (r.ok) {
      r.hasil.penyedia = k; r.hasil.cadangan = !pertama;
      try { PROP.setProperty('AI_TERAKHIR', JSON.stringify({ penyedia: k, waktu: Utilities.formatDate(new Date(), 'Asia/Jakarta', 'd MMM HH:mm') })); } catch (x) {}
      return { ok: true, hasil: r.hasil };
    }
    pesan.push(k + ': ' + r.message); pertama = false;
    if (r.limit) cache.put('aiistirahat:' + k, '1', 60);   // penyedia penuh: istirahat 1 menit, pakai yang lain
  }
  return { ok: false, code: 'rate_limited', message: 'Semua penyedia AI sedang tidak bisa dipakai. ' + pesan.join(' · ') };
}
/* ---- format pesan halaman (gaya Anthropic: blok text / tool_use / tool_result) → penyedia ---- */
function aiTeks_(c) { if (typeof c === 'string') return c; return (c || []).filter(function (b) { return b.type === 'text'; }).map(function (b) { return b.text; }).join('\n'); }
function aiSkema_(sk) {   // skema JSON alat → bentuk yang diterima Gemini
  if (!sk || typeof sk !== 'object') return { type: 'OBJECT', properties: {} };
  var o = {}; if (sk.type) o.type = String(Array.isArray(sk.type) ? sk.type[0] : sk.type).toUpperCase();
  if (sk.description) o.description = String(sk.description);
  if (sk.enum) o.enum = sk.enum.map(String);
  if (sk.properties) { o.properties = {}; Object.keys(sk.properties).forEach(function (p) { o.properties[p] = aiSkema_(sk.properties[p]); }); }
  if (sk.items) o.items = aiSkema_(sk.items);
  if (sk.required && sk.required.length) o.required = sk.required;
  if (o.type === 'OBJECT' && !o.properties) o.properties = {};
  return o;
}
function aiPanggil_(k, req) {
  var kunci = PROP.getProperty(AI_P[k].kunci), daftar = [aiModel_(k)].concat(AI_P[k].cadangan.filter(function (m) { return m !== aiModel_(k); })), akhir = null;
  for (var i = 0; i < daftar.length; i++) {
    var r = k === 'GEMINI' ? aiGemini_(kunci, daftar[i], req) : aiGroq_(kunci, daftar[i], req);
    if (r.ok || !r.modelHilang) return r;
    akhir = r;
  }
  return akhir || { ok: false, message: 'model tidak tersedia' };
}
function aiHttp_(url, opsi) {
  try { var r = UrlFetchApp.fetch(url, opsi), t = r.getContentText(), j = {}; try { j = JSON.parse(t); } catch (x) {} return { kode: r.getResponseCode(), json: j, teks: t }; }
  catch (x) { return { kode: 0, json: {}, teks: String(x) }; }
}
function aiGagal_(nama, h) {
  var e = h.json && h.json.error, pesan = (e && (e.message || e.status)) || ('HTTP ' + h.kode);
  return { ok: false, message: nama + ' ' + String(pesan).slice(0, 160), limit: h.kode === 429 || h.kode === 503 || h.kode === 529 || h.kode === 0 || h.kode >= 500, modelHilang: h.kode === 404 || /model.*(not found|decommission|does not exist|not supported)/i.test(String(pesan)) };
}
function aiGemini_(kunci, model, req) {
  var nama = {}, isi = [];
  (req.messages || []).forEach(function (m) {
    var parts = [];
    if (typeof m.content === 'string') parts.push({ text: m.content });
    else (m.content || []).forEach(function (b) {
      if (b.type === 'text' && b.text) parts.push({ text: b.text });
      else if (b.type === 'tool_use') {
        if (b.sig) { nama[b.id] = { n: b.name }; parts.push({ functionCall: { name: b.name, args: b.input || {} }, thoughtSignature: b.sig }); }
        else { nama[b.id] = { n: b.name, teks: true }; parts.push({ text: '[memanggil alat ' + b.name + ' ' + JSON.stringify(b.input || {}) + ']' }); }   // dari penyedia lain: tanpa tanda tangan Gemini
      }
      else if (b.type === 'tool_result') {
        var nm = nama[b.tool_use_id] || { n: 'alat', teks: true }, hs = typeof b.content === 'string' ? b.content : JSON.stringify(b.content);
        if (nm.teks) parts.push({ text: '[hasil alat ' + nm.n + ']\n' + hs }); else parts.push({ functionResponse: { name: nm.n, response: { hasil: hs } } });
      }
    });
    if (parts.length) isi.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: parts });
  });
  var body = { contents: isi, generationConfig: { maxOutputTokens: Math.max(1024, Math.min(+req.max_tokens || 3000, 8000)) } };
  if (req.system) body.systemInstruction = { parts: [{ text: String(req.system) }] };
  if (req.tools && req.tools.length) body.tools = [{ functionDeclarations: req.tools.map(function (t) { return { name: t.name, description: t.description || '', parameters: aiSkema_(t.input_schema) }; }) }];
  var h = aiHttp_('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: { 'x-goog-api-key': kunci }, payload: JSON.stringify(body) });
  if (h.kode < 200 || h.kode >= 300) return aiGagal_('Gemini', h);
  var c = (h.json.candidates || [])[0] || {}, out = [], n = 0;
  ((c.content || {}).parts || []).forEach(function (p) {
    if (p.text && !p.thought) out.push({ type: 'text', text: p.text });
    else if (p.functionCall) { var tu = { type: 'tool_use', id: 'g' + Date.now() + (n++), name: p.functionCall.name, input: p.functionCall.args || {} }; if (p.thoughtSignature) tu.sig = p.thoughtSignature; out.push(tu); }
  });
  if (!out.length) return { ok: false, message: 'Gemini menjawab kosong' + (c.finishReason ? ' (' + c.finishReason + ')' : '') + (h.json.promptFeedback && h.json.promptFeedback.blockReason ? ' diblokir: ' + h.json.promptFeedback.blockReason : ''), limit: false };
  var pakai = out.some(function (b) { return b.type === 'tool_use'; });
  return { ok: true, model: model, hasil: { content: out, model: model, stop_reason: pakai ? 'tool_use' : c.finishReason === 'MAX_TOKENS' ? 'max_tokens' : 'end_turn' } };
}
function aiGroq_(kunci, model, req) {
  var msgs = [];
  if (req.system) msgs.push({ role: 'system', content: String(req.system) });
  (req.messages || []).forEach(function (m) {
    if (typeof m.content === 'string') { msgs.push({ role: m.role, content: m.content }); return; }
    var bl = m.content || [], teks = aiTeks_(bl);
    if (m.role === 'assistant') {
      var tc = bl.filter(function (b) { return b.type === 'tool_use'; }).map(function (b) { return { id: b.id, type: 'function', 'function': { name: b.name, arguments: JSON.stringify(b.input || {}) } }; });
      var o = { role: 'assistant', content: teks || '' }; if (tc.length) o.tool_calls = tc; msgs.push(o);
    } else {
      bl.filter(function (b) { return b.type === 'tool_result'; }).forEach(function (b) { msgs.push({ role: 'tool', tool_call_id: b.tool_use_id, content: typeof b.content === 'string' ? b.content : JSON.stringify(b.content) }); });
      if (teks) msgs.push({ role: 'user', content: teks });
    }
  });
  var body = { model: model, messages: msgs, max_completion_tokens: Math.max(1024, Math.min(+req.max_tokens || 3000, 8000)) };
  if (/gpt-oss/i.test(model)) { body.reasoning_effort = 'low'; body.include_reasoning = false; }   // penalaran ikut memakan jatah token; tanpa ini jawaban bisa kosong
  if (req.tools && req.tools.length) body.tools = req.tools.map(function (t) { return { type: 'function', 'function': { name: t.name, description: t.description || '', parameters: t.input_schema || { type: 'object', properties: {} } } }; });
  var h = aiHttp_('https://api.groq.com/openai/v1/chat/completions', { method: 'post', contentType: 'application/json', muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + kunci }, payload: JSON.stringify(body) });
  if (h.kode < 200 || h.kode >= 300) return aiGagal_('Groq', h);
  var ch = (h.json.choices || [])[0] || {}, msg = ch.message || {}, out = [];
  if (msg.content) out.push({ type: 'text', text: String(msg.content) });
  (msg.tool_calls || []).forEach(function (t) { var a = {}; try { a = JSON.parse((t['function'] || {}).arguments || '{}'); } catch (x) {} out.push({ type: 'tool_use', id: t.id, name: (t['function'] || {}).name, input: a }); });
  if (!out.length) return { ok: false, message: 'Groq menjawab kosong' + (ch.finish_reason ? ' (' + ch.finish_reason + ')' : ''), limit: false };
  return { ok: true, model: model, hasil: { content: out, model: model, stop_reason: (msg.tool_calls || []).length ? 'tool_use' : ch.finish_reason === 'length' ? 'max_tokens' : 'end_turn' } };
}

/* ================= pasang (jalankan sekali dari editor) ================= */
function pasang() {
  var log = [];
  kodeSiap_();
  var siap = KRA.PERAN.filter(function (p) { return PROP.getProperty('HASH_' + p); });
  log.push('Kode akses tersimpan (hash): ' + (siap.join(', ') || 'BELUM ADA') + (siap.length < KRA.PERAN.length ? '  ← isi KODE_<PERAN> di Script Properties lalu jalankan pasang() lagi' : ''));
  if (!PROP.getProperty('DB_ID')) {
    var ss = SpreadsheetApp.create('KRA Dashboard DB');
    ss.getSheets()[0].setName(DB_TAB).getRange(1, 1, 1, 4).setValues([['PATH', 'DIUBAH', 'OLEH', 'JSON (bersambung ke kanan)']]);
    PROP.setProperty('DB_ID', ss.getId());
    log.push('Spreadsheet DB dibuat: ' + ss.getUrl());
  } else log.push('DB_ID sudah ada: https://docs.google.com/spreadsheets/d/' + PROP.getProperty('DB_ID'));
  try { Sheets.Spreadsheets.Values.get(PROP.getProperty('DB_ID'), DB_TAB + '!A1:A1'); log.push('Layanan Google Sheets API: OK'); }
  catch (x) { log.push('Layanan Google Sheets API BELUM aktif: Services (+) › Google Sheets API › Add. ' + x); }
  try { Sheets.Spreadsheets.Values.get('1WTE8yyHp5K6zziWC5sBBCyXXj8pSJXKrxEV9W_GAaGI', "'_SID_INFO'!A1:B2"); log.push('Akses sheet SID: OK'); }
  catch (x) { log.push('Akses sheet SID GAGAL (akun ini perlu akses Editor): ' + x); }
  kunciAwalPindah_();
  log.push('Tanya asisten: Gemini ' + (PROP.getProperty('GEMINI_API_KEY') ? 'ada' : 'belum') + ', Groq ' + (PROP.getProperty('GROQ_API_KEY') ? 'ada' : 'belum') + ' · urutan ' + aiUrutan_().join(' → '));
  bersihSesi_();
  Logger.log(log.join('\n'));
  return log.join('\n');
}

/** Keluarkan semua perangkat (mis. setelah kode akses diganti). */
function keluarkanSemua() {
  var semua = PROP.getProperties(), n = 0;
  Object.keys(semua).forEach(function (k) { if (k.indexOf('S_') === 0) { PROP.deleteProperty(k); n++; } });
  Logger.log(n + ' sesi dihapus');
}
