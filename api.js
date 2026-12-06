/* api.js — ملف الربط بين صفحات الموقع و Google Apps Script
   لازم يكون في نفس فولدر الصفحات، وكل صفحة بتحمّله بـ <script src="api.js"></script> */

const API_URL = 'https://script.google.com/macros/s/AKfycbxSvU7N5ySwYF8cRNS2xOMZxczr0kHH0oLGFnDZNsqSRauCV9EoQcZTa0HV4fOskF_xVA/exec';

const TOKEN_KEY = 'mahaToken';
const getToken = () => { try { return localStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; } };
const setToken = t => localStorage.setItem(TOKEN_KEY, t);
const clearToken = () => { try { localStorage.removeItem(TOKEN_KEY); } catch (e) {} };

/* استدعاء أي action. بنبعت text/plain عشان نتفادى مشكلة CORS preflight في Apps Script */
async function api(action, data = {}, withToken = true) {
  const body = JSON.stringify({ action, ...data, token: withToken ? getToken() : undefined });
  let res, out;
  try {
    res = await fetch(API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body });
  } catch (e) {
    throw new Error('تعذّر الاتصال بالسيرفر، اتأكدي من الإنترنت وحاولي تاني');
  }
  try {
    out = await res.json();
  } catch (e) {
    throw new Error('السيرفر رجّع رد غير متوقع. اتأكدي إن النشر Web App على Who has access: Anyone');
  }
  if (!out.ok) {
    if (out.error === 'AUTH') { onAuthLost(); throw new Error('انتهت الجلسة، سجّلي دخول من جديد'); }
    throw new Error(out.error || 'حدث خطأ');
  }
  return out.data;
}

function onAuthLost() {
  const role = localStorage.getItem('userRole');
  clearToken();
  ['userRole', 'teacherLoggedIn', 'currentUser'].forEach(k => localStorage.removeItem(k));
  window.location.href = role === 'teacher' ? 'teacher-login.html' : 'student-login.html';
}

/* ملف -> base64 (للواجبات) */
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(new Error('تعذّر قراءة الملف'));
    r.readAsDataURL(file);
  });
}

/* base64 -> Blob */
function b64ToBlob(b64, mime) {
  const bin = atob(b64), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime || 'application/octet-stream' });
}

/* تحميل ملف base64 جاي من السيرفر */
function downloadBase64(fileName, mime, b64) {
  const url = URL.createObjectURL(b64ToBlob(b64, mime));
  const a = document.createElement('a');
  a.href = url; a.download = fileName || 'file';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/* تجهيز ملفات الواجب: PDF واحد زي ما هو، أو صورة/أكتر من صورة بتتضغط وتتجمّع في PDF واحد (صفحة لكل صورة) */
const isPdfFile = f => (f.name.split('.').pop() || '').toLowerCase() === 'pdf' || f.type === 'application/pdf';

async function loadImageSource(file) {
  try { return await createImageBitmap(file); }
  catch (e) {
    return await new Promise((res, rej) => {
      const img = new Image(), u = URL.createObjectURL(file);
      img.onload = () => { URL.revokeObjectURL(u); res(img); };
      img.onerror = () => { URL.revokeObjectURL(u); rej(new Error('الصورة دي مش مدعومة، ارفعي JPG أو PNG')); };
      img.src = u;
    });
  }
}

async function imageToJpeg(file, maxSide, quality) {
  const bmp = await loadImageSource(file);
  const w0 = bmp.width || bmp.naturalWidth, h0 = bmp.height || bmp.naturalHeight;
  const k = Math.min(1, maxSide / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k));
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', quality));
  if (!blob) throw new Error('تعذّر معالجة الصورة');
  return { bytes: new Uint8Array(await blob.arrayBuffer()), w: c.width, h: c.height };
}

/* بناء PDF بسيط: كل صفحة = صورة JPEG واحدة */
function buildPdfFromJpegs(imgs) {
  const enc = new TextEncoder(), parts = [], offsets = [];
  let len = 0;
  const push = d => { const u = typeof d === 'string' ? enc.encode(d) : d; parts.push(u); len += u.length; };
  const obj = (n, body) => { offsets[n] = len; push(n + ' 0 obj\n'); body(); push('\nendobj\n'); };
  const n = imgs.length;
  push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push('<< /Type /Pages /Count ' + n + ' /Kids [' + imgs.map((_, i) => (3 + i * 3) + ' 0 R').join(' ') + '] >>'));
  imgs.forEach((im, i) => {
    const pg = 3 + i * 3, ct = pg + 1, ig = pg + 2;
    const pw = 595, ph = Math.round(pw * im.h / im.w);
    obj(pg, () => push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pw + ' ' + ph + '] /Resources << /XObject << /Im0 ' + ig + ' 0 R >> >> /Contents ' + ct + ' 0 R >>'));
    const stream = 'q ' + pw + ' 0 0 ' + ph + ' 0 0 cm /Im0 Do Q';
    obj(ct, () => push('<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream'));
    obj(ig, () => {
      push('<< /Type /XObject /Subtype /Image /Width ' + im.w + ' /Height ' + im.h + ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + im.bytes.length + ' >>\nstream\n');
      push(im.bytes); push('\nendstream');
    });
  });
  const total = 3 + n * 3, xref = len;
  let x = 'xref\n0 ' + total + '\n0000000000 65535 f \n';
  for (let i = 1; i < total; i++) x += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  push(x + 'trailer\n<< /Size ' + total + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF');
  return new Blob(parts, { type: 'application/pdf' });
}

