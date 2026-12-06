/*********************************************************
 *  Backend منصة Mme Maha Gafar
 *  Google Sheets (قاعدة البيانات) + Drive (ملفات الواجبات)
 *  الصقي الكود ده كله في Apps Script (Code.gs) داخل الشيت
 *********************************************************/

const SHEETS = {
  Students:    ['phone', 'name', 'age', 'grade', 'status', 'pwSalt', 'pwHash', 'joined'],
  Lessons:     ['id', 'title', 'grade', 'kind', 'link', 'schedule', 'date'],
  Homework:    ['id', 'title', 'grade', 'link', 'date'],
  Quiz:        ['id', 'title', 'grade', 'link', 'date'],
  WhatsApp:    ['grade', 'link'],
  Submissions: ['phone', 'homeworkId', 'homeworkTitle', 'fileName', 'fileId', 'date', 'viewed']
};
const GRADES = ['G1','G2','G3','G4','G5','G6','PR1','PR2','PR3','S1','S2','S3','COURSES'];
const COLLECTIONS = { lessons: 'Lessons', homework: 'Homework', quiz: 'Quiz' };
const STATUSES = ['approved', 'pending', 'rejected'];
const NO_LOCK = ['studentLogin', 'teacherLogin', 'studentData', 'teacherData', 'getMySubmissionFile'];
const SESSION_HOURS = 12;
const MAX_FILE_BYTES = 5 * 1024 * 1024; // 5MB
const HASH_ROUNDS = 500;
const EXT_MIME = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }; // الواجبات: PDF أو صورة

/* ============ إعداد أولي (بتتشغّل مرة واحدة من المحرر) ============ */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SHEETS).forEach(function (name) {
    const s = ss.getSheetByName(name) || ss.insertSheet(name);
    const h = SHEETS[name];
    s.getRange(1, 1, 1, h.length).setValues([h]).setFontWeight('bold');
    s.getRange(1, 1, s.getMaxRows(), h.length).setNumberFormat('@'); // نص عادي: يحافظ على الصفر في أول رقم الهاتف
    s.setFrozenRows(1);
  });
  const def = ss.getSheetByName('Sheet1') || ss.getSheetByName('ورقة1');
  if (def && ss.getSheets().length > 1) ss.deleteSheet(def);

  const p = PropertiesService.getScriptProperties();
  if (!p.getProperty('SECRET')) p.setProperty('SECRET', Utilities.getUuid() + Utilities.getUuid());
  if (!p.getProperty('FOLDER_ID')) {
    p.setProperty('FOLDER_ID', DriveApp.createFolder('Maha - Homework Submissions').getId());
  }
  Logger.log('✅ تم الإعداد. دلوقتي ضيفي TEACHER_PASSWORD من Project Settings > Script properties');
}

/* ============ نقطة الدخول ============ */
function doGet() {
  return ContentService.createTextOutput('OK');
}

