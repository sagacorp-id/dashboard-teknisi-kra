/**
 * KRA Dashboard API — server untuk "AI Asisten Teknisi Karanganyar" versi standalone (GitHub Pages).
 * Halaman memanggil web app ini (doPost) untuk: masuk dengan kode akses, baca/tulis Google Sheets,
 * cari file di Drive, simpan data aplikasi (pengganti database artifact), dan Tanya asisten (API Claude).
 *
 * Rahasia TIDAK ditulis di kode ini. Semua di Project Settings › Script Properties:
 *   KODE_ADMIN, KODE_MANAGER, KODE_GILANG, KODE_FUAD, KODE_RYAN  → kode akses (otomatis diubah jadi hash lalu dihapus)
 *   ANTHROPIC_API_KEY  → (opsional) kunci API Claude untuk Tanya asisten & Analisis AI
 *   DB_ID              → dibuat otomatis oleh pasang(): spreadsheet "KRA Dashboard DB"
 */
var KRA = {
  VERSI: 'API-1.0',
  PERAN: ['ADMIN', 'MANAGER', 'GILANG', 'FUAD', 'RYAN'],
  SESI_INGAT_HARI: 30,          // "Ingat di perangkat ini"
  SESI_SINGKAT_JAM: 14,         // tanpa centang Ingat
  MODEL: 'claude-sonnet-5-5',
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
    if (req.aksi === 'info') return json_({ ok: true, versi: KRA.VERSI, ai: !!PROP.getProperty('ANTHROPIC_API_KEY') });
    var s = sesi_(req.token);
    if (!s) return json_({ ok: false, code: 'sesi_habis', message: 'Sesi berakhir, silakan masuk lagi.' });
    if (req.aksi === 'keluar') { PROP.deleteProperty('S_' + req.token); return json_({ ok: true }); }
    if (req.aksi === 'ai') return json_(ai_(req, s));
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
  return { ok: true, token: token, peran: peran, nama: peran, exp: exp, ai: !!PROP.getProperty('ANTHROPIC_API_KEY') };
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

/* ================= Tanya asisten (API Claude) ================= */
function ai_(req, s) {
  var kunci = PROP.getProperty('ANTHROPIC_API_KEY');
  if (!kunci) return { ok: false, code: 'sampling_disabled', message: 'Asisten AI belum diaktifkan (ANTHROPIC_API_KEY kosong di Script Properties).' };
  var cache = CacheService.getScriptCache(), ck = 'ai:' + s.r, n = +(cache.get(ck) || 0);
  if (n >= KRA.AI_PER_JAM) return { ok: false, code: 'rate_limited', message: 'Batas pertanyaan AI per jam tercapai.' };
  cache.put(ck, String(n + 1), 3600);
  var body = { model: String(req.model || PROP.getProperty('AI_MODEL') || KRA.MODEL), max_tokens: Math.min(+req.max_tokens || 3000, 8000), messages: req.messages || [] };
  if (req.system) body.system = String(req.system);
  if (req.tools && req.tools.length) body.tools = req.tools;
  var r = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { 'x-api-key': kunci, 'anthropic-version': '2023-06-01' }, payload: JSON.stringify(body)
  });
  var kode = r.getResponseCode(), isi = {};
  try { isi = JSON.parse(r.getContentText()); } catch (x) {}
  if (kode >= 200 && kode < 300) return { ok: true, hasil: isi };
  var pesan = (isi.error && isi.error.message) || ('HTTP ' + kode);
  return { ok: false, code: kode === 429 || kode === 529 ? 'rate_limited' : kode === 401 || kode === 403 ? 'sampling_disabled' : 'upstream_error', message: 'API Claude: ' + pesan };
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
  log.push('Kunci API Claude: ' + (PROP.getProperty('ANTHROPIC_API_KEY') ? 'ada' : 'belum diisi (Tanya asisten nonaktif)'));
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
