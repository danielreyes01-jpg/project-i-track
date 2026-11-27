// Served through the principal/administrator-guarded /lscp-submission.html route.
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
    [hidden] { display:none!important; }
    .lscp-grid { display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:16px; }
    .lscp-grid label { display:grid;gap:8px;font-weight:700;font-size:.9rem;min-width:0; }
    .lscp-grid select { width:100%;min-width:0;padding:12px;border:1px solid #bcd3df;border-radius:10px;background:#fff;color:#13364d;font:inherit; }
    #lscpForm fieldset { border:0;padding:0;margin:0; }
    .lscp-toolbar { display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px; }
    .lscp-button { margin-top:18px;padding:12px 18px;border:0;border-radius:10px;background:#176f94;color:white;font:700 .9rem Manrope,Arial,sans-serif;cursor:pointer; }
    .lscp-button:disabled { opacity:.6;cursor:wait; }
    .lscp-status { margin:16px 0;padding:12px 16px;border-radius:10px;background:#e4f5eb;color:#09613b;line-height:1.5; }
    .lscp-status.is-error { background:#ffeded;color:#a32323; }
    .lscp-district { margin-top:22px; }
    .lscp-district h3 { border-bottom:1px solid #d7e5e9;padding-bottom:10px; }
    .lscp-school { border:1px solid #d7e5e9;border-radius:14px;padding:18px;margin:14px 0;overflow-wrap:anywhere; }
    .lscp-school h4 { margin:0 0 12px;font-size:1rem; }
    .lscp-entry { display:grid;grid-template-columns:1.3fr .8fr 1fr;gap:12px;padding:12px 0;border-top:1px solid #e4edf0; }
    .lscp-entry small { display:block;margin-bottom:4px;color:#637c89; }
    @media(max-width:720px) { main { padding:12px; }.lscp-hero,.lscp-workspace { padding:20px; }.lscp-grid,.lscp-entry { grid-template-columns:1fr; } }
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
      <p id="lscpSubtitle">Submit your school details and view LSCP school entries.</p>
      <div class="lscp-account"><span>School: <span id="lscpSchool">Loading…</span></span><span>District: <span id="lscpDistrict">Loading…</span></span></div>
    </section>
    <div id="lscpStatus" class="lscp-status" role="status" aria-live="polite" hidden></div>
    <section id="lscpPrincipalSection" class="lscp-workspace" aria-labelledby="lscp-form-title" hidden>
      <h2 id="lscp-form-title">School details submission</h2>
      <p>Select your assigned district, school ID and school name. The dropdowns are linked to the official school directory.</p>
      <p>School year: <strong id="lscpYear">—</strong>. This form submits school details only; document uploads are not included.</p>
      <form id="lscpForm" novalidate>
        <fieldset id="lscpFields" disabled><div class="lscp-grid">
          <label for="lscpDistrictSelect">District<select id="lscpDistrictSelect" required><option value="">Select district</option></select></label>
          <label for="lscpSchoolIdSelect">School ID<select id="lscpSchoolIdSelect" required><option value="">Select school ID</option></select></label>
          <label for="lscpSchoolNameSelect">School Name<select id="lscpSchoolNameSelect" required><option value="">Select school name</option></select></label>
        </div><button id="lscpSubmit" class="lscp-button" type="submit">Submit school details</button></fieldset>
      </form>
      <a class="lscp-back" href="/admin-students.html">← Back to Student Dashboard</a>
    </section>
    <section id="lscpAdminSection" class="lscp-workspace" aria-labelledby="lscp-admin-title" hidden>
      <h2 id="lscp-admin-title">Filter submissions by district and school</h2>
      <div class="lscp-grid">
        <label for="lscpFilterDistrict">District<select id="lscpFilterDistrict"><option value="">All districts</option></select></label>
        <label for="lscpFilterSchool">School<select id="lscpFilterSchool"><option value="">All schools</option></select></label>
      </div>
    </section>
    <section class="lscp-workspace" aria-labelledby="lscp-records-title">
      <div class="lscp-toolbar"><h2 id="lscp-records-title">LSCP school entries</h2><button id="lscpRefresh" class="lscp-button" type="button">Refresh submissions</button></div>
      <p id="lscpCount" role="status">Loading submissions…</p>
      <div id="lscpRecords"></div>
    </section>
  </main>
  <script src="/lscp-submission.js"></script>
  <script src="/theme.js"></script>
</body>
</html>`;
