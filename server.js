'use strict';
// ================================================================
//  server.js  —  Evans Kioko Graduation  ·  Programme + Messages
// ================================================================

const express  = require('express');
const cors     = require('cors');
const path     = require('path');
const fs       = require('fs');
const Database = require('better-sqlite3');
const multer   = require('multer');

// ── CONFIG ───────────────────────────────────────────────────────
const PORT      = process.env.PORT || 3000;
const ADMIN_KEY = process.env.ADMIN_KEY || 'evans2026';   // ← change before deploy

// ── PATHS ────────────────────────────────────────────────────────
const DATA_DIR    = path.join(__dirname, 'data');
const UPLOADS_DIR = path.join(__dirname, 'public', 'uploads');
const DB_PATH     = path.join(DATA_DIR, 'messages.db');
const DEFAULT_PDF = path.join(__dirname, 'public', 'schedule.pdf');

[DATA_DIR, UPLOADS_DIR].forEach(d => { if (!fs.existsSync(d)) fs.mkdirSync(d, { recursive: true }); });

// ── DATABASE ─────────────────────────────────────────────────────
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS messages (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT    NOT NULL,
    relationship TEXT,
    body         TEXT    NOT NULL,
    approved     INTEGER NOT NULL DEFAULT 1,
    created_at   TEXT    NOT NULL DEFAULT (datetime('now','localtime'))
  );
