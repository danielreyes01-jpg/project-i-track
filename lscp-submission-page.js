// Served only through the principal-guarded /lscp-submission.html route.
module.exports = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>LSCP Submission | Project I-TRACK</title>
  <link rel="stylesheet" href="/theme.css">
  <style>
    * { box-sizing:border-box; }
    body { margin:0;background:#f2f7f8;color:#13364d;font-family:Manrope,Arial,sans-serif; }
    main { width:min(1100px,100%);margin:24px auto;padding:20px; }
    .lscp-hero,.lscp-workspace { border:1px solid #d3e3e9;border-radius:20px;padding:28px;background:#fff;box-shadow:0 12px 32px #17394d0c; }
    .lscp-hero { background:linear-gradient(120deg,#edf8fc,#edf9f3); }
    h1 { margin:0 0 10px;font-size:clamp(1.7rem,4vw,2.4rem); }
    .lscp-hero p,.lscp-workspace p { color:#536e7e;line-height:1.6; }
    .lscp-workspace { margin-top:20px; }
    .lscp-workspace h2 { font-size:1.25rem; }
    .lscp-account { display:flex;flex-wrap:wrap;gap:12px 28px;margin-top:20px;font-weight:700; }
    .lscp-back { display:inline-flex;margin-top:14px;padding:11px 16px;border-radius:10px;background:#176f94;color:#fff;text-decoration:none;font-weight:700; }
  </style>
</head>
<body>
  <nav class="nav-menu" aria-label="Principal navigation">
    <button class="nav-item" type="button" onclick="window.location.href='adm-request.html'">FLP Request Form</button>
    <button class="nav-item" type="button" onclick="window.location.href='learner.html'">Learner Record</button>
    <button class="nav-item" type="button" onclick="window.location.href='admin-students.html'">Student Dashboard</button>
    <button class="nav-item" type="button" onclick="window.location.href='lscp-submission.html'">LSCP Submission</button>
    <button class="nav-item" type="button" onclick="window.location.href='reports.html'">School Reports</button>
    <button class="nav-item" type="button" onclick="window.location.href='account.html'">My Account</button>
  </nav>
  <main>
    <section class="lscp-hero" aria-labelledby="lscp-title">
      <h1 id="lscp-title">LSCP Submission</h1>
      <p>School principal submission workspace.</p>
      <div class="lscp-account"><span>School: <span id="lscpSchool">Loading…</span></span><span>District: <span id="lscpDistrict">Loading…</span></span></div>
    </section>
    <section class="lscp-workspace" aria-labelledby="lscp-form-title">
      <h2 id="lscp-form-title">Submission form</h2>
      <p>The LSCP submission form and document requirements have not yet been configured.</p>
      <a class="lscp-back" href="/admin-students.html">← Back to Student Dashboard</a>
    </section>
  </main>
  <script>
    fetch('/api/auth/me', { credentials:'same-origin', cache:'no-store' })
      .then(function(response) { if (!response.ok) throw new Error('Session unavailable'); return response.json(); })
      .then(function(data) {
        var user = data.user || {};
        document.getElementById('lscpSchool').textContent = user.school || 'Not assigned';
        document.getElementById('lscpDistrict').textContent = user.district || 'Not assigned';
      }).catch(function() {
        document.getElementById('lscpSchool').textContent = 'Unable to load';
        document.getElementById('lscpDistrict').textContent = 'Unable to load';
      });
  </script>
  <script src="/theme.js"></script>
</body>
</html>`;