function doPost(e) {
  let out;
  try {
    const req = JSON.parse(e.postData.contents);
    if (NO_LOCK.indexOf(req.action) >= 0) {
      out = { ok: true, data: route_(req) };            // قراءة فقط: مفيش داعي نستنى القفل
    } else {
      const lock = LockService.getScriptLock();          // الكتابة بالدور عشان مفيش بيانات تتداخل
      lock.waitLock(20000);
      try { out = { ok: true, data: route_(req) }; }
      finally { lock.releaseLock(); }
    }
  } catch (err) {
    out = { ok: false, error: String(err && err.message ? err.message : err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}

function route_(r) {
  switch (r.action) {
    case 'signup':       return signup_(r);
    case 'studentLogin': return studentLogin_(r);
    case 'teacherLogin': return teacherLogin_(r);
  }
  const sess = verify_(r.token);
  if (!sess) throw new Error('AUTH');
  if (sess.role === 'student') return studentRoute_(sess, r);
  if (sess.role === 'teacher') return teacherRoute_(r);
  throw new Error('AUTH');
}

/* ============ أدوات الشيت ============ */
function sh_(name) { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(name); }

function readAll_(name) {
  const s0 = sh_(name), want = SHEETS[name];
  let v = s0.getDataRange().getValues();
  let h = v.shift();
  if (want.some(function (k) { return h.indexOf(k) < 0; })) {   // شيت قديم: نضيف الأعمدة الناقصة في الهيدر
    s0.getRange(1, 1, 1, want.length).setValues([want]).setFontWeight('bold');
    h = want.slice();
  }
  return v.filter(function (r) { return r[0] !== '' && r[0] !== null; }).map(function (r) {
    const o = {};
    h.forEach(function (k, i) { o[k] = r[i] === undefined || r[i] === null ? '' : String(r[i]); });
    if (o.phone) o.phone = normPhone_(o.phone); // الشيت ممكن يشيل الصفر الأولاني، فبنوحّد الرقم
    return o;
  });
}

function writeAll_(name, rows) {
  const s = sh_(name), h = SHEETS[name];
  const last = s.getLastRow();
  if (last > 1) s.getRange(2, 1, last - 1, h.length).clearContent();
  if (rows.length && s.getMaxRows() < rows.length + 1) {
    s.insertRowsAfter(s.getMaxRows(), rows.length + 1 - s.getMaxRows());
  }
  if (rows.length) {
    s.getRange(2, 1, rows.length, h.length).setNumberFormat('@'); // نص عادي
    s.getRange(2, 1, rows.length, h.length).setValues(rows.map(function (o) {
      return h.map(function (k) { return o[k] === undefined || o[k] === null ? '' : String(o[k]); });
    }));
  }
}

function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }

/* ============ التوكن (جلسة موقّعة) ============ */
function sign_(payload) {
  const body = Utilities.base64EncodeWebSafe(JSON.stringify(payload));
  const sig = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, prop_('SECRET')));
  return body + '.' + sig;
}

function verify_(token) {
  if (!token || String(token).indexOf('.') < 0) return null;
  const parts = String(token).split('.');
  const expected = Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(parts[0], prop_('SECRET')));
  if (!safeEq_(parts[1], expected)) return null;
  try {
    const p = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString());
    return p.exp > Date.now() ? p : null;
  } catch (e) { return null; }
}

function newToken_(role, phone) {
  return sign_({ role: role, phone: phone || '', exp: Date.now() + SESSION_HOURS * 3600 * 1000 });
}