`);

// Seed three starter messages if empty
if (db.prepare('SELECT COUNT(*) as c FROM messages').get().c === 0) {
  const ins = db.prepare('INSERT INTO messages (name, relationship, body) VALUES (?,?,?)');
  ins.run('Mama Kioko',  'Mother',   'Evans, watching you walk across that stage is the proudest moment of my life. All those early mornings and late nights — every sacrifice was worth it. So incredibly proud of you.');
  ins.run('Brian M.',    'Classmate','From first-year studio panics to final-year site visits — what a journey. Congratulations Engineer! The world had better be ready for you.');
  ins.run('Dr. Njenga',  'Lecturer', 'A student who combines technical rigour with genuine care for people is rare. Evans, you are that engineer. Congratulations and go build something that matters.');
}

// ── PREPARED STATEMENTS ──────────────────────────────────────────
const q = {
  allApproved:  db.prepare('SELECT id,name,relationship,body,created_at FROM messages WHERE approved=1 ORDER BY created_at ASC'),
  allMessages:  db.prepare('SELECT * FROM messages ORDER BY created_at DESC'),
  insert:       db.prepare('INSERT INTO messages (name,relationship,body) VALUES (@name,@relationship,@body)'),
  approve:      db.prepare('UPDATE messages SET approved=1 WHERE id=?'),
  remove:       db.prepare('DELETE FROM messages WHERE id=?'),
  count:        db.prepare('SELECT COUNT(*) as total, SUM(approved) as approved FROM messages'),
};

// ── MULTER ───────────────────────────────────────────────────────
const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, UPLOADS_DIR),
  filename: (_, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    cb(null, `schedule-${Date.now()}${ext}`);
  },
});
const upload = multer({
  storage,
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (_, file, cb) => {
    const ok = ['application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ].includes(file.mimetype);
    ok ? cb(null, true) : cb(new Error('Only PDF, DOC or DOCX files are accepted'));
  },
}).single('schedule');

// ── HELPERS ──────────────────────────────────────────────────────
const clean = s => s ? String(s).trim().replace(/</g,'&lt;').replace(/>/g,'&gt;').slice(0,2000) : '';

function adminAuth(req, res, next) {
  const k = req.headers['x-admin-key'] || req.query.key;
  if (k !== ADMIN_KEY) return res.status(401).json({ ok: false, error: 'Unauthorised' });
  next();
}

function activeSchedule() {
  try {
    const f = fs.readdirSync(UPLOADS_DIR)
      .filter(x => /^schedule-\d+\.(pdf|doc|docx)$/i.test(x))
      .sort().pop();
    return f ? `/uploads/${f}` : '/schedule.pdf';
  } catch { return '/schedule.pdf'; }
}

// ── APP ──────────────────────────────────────────────────────────
const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── PUBLIC API ───────────────────────────────────────────────────

// GET /api/messages
app.get('/api/messages', (_, res) => {
  try { res.json({ ok: true, messages: q.allApproved.all() }); }
  catch (e) { res.status(500).json({ ok: false, error: 'Could not load messages' }); }
});

// POST /api/messages
app.post('/api/messages', (req, res) => {
  const body = clean(req.body.body);
  if (!body || body.length < 3) return res.status(400).json({ ok: false, error: 'Message is too short' });
  try {
    const r = q.insert.run({ name: clean(req.body.name) || 'A Well-Wisher', relationship: clean(req.body.relationship), body });
    res.status(201).json({
      ok: true,
      message: { id: r.lastInsertRowid, name: clean(req.body.name)||'A Well-Wisher', relationship: clean(req.body.relationship), body },
    });
  } catch (e) { res.status(500).json({ ok: false, error: 'Could not save message' }); }
});

// GET /api/schedule  — returns current schedule download URL
app.get('/api/schedule', (_, res) => {
  res.json({ ok: true, url: activeSchedule() });
});

// ── ADMIN API ────────────────────────────────────────────────────

// GET /admin/messages
app.get('/admin/messages', adminAuth, (_, res) => {
  const messages = q.allMessages.all();
  const stats    = q.count.get();
  res.json({ ok: true, stats, messages });
});

// PATCH /admin/messages/:id/approve
app.patch('/admin/messages/:id/approve', adminAuth, (req, res) => {
  q.approve.run(req.params.id);
  res.json({ ok: true });
});

// DELETE /admin/messages/:id
app.delete('/admin/messages/:id', adminAuth, (req, res) => {
  q.remove.run(req.params.id);
  res.json({ ok: true });
});

// POST /admin/upload/schedule
app.post('/admin/upload/schedule', adminAuth, (req, res) => {
  upload(req, res, err => {
    if (err) return res.status(400).json({ ok: false, error: err.message });
    if (!req.file) return res.status(400).json({ ok: false, error: 'No file received' });
    // Delete old uploaded schedules
    try {
      fs.readdirSync(UPLOADS_DIR)
        .filter(f => f.startsWith('schedule-') && f !== req.file.filename)
        .forEach(f => fs.unlinkSync(path.join(UPLOADS_DIR, f)));
    } catch (_) {}
    res.json({ ok: true, url: `/uploads/${req.file.filename}`, filename: req.file.filename });
  });
});

// GET /admin  — dashboard UI
app.get('/admin', adminAuth, (_, res) => res.send(dashboardHTML()));

// Catch-all
app.get('*', (_, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// ── ADMIN DASHBOARD HTML ─────────────────────────────────────────
function dashboardHTML() {
  const KEY = ADMIN_KEY;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Admin — Evans Kioko</title>
<style>
  *{margin:0;padding:0;box-sizing:border-box;}
  body{font-family:system-ui,sans-serif;background:#0c0804;color:#ede0cc;min-height:100vh;}
  header{background:#170e05;border-bottom:1px solid rgba(200,150,26,.2);padding:18px 40px;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;}
  header h1{font-size:1.1rem;color:#c8961a;letter-spacing:.04em;}
  header p{font-size:.75rem;color:rgba(255,255,255,.3);}
  main{max-width:1060px;margin:0 auto;padding:36px 20px;}
  h2{font-size:.78rem;letter-spacing:.2em;text-transform:uppercase;color:#c8961a;margin-bottom:14px;}
  .card{background:#170e05;border:1px solid rgba(200,150,26,.15);border-radius:10px;padding:24px;margin-bottom:28px;}
  .stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:14px;margin-bottom:28px;}
  .stat{background:#170e05;border:1px solid rgba(200,150,26,.15);border-radius:8px;padding:20px;text-align:center;}
  .stat-n{font-size:2.8rem;font-weight:700;color:#c8961a;display:block;line-height:1;}
  .stat-l{font-size:.62rem;letter-spacing:.18em;text-transform:uppercase;color:rgba(255,255,255,.3);margin-top:4px;display:block;}
  table{width:100%;border-collapse:collapse;font-size:.82rem;}
  th{text-align:left;padding:9px 12px;background:#1f1308;color:#c8961a;font-size:.62rem;letter-spacing:.18em;text-transform:uppercase;border-bottom:1px solid rgba(200,150,26,.15);}
  td{padding:9px 12px;border-bottom:1px solid rgba(255,255,255,.04);color:#c8b89a;vertical-align:top;max-width:300px;word-break:break-word;}
  tr:hover td{background:rgba(200,150,26,.04);}
  .tag{display:inline-block;padding:2px 9px;border-radius:20px;font-size:.62rem;font-weight:700;letter-spacing:.06em;}
  .ok{background:rgba(40,180,80,.15);color:#4ecf7a;}
  .pend{background:rgba(200,150,26,.15);color:#c8961a;}
  .btn{padding:5px 13px;border-radius:4px;cursor:pointer;font-size:.73rem;font-weight:700;border:none;transition:.2s;}
  .btn-apr{background:rgba(40,180,80,.15);color:#4ecf7a;border:1px solid rgba(40,180,80,.3);margin-right:5px;}
  .btn-apr:hover{background:rgba(40,180,80,.3);}
  .btn-del{background:rgba(200,50,50,.13);color:#e07070;border:1px solid rgba(200,50,50,.25);}
  .btn-del:hover{background:rgba(200,50,50,.28);}
  .btn-gold{background:#c8961a;color:#0c0804;padding:10px 20px;font-size:.8rem;letter-spacing:.06em;}
  .btn-gold:hover{background:#f0c040;}
  .upload-area{border:1.5px dashed rgba(200,150,26,.3);border-radius:8px;padding:20px;text-align:center;cursor:pointer;transition:.2s;position:relative;}
  .upload-area:hover{border-color:#c8961a;background:rgba(200,150,26,.05);}
  .upload-area input{position:absolute;inset:0;opacity:0;cursor:pointer;width:100%;height:100%;}
  .upload-area p{font-size:.8rem;color:rgba(255,255,255,.4);line-height:1.6;}
  .upload-area strong{color:#c8961a;display:block;font-size:.85rem;margin-bottom:4px;}
  #uploadStatus{margin-top:10px;font-size:.75rem;padding:8px 12px;border-radius:4px;display:none;}
  .s-ok{background:rgba(40,180,80,.15);color:#4ecf7a;display:block!important;}
  .s-err{background:rgba(200,50,50,.13);color:#e07070;display:block!important;}
  .loading{color:rgba(255,255,255,.3);font-style:italic;padding:20px;}
  @media(max-width:600px){header{padding:14px 16px;}main{padding:24px 14px;}.stats{grid-template-columns:1fr 1fr;}}
</style>
</head>
<body>
<header>
  <div><h1>Evans Kioko — Admin Dashboard</h1><p>Manage guest messages and party schedule</p></div>
  <button class="btn btn-gold" onclick="exportCSV()">Export Messages CSV</button>
</header>
<main>

  <div class="stats" id="stats"><p class="loading">Loading...</p></div>

  <div class="card">
    <h2>Upload Party Schedule</h2>
    <p style="font-size:.8rem;color:rgba(255,255,255,.35);margin-bottom:16px;line-height:1.6;">
      Upload a new PDF, DOC, or DOCX to replace the current schedule. The download button on the site updates instantly. Max 25 MB.
    </p>
    <div class="upload-area">
      <input type="file" id="scheduleFile" accept=".pdf,.doc,.docx" onchange="uploadSchedule(this)" />
      <p><strong>Click to choose a file</strong>PDF &middot; DOC &middot; DOCX</p>
    </div>
    <div id="uploadStatus"></div>
    <p style="font-size:.72rem;color:rgba(255,255,255,.25);margin-top:10px;">
      Current schedule: <span id="currentSchedule" style="color:#c8961a;">loading...</span>
    </p>
  </div>

  <div class="card">
    <h2>Guest Messages</h2>
    <table>
      <thead><tr><th>#</th><th>Name</th><th>Relationship</th><th>Message</th><th>Status</th><th>Date</th><th>Actions</th></tr></thead>
      <tbody id="msgBody"><tr><td colspan="7" class="loading">Loading...</td></tr></tbody>
    </table>
  </div>

</main>
<script>
  const KEY = '${KEY}';
  let allMessages = [];

  async function load() {
    const [r1, r2] = await Promise.all([
      fetch('/admin/messages', {headers:{'x-admin-key':KEY}}).then(r=>r.json()),
      fetch('/api/schedule').then(r=>r.json()),
    ]);
    if (r1.ok) {
      allMessages = r1.messages;
      document.getElementById('stats').innerHTML = \`
        <div class="stat"><span class="stat-n">\${r1.stats.total||0}</span><span class="stat-l">Total Messages</span></div>
        <div class="stat"><span class="stat-n">\${r1.stats.approved||0}</span><span class="stat-l">Approved</span></div>
        <div class="stat"><span class="stat-n">\${(r1.stats.total||0)-(r1.stats.approved||0)}</span><span class="stat-l">Pending</span></div>
      \`;
      document.getElementById('msgBody').innerHTML = r1.messages.length
        ? r1.messages.map(m => \`<tr>
            <td>\${m.id}</td>
            <td>\${m.name}</td>
            <td>\${m.relationship||'—'}</td>
            <td>\${m.body}</td>
            <td><span class="tag \${m.approved?'ok':'pend'}">\${m.approved?'Live':'Pending'}</span></td>
            <td style="white-space:nowrap;font-size:.72rem;">\${m.created_at}</td>
            <td style="white-space:nowrap;">
              \${!m.approved?\`<button class="btn btn-apr" onclick="approve(\${m.id})">Approve</button>\`:''}
              <button class="btn btn-del" onclick="del(\${m.id})">Delete</button>
            </td>
          </tr>\`).join('')
        : '<tr><td colspan="7" class="loading">No messages yet.</td></tr>';
    }
    if (r2.ok) document.getElementById('currentSchedule').textContent = r2.url;
  }

  async function approve(id) {
    await fetch(\`/admin/messages/\${id}/approve\`,{method:'PATCH',headers:{'x-admin-key':KEY}});
    load();
  }
  async function del(id) {
    if (!confirm('Delete this message permanently?')) return;
    await fetch(\`/admin/messages/\${id}\`,{method:'DELETE',headers:{'x-admin-key':KEY}});
    load();
  }

  async function uploadSchedule(input) {
    const file = input.files[0]; if (!file) return;
    const st = document.getElementById('uploadStatus');
    st.className=''; st.textContent='Uploading...'; st.style.display='block';
    const fd = new FormData(); fd.append('schedule', file);
    try {
      const r = await fetch('/admin/upload/schedule',{method:'POST',headers:{'x-admin-key':KEY},body:fd});
      const d = await r.json();
      if (d.ok) {
        st.className='s-ok'; st.textContent='Uploaded: '+d.filename+' — live on site now.';
        document.getElementById('currentSchedule').textContent = d.url;
        input.value='';
      } else { st.className='s-err'; st.textContent='Error: '+(d.error||'Upload failed'); }
    } catch(e){ st.className='s-err'; st.textContent='Network error — is the server running?'; }
  }

  function exportCSV() {
    if (!allMessages.length) return alert('No messages to export.');
    const cols = ['id','name','relationship','body','approved','created_at'];
    const rows = [cols.join(','), ...allMessages.map(m => cols.map(c=>JSON.stringify(m[c]??'')).join(','))];
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([rows.join('\\n')],{type:'text/csv'}));
    a.download = 'evans_kioko_messages.csv'; a.click();
  }

  load();
</script>
</body>
</html>`;
}

// ── START ────────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`
  ┌────────────────────────────────────────────────┐
  │  Evans Kioko — Programme + Messages App        │
  │  http://localhost:${PORT}                           │
  │  Admin: http://localhost:${PORT}/admin?key=${ADMIN_KEY}  │
  └────────────────────────────────────────────────┘
  `);
});