/* files: قايمة ملفات (FileList). بترجّع File واحد (PDF) جاهز للرفع، حجمه <= maxBytes */
async function prepareHomeworkFiles(files, maxBytes) {
  files = Array.from(files);
  const pdfs = files.filter(isPdfFile);
  if (pdfs.length) {
    if (files.length > 1) throw new Error('اختاري ملف PDF واحد بس، أو مجموعة صور');
    return pdfs[0];
  }
  if (files.length > 15) throw new Error('الحد الأقصى 15 صورة في الواجب الواحد');
  const steps = [[1600, 0.78], [1300, 0.65], [1000, 0.55]];
  for (const [side, q] of steps) {
    const imgs = [];
    for (const f of files) imgs.push(await imageToJpeg(f, side, q));
    const pdf = buildPdfFromJpegs(imgs);
    if (pdf.size <= maxBytes) return new File([pdf], 'homework.pdf', { type: 'application/pdf' });
  }
  throw new Error('الصور كبيرة قوي، قلّلي عددها وحاولي تاني');
}

/* فتح الملف (PDF أو صورة) في تبويب جديد. لازم نفتح التبويب في نفس لحظة الضغطة (قبل أي انتظار) عشان المتصفح مايحجبوش */
function openPdfWindow() {
  try {
    const w = window.open('', '_blank');
    if (w) w.document.write('<!doctype html><meta charset="utf-8"><title>جاري الفتح…</title><body dir="rtl" style="font-family:sans-serif;text-align:center;padding-top:30vh;color:#555">⏳ جاري فتح الملف…</body>');
    return w;
  } catch (e) { return null; }
}
function showFile(f, w) {
  if (w && !w.closed) {
    const url = URL.createObjectURL(b64ToBlob(f.base64, f.mime || 'application/pdf'));
    w.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
  } else {
    downloadBase64(f.fileName, f.mime || 'application/pdf', f.base64); // لو المتصفح منع التبويب: ننزّله
  }
}

/* ===== اختصارات جاهزة للصفحات ===== */
const API = {
  signup:       d => api('signup', d, false),        // {name, phone, age, grade, password}
  studentLogin: d => api('studentLogin', d, false),  // {phone, password}
  teacherLogin: d => api('teacherLogin', d, false),  // {password}

  /* ---- الطالب ---- */
  studentData:      () => api('studentData'),
  submitHomework:   async (homeworkId, file) =>
    api('submitHomework', { homeworkId, fileName: file.name, base64: await fileToBase64(file) }),
  deleteSubmission: homeworkId => api('deleteSubmission', { homeworkId }),
  async viewMySubmission(homeworkId) {
    const w = openPdfWindow();
    try { showFile(await api('getMySubmissionFile', { homeworkId }), w); }
    catch (e) { if (w) try { w.close(); } catch (_) {} throw e; }
  },
  async downloadMySubmission(homeworkId) {
    const f = await api('getMySubmissionFile', { homeworkId });
    downloadBase64(f.fileName, f.mime || 'application/pdf', f.base64);
  },

  /* ---- المعلمة ---- */
  teacherData:    () => api('teacherData'),
  setStatus:      (phones, status) => api('setStatus', { phones, status }),
  deleteStudent:  phone => api('deleteStudent', { phone }),
  saveItem:       (collection, item) => api('saveItem', { collection, item }),  // lessons | homework | quiz
  deleteItem:     (collection, id) => api('deleteItem', { collection, id }),
  saveWhatsapp:   (grade, link) => api('saveWhatsapp', { grade, link }),
  deleteWhatsapp: grade => api('deleteWhatsapp', { grade }),
  async viewSubmission(phone, homeworkId) {
    const w = openPdfWindow();
    try { showFile(await api('getSubmissionFile', { phone, homeworkId }), w); }
    catch (e) { if (w) try { w.close(); } catch (_) {} throw e; }
  },
  async downloadSubmission(phone, homeworkId) {
    const f = await api('getSubmissionFile', { phone, homeworkId });
    downloadBase64(f.fileName, f.mime || 'application/pdf', f.base64);
  }
};