function safeEq_(a, b) {
  a = String(a); b = String(b);
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/* ============ كلمات المرور + حماية من التخمين ============ */
function randSalt_() { return Utilities.getUuid().replace(/-/g, ''); }

function hashPw_(pw, salt) {
  // كل المدخلات بايتات (Byte[]) عشان نوع الدالة يكون ثابت في Apps Script
  const key = Utilities.newBlob(String(salt)).getBytes();
  let h = Utilities.computeHmacSha256Signature(Utilities.newBlob(String(pw)).getBytes(), key);
  for (let i = 1; i < HASH_ROUNDS; i++) h = Utilities.computeHmacSha256Signature(h, key);
  return h.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function tooMany_(key) { return Number(CacheService.getScriptCache().get('fail_' + key) || 0) >= 5; }
function addFail_(key) {
  const c = CacheService.getScriptCache();
  c.put('fail_' + key, String(Number(c.get('fail_' + key) || 0) + 1), 900); // 15 دقيقة
}
function clearFail_(key) { CacheService.getScriptCache().remove('fail_' + key); }

function normPhone_(v) {
  // \u0646\u0641\u0633 \u0645\u0646\u0637\u0642 \u0627\u0644\u0635\u0641\u062D\u0627\u062A: \u0623\u0631\u0642\u0627\u0645 \u0639\u0631\u0628\u064A\u0629 -> \u0625\u0646\u062C\u0644\u064A\u0632\u064A\u0629\u060C \u0648\u0645\u0635\u0631\u064A \u0628\u0643\u0648\u062F \u0627\u0644\u062F\u0648\u0644\u0629 -> 01xxxxxxxxx
  let p = String(v == null ? '' : v)
    .replace(/[\u0660-\u0669]/g, function (d) { return String(d.charCodeAt(0) - 0x0660); })
    .replace(/[\u06F0-\u06F9]/g, function (d) { return String(d.charCodeAt(0) - 0x06F0); })
    .replace(/\D/g, '');
  const m = p.match(/^(?:00)?20(1[0125]\d{8})$/);
  if (m) p = '0' + m[1];
  else if (/^1[0125]\d{8}$/.test(p)) p = '0' + p;
  else if (p.indexOf('00') === 0) p = p.slice(2);
  return p;
}

function pub_(s) {
  return { name: s.name, phone: s.phone, age: s.age, grade: s.grade, gradeShort: s.grade, status: s.status, joined: s.joined };
}

/* ============ التسجيل والدخول ============ */
function signup_(r) {
  const name = String(r.name || '').trim().replace(/\s+/g, ' ');
  const phone = normPhone_(r.phone);
  const age = parseInt(r.age, 10);
  const grade = String(r.grade || '');
  const pw = String(r.password || '');
  if (name.split(' ').length < 2 || /\d/.test(name) || name.length > 80) throw new Error('اكتبي الاسم بالكامل (كلمتين على الأقل، من غير أرقام)');
  if (!/^\d{7,15}$/.test(phone)) throw new Error('رقم الهاتف غير صحيح');
  if (isNaN(age) || age < 3 || age > 80) throw new Error('العمر غير صحيح');
  if (GRADES.indexOf(grade) < 0) throw new Error('المرحلة غير صحيحة');
  if (pw.length < 6 || pw.length > 100) throw new Error('كلمة المرور لازم تكون 6 أحرف على الأقل');

  const students = readAll_('Students');
  if (students.some(function (s) { return s.phone === phone; })) throw new Error('هذا الرقم مسجل بالفعل، يرجى تسجيل الدخول');

  const salt = randSalt_();
  const st = sh_('Students');
  const row = st.getLastRow() + 1;
  const rng = st.getRange(row, 1, 1, SHEETS.Students.length);
  rng.setNumberFormat('@'); // نص عادي: يحافظ على الصفر في أول رقم الهاتف
  rng.setValues([[phone, name, String(age), grade, 'pending', salt, hashPw_(pw, salt), new Date().toISOString()]]);
  return { status: 'pending' };
}

function studentLogin_(r) {
  const phone = normPhone_(r.phone);
  if (tooMany_(phone)) throw new Error('محاولات كتير غلط، جرّبي بعد 15 دقيقة');
  const s = readAll_('Students').find(function (x) { return x.phone === phone; });
  const okPw = s && safeEq_(hashPw_(r.password || '', s.pwSalt), s.pwHash);
  if (!okPw) { addFail_(phone); throw new Error('رقم الهاتف أو كلمة المرور غير صحيحة'); }
  clearFail_(phone);
  if (s.status !== 'approved') return { status: s.status };
  return { status: 'approved', token: newToken_('student', phone), student: pub_(s) };
}

function teacherLogin_(r) {
  if (tooMany_('teacher')) throw new Error('محاولات كتير غلط، جرّبي بعد 15 دقيقة');
  const real = String(prop_('TEACHER_PASSWORD') || '').trim();
  if (!real) throw new Error('لم يتم ضبط كلمة مرور المعلمة في Script properties');
  if (!safeEq_(String(r.password || '').trim(), real)) { addFail_('teacher'); throw new Error('كلمة المرور غير صحيحة'); }
  clearFail_('teacher');
  return { token: newToken_('teacher') };
}

/* ============ الطالب ============ */
function studentRoute_(sess, r) {
  const me = readAll_('Students').find(function (x) { return x.phone === normPhone_(sess.phone); });
  if (!me || me.status !== 'approved') throw new Error('AUTH');
  switch (r.action) {
    case 'studentData':          return studentData_(me);
    case 'submitHomework':       return submitHomework_(me, r);
    case 'deleteSubmission':     return deleteSubmission_(me, r);
    case 'getMySubmissionFile':  return getMySubmissionFile_(me, r);
  }
  throw new Error('إجراء غير معروف');
}

function studentData_(me) {
  const g = me.grade;
  const byGrade = function (n) { return readAll_(n).filter(function (x) { return x.grade === g; }); };
  const wa = readAll_('WhatsApp').find(function (x) { return x.grade === g; });
  const mine = readAll_('Submissions').filter(function (x) { return x.phone === me.phone; }).map(function (x) {
    return { homeworkId: x.homeworkId, homeworkTitle: x.homeworkTitle, fileName: x.fileName, date: x.date, viewed: x.viewed === '1' };
  });
  return {
    student: pub_(me),
    lessons: byGrade('Lessons'),
    homework: byGrade('Homework'),
    quiz: byGrade('Quiz'),
    whatsapp: wa ? wa.link : '',
    submissions: mine
  };
}

function trashFile_(id) {
  try { if (id) DriveApp.getFileById(id).setTrashed(true); } catch (e) {}
}

function isPdfBytes_(b) {
  return b && b.length > 4 && b[0] === 37 && b[1] === 80 && b[2] === 68 && b[3] === 70; // %PDF
}

function isImageBytes_(b, ext) {
  if (!b || b.length < 12) return false;
  if (ext === 'jpg' || ext === 'jpeg') return b[0] === 255 && b[1] === 216 && b[2] === 255;                       // JPEG
  if (ext === 'png') return b[0] === 137 && b[1] === 80 && b[2] === 78 && b[3] === 71;                         // PNG
  if (ext === 'webp') return b[0] === 82 && b[1] === 73 && b[2] === 70 && b[3] === 70 && b[8] === 87 && b[9] === 69 && b[10] === 66 && b[11] === 80; // RIFF....WEBP
  return false;
}

function cleanName_(t) { return String(t || '').replace(/[\\\/:*?"<>|\n\r]/g, ' ').replace(/\s+/g, ' ').trim(); }

/* كل طالب له تسليم واحد بس (لتوفير المساحة): أي تسليم جديد بيمسح تسليمه القديم من Drive والشيت.
   بس مينفعش يرفع الجديد قبل ما المعلمة تشوف القديم (viewed = '1') */
function submitHomework_(me, r) {
  const ext = String(r.fileName || '').split('.').pop().toLowerCase();
  if (!EXT_MIME[ext]) throw new Error('مسموح برفع PDF أو صورة (JPG / PNG) فقط');
  const bytes = Utilities.base64Decode(String(r.base64 || ''));
  if (!bytes.length || bytes.length > MAX_FILE_BYTES) throw new Error('حجم الملف غير مناسب (الحد الأقصى 5 ميجا)');
  const valid = ext === 'pdf' ? isPdfBytes_(bytes) : isImageBytes_(bytes, ext);
  if (!valid) throw new Error('الملف مش PDF أو صورة صحيحة');
  const hw = readAll_('Homework').find(function (h) { return h.id === String(r.homeworkId) && h.grade === me.grade; });
  if (!hw) throw new Error('الواجب غير موجود');

  const subs = readAll_('Submissions');
  const olds = subs.filter(function (x) { return x.phone === me.phone; });
  // نفس الواجب: الطالب يقدر يستبدله في أي وقت. واجب جديد: لازم المعلمة تكون شافت القديم الأول
  if (olds.some(function (x) { return x.homeworkId !== hw.id && x.viewed !== '1'; })) {
    throw new Error('الميس لسه ماشافتش واجبك القديم، استني لما تشوفه وبعدها ارفع الجديد');
  }

  // اسم الملف بيتسجّل باسم الطالب + عنوان الواجب
  const shownName = (cleanName_(me.name) + ' - ' + cleanName_(hw.title)).slice(0, 110) + '.' + ext;
  const file = DriveApp.getFolderById(prop_('FOLDER_ID'))
    .createFile(Utilities.newBlob(bytes, EXT_MIME[ext], shownName.replace(/\.[a-z]+$/, '') + ' (' + me.phone + ').' + ext));

  olds.forEach(function (x) { trashFile_(x.fileId); });          // مسح ملفه القديم من Drive
  const rest = subs.filter(function (x) { return x.phone !== me.phone; });
  rest.push({ phone: me.phone, homeworkId: hw.id, homeworkTitle: hw.title, fileName: shownName, fileId: file.getId(), date: new Date().toISOString(), viewed: '' });
  writeAll_('Submissions', rest);
  return { replaced: olds.length > 0, fileName: shownName };
}

function mimeOfName_(n) { return EXT_MIME[String(n || '').split('.').pop().toLowerCase()] || 'application/octet-stream'; }

function deleteSubmission_(me, r) {
  const hid = String(r.homeworkId || '');
  const subs = readAll_('Submissions');
  const old = subs.find(function (x) { return x.phone === me.phone && x.homeworkId === hid; });
  if (old) trashFile_(old.fileId);
  writeAll_('Submissions', subs.filter(function (x) { return !(x.phone === me.phone && x.homeworkId === hid); }));
  return {};
}

function getMySubmissionFile_(me, r) {
  const hid = String(r.homeworkId || '');
  const sub = readAll_('Submissions').find(function (x) { return x.phone === me.phone && x.homeworkId === hid; });
  if (!sub) throw new Error('لا يوجد تسليم لهذا الواجب');
  const blob = DriveApp.getFileById(sub.fileId).getBlob();
  return { fileName: sub.fileName, mime: mimeOfName_(sub.fileName), base64: Utilities.base64Encode(blob.getBytes()) };
}

/* ============ المعلمة ============ */
function teacherRoute_(r) {
  switch (r.action) {
    case 'teacherData':       return teacherData_();
    case 'setStatus':         return setStatus_(r);
    case 'deleteStudent':     return deleteStudent_(r);
    case 'saveItem':          return saveItem_(r);
    case 'deleteItem':        return deleteItem_(r);
    case 'saveWhatsapp':      return saveWhatsapp_(r);
    case 'deleteWhatsapp':    return deleteWhatsapp_(r);
    case 'getSubmissionFile': return getSubmissionFile_(r);
  }
  throw new Error('إجراء غير معروف');
}

function teacherData_() {
  const wa = {};
  readAll_('WhatsApp').forEach(function (x) { wa[x.grade] = x.link; });
  const students = readAll_('Students');
  const byPhone = {};
  students.forEach(function (s) { byPhone[s.phone] = s; });
  // قائمة التسليمات: كل عنصر فيه اسم الطالب ورقمه ومرحلته والواجب اللي سلّمه
  const subs = readAll_('Submissions').map(function (x) {
    const st = byPhone[x.phone] || {};
    return { phone: x.phone, studentName: st.name || '', grade: st.grade || '', homeworkId: x.homeworkId,
             homeworkTitle: x.homeworkTitle, fileName: x.fileName, date: x.date, viewed: x.viewed === '1' };
  });
  return {
    students: students.map(pub_),
    lessons: readAll_('Lessons'),
    homework: readAll_('Homework'),
    quiz: readAll_('Quiz'),
    whatsapp: wa,
    submissions: subs
  };
}

function setStatus_(r) {
  if (STATUSES.indexOf(r.status) < 0) throw new Error('حالة غير صحيحة');
  const set = {};
  (r.phones || []).forEach(function (p) { set[normPhone_(p)] = true; });
  const students = readAll_('Students');
  students.forEach(function (s) { if (set[s.phone]) s.status = r.status; });
  writeAll_('Students', students);
  return {};
}

function deleteStudent_(r) {
  const phone = normPhone_(r.phone);
  const subs = readAll_('Submissions');
  subs.filter(function (x) { return x.phone === phone; }).forEach(function (x) { trashFile_(x.fileId); });
  writeAll_('Submissions', subs.filter(function (x) { return x.phone !== phone; }));
  writeAll_('Students', readAll_('Students').filter(function (s) { return s.phone !== phone; }));
  return {};
}

function saveItem_(r) {
  const name = COLLECTIONS[r.collection];
  if (!name) throw new Error('نوع غير صحيح');
  const it = r.item || {};
  const title = String(it.title || '').trim();
  if (!title) throw new Error('العنوان مطلوب');
  const linkOptional = (name === 'Homework');                      // رابط الواجب اختياري
  const linkStr = String(it.link || '').trim();
  if (linkStr ? !/^https?:\/\//i.test(linkStr) : !linkOptional) throw new Error('الرابط لازم يبدأ بـ https://');
  if (GRADES.indexOf(it.grade) < 0) throw new Error('المرحلة غير صحيحة');

  const rows = readAll_(name);
  const clean = {
    id: it.id ? String(it.id) : String(Date.now()),
    title: title, grade: it.grade, link: linkStr,
    kind: it.kind === 'live' ? 'live' : 'recorded',
    schedule: String(it.schedule || '').trim(),
    date: (it.date && !isNaN(new Date(it.date))) ? new Date(it.date).toISOString() : new Date().toISOString()
  };
  const i = rows.findIndex(function (x) { return x.id === clean.id; });
  if (i >= 0) { clean.date = rows[i].date; rows[i] = clean; } else { rows.push(clean); }
  writeAll_(name, rows);
  return { id: clean.id };
}

function deleteItem_(r) {
  const name = COLLECTIONS[r.collection];
  if (!name) throw new Error('نوع غير صحيح');
  if (name === 'Homework') {
    const subs = readAll_('Submissions');
    subs.filter(function (x) { return x.homeworkId === String(r.id); }).forEach(function (x) { trashFile_(x.fileId); });
    writeAll_('Submissions', subs.filter(function (x) { return x.homeworkId !== String(r.id); }));
  }
  writeAll_(name, readAll_(name).filter(function (x) { return x.id !== String(r.id); }));
  return {};
}

function saveWhatsapp_(r) {
  if (GRADES.indexOf(r.grade) < 0) throw new Error('المرحلة غير صحيحة');
  if (!/^https:\/\/(chat\.whatsapp\.com|wa\.me|api\.whatsapp\.com|whatsapp\.com)\//i.test(String(r.link || '').trim())) {
    throw new Error('لينك واتساب غير صحيح');
  }
  const rows = readAll_('WhatsApp').filter(function (x) { return x.grade !== r.grade; });
  rows.push({ grade: r.grade, link: String(r.link).trim() });
  writeAll_('WhatsApp', rows);
  return {};
}

function deleteWhatsapp_(r) {
  writeAll_('WhatsApp', readAll_('WhatsApp').filter(function (x) { return x.grade !== r.grade; }));
  return {};
}

function getSubmissionFile_(r) {
  const hid = String(r.homeworkId || '');
  const phone = normPhone_(r.phone);
  const sub = readAll_('Submissions').find(function (x) { return x.phone === phone && x.homeworkId === hid; });
  if (!sub) throw new Error('لا يوجد واجب مُسلَّم');
  if (sub.viewed !== '1') {                                       // أول مرة المعلمة تفتحه: نسجّل إنها شافته
    const all = readAll_('Submissions');
    all.forEach(function (x) { if (x.phone === phone && x.homeworkId === hid) x.viewed = '1'; });
    writeAll_('Submissions', all);
  }
  const blob = DriveApp.getFileById(sub.fileId).getBlob();
  return { fileName: sub.fileName, mime: mimeOfName_(sub.fileName), base64: Utilities.base64Encode(blob.getBytes()) };
}
