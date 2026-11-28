// Served through the principal/administrator-guarded /lscp-submission.html route.
module.exports = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Learning and Service Continuity Plan Submission | Project I-TRACK</title>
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
    .lscp-grid select,.lscp-grid input { width:100%;min-width:0;padding:12px;border:1px solid #bcd3df;border-radius:10px;background:#fff;color:#13364d;font:inherit; }
    .lscp-grid input[readonly] { min-height:44px;background:#eff6f8;color:#315568;cursor:default; }
    #lscpForm fieldset { border:0;padding:0;margin:0; }
    .lscp-toolbar { display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:12px; }
    .lscp-button { margin-top:18px;padding:12px 18px;border:0;border-radius:10px;background:#176f94;color:white;font:700 .9rem Manrope,Arial,sans-serif;cursor:pointer; }
    .lscp-button:disabled { opacity:.6;cursor:wait; }
    .lscp-status { margin:16px 0;padding:12px 16px;border-radius:10px;background:#e4f5eb;color:#09613b;line-height:1.5; }
    .lscp-status.is-error { background:#ffeded;color:#a32323; }
    #lscpRecords { display:grid;gap:20px; }
    .lscp-district { min-width:0;margin-top:0;padding:20px;border:1px solid #cadfe7;border-left:4px solid #1c647e;border-radius:18px;background:linear-gradient(145deg,#f0f7fa,#f8fbfc);box-shadow:0 5px 16px #123e5b08; }
    .lscp-district h3 { margin:0 0 16px;border-bottom:1px solid #cddfe7;padding:0 0 14px;color:#123e5b; }
    .lscp-district>.lscp-school { margin:12px 0 0;background:#fff; }
    @media(max-width:720px) { #lscpRecords { gap:14px; }.lscp-district { padding:14px 12px;border-radius:14px; }.lscp-district>.lscp-school { padding:14px; } }
    .lscp-school { border:1px solid #d7e5e9;border-radius:14px;padding:18px;margin:14px 0;overflow-wrap:anywhere; }
    .lscp-school h4 { margin:0 0 12px;font-size:1rem; }
    .lscp-entry { display:grid;grid-template-columns:1.3fr .8fr 1fr;gap:12px;padding:12px 0;border-top:1px solid #e4edf0; }
    .lscp-entry small { display:block;margin-bottom:4px;color:#637c89; }
    @media(max-width:720px) { main { padding:12px; }.lscp-hero,.lscp-workspace { padding:20px; }.lscp-grid,.lscp-entry { grid-template-columns:1fr; } }
    body.lscp-page main.lscp-main { width:calc(100% - 32px);max-width:none;margin:24px auto!important;padding:0!important;background:transparent!important;border:0!important;border-radius:0!important;box-shadow:none!important; }
    .lscp-hero { display:flex;align-items:center;justify-content:space-between;gap:24px;padding:28px 30px;background:linear-gradient(120deg,#eaf5fb,#f1faf5);box-shadow:none; }
    .lscp-hero>div { position:relative;z-index:1;max-width:calc(100% - 180px); }
    .lscp-eyebrow { display:block;color:#147360;font-size:.7rem;font-weight:800;letter-spacing:.12em;text-transform:uppercase;margin-bottom:8px; }
    .lscp-hero h1 { font-size:clamp(1.7rem,3vw,2.25rem);margin:0 0 8px;line-height:1.2;max-width:1000px; }
    .lscp-hero p { margin:0;max-width:650px;font-size:.92rem; }
    .lscp-hero-icon { display:grid;place-items:center;flex:none;width:78px;height:78px;background:#fff;border:1px solid #d5e7ee;border-radius:22px;color:#177b91; }
    .lscp-hero-icon svg { width:38px;height:38px; }
    @media(max-width:720px) { .lscp-hero>div { max-width:100%; } }
    .lscp-account { gap:8px;margin-top:18px;font-size:.76rem; }
    .lscp-account>span { padding:6px 11px;border:1px solid #cfe2e7;border-radius:999px;background:#ffffffb8; }
    .lscp-stats { display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px;margin-top:18px; }
    .lscp-stat { display:flex;align-items:center;gap:14px;padding:18px 20px;border:1px solid #dbe7ec;border-radius:16px;background:#fff; }
    .lscp-stat-icon { display:grid;place-items:center;flex:none;width:42px;height:42px;border-radius:12px;background:#e6f2fb;color:#12688e;font-size:1.35rem; }
    .lscp-stat:nth-child(2) .lscp-stat-icon { color:#0d8067;background:#e5f6ee; }.lscp-stat:nth-child(3) .lscp-stat-icon { color:#7352b2;background:#f0ebfc; }
    .lscp-stat small { display:block;color:#627989;font-size:.74rem; }.lscp-stat strong { display:block;font-size:1.65rem;color:#15384f;line-height:1.25;margin-top:4px; }
    .lscp-workspace { margin-top:18px;padding:24px;box-shadow:0 6px 22px #15384f05; }
    .lscp-workspace h2 { margin:0;font-size:1.13rem; }.lscp-section-note { margin:6px 0 20px!important;font-size:.82rem; }
    .lscp-filter-grid { grid-template-columns:repeat(2,minmax(0,1fr));margin-top:18px; }
    .lscp-grid select { min-height:44px;padding:10px 12px;box-shadow:none!important; }
    .lscp-grid select:focus { outline:3px solid #cce9f0;border-color:#4e9bb2; }
    .lscp-button { display:inline-flex;align-items:center;justify-content:center;gap:7px;margin-top:18px;min-height:40px;padding:9px 14px!important;font-size:.79rem!important;box-shadow:none!important; }
    .lscp-button.secondary { border:1px solid #c8dce5!important;background:#f8fbfd!important;color:#1d637c!important; }
    .lscp-toolbar .lscp-button { margin:0; }.lscp-toolbar { align-items:center; }
    #lscpCount { margin:12px 0 0;font-size:.76rem;color:#6a7f8d; }
    .lscp-upload { margin-top:20px;padding:20px;border:1px dashed #9fbfcd;border-radius:14px;background:#f7fbfd;display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap; }
    .lscp-upload strong { display:block;font-size:.9rem; }.lscp-upload p { margin:5px 0 0;font-size:.76rem; }.lscp-upload .lscp-button { margin:0; }
    #lscpPdfName { display:block;max-width:100%;overflow-wrap:anywhere;margin-top:8px;color:#126c62;font-size:.8rem; }
    .lscp-empty { margin-top:20px;border:1px dashed #d4e2e9;border-radius:15px;padding:30px 20px;text-align:center;background:#fafcfd; }
    .lscp-empty-icon { display:grid;place-items:center;width:54px;height:54px;margin:0 auto 12px;border-radius:16px;background:#eaf3f8;color:#40839b;font-size:1.7rem; }
    .lscp-empty h3 { margin:0;color:#23465c;font-size:1rem; }.lscp-empty p { margin:8px auto 0;max-width:480px;font-size:.82rem; }.lscp-empty .lscp-button { margin-top:16px; }
    .lscp-district h3 { display:flex;align-items:center;gap:10px;justify-content:space-between;font-size:.97rem; }
    .lscp-pill { display:inline-block;padding:4px 9px;border-radius:999px;background:#edf5f8;color:#426b7c;font-size:.68rem;font-weight:700; }
    .lscp-school-head { display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px; }.lscp-school-head h4 { margin:0; }
    .lscp-file-row { display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;padding-top:12px;font-size:.78rem; }.lscp-file-row .lscp-button { margin:0; }
    @media(max-width:720px) { body.lscp-page main.lscp-main { width:calc(100% - 24px);margin:16px auto!important; }.lscp-hero { padding:22px; }.lscp-hero-icon { display:none; }.lscp-stats { gap:8px; }.lscp-stat { padding:14px 10px;display:block; }.lscp-stat-icon { display:none; }.lscp-stat strong { font-size:1.4rem; }.lscp-stat small { font-size:.65rem; }.lscp-filter-grid { grid-template-columns:1fr; }.lscp-workspace { padding:20px; } }
    .lscp-pdf-dialog { width:calc(100vw - 40px);max-width:1400px;height:calc(100dvh - 50px);max-height:none;padding:0;border:1px solid #51778a;border-radius:18px;background:#0e2c3e;color:#fff;overflow:hidden;box-shadow:0 24px 80px #001b35aa; }
    .lscp-pdf-dialog::backdrop { background:#071c2de0;backdrop-filter:blur(5px); }
    .lscp-pdf-dialog[open] { display:flex;flex-direction:column; }
    .lscp-pdf-dialog header { display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 22px;background:#12384d; }
    .lscp-pdf-dialog h2 { margin:0;font-size:1.2rem;color:#fff; }
    .lscp-pdf-dialog header p { margin:4px 0 0;font-size:.8rem;color:#cfdee7; }
    .lscp-pdf-dialog iframe { flex:1;min-height:120px;width:100%;border:0;background:#253744; }
    .lscp-pdf-tools { flex:none;padding:14px 22px;background:#102f42; }
    .lscp-pdf-tools p { margin:0 0 10px;color:#d7e7ee;font-size:.8rem;line-height:1.5; }
    .lscp-pdf-tools .lscp-pdf-actions { display:flex;align-items:center;flex-wrap:wrap;gap:10px; }
    .lscp-pdf-dialog .lscp-button { color:#fff!important;background:#176f91!important;border:1px solid #558c9f!important; }
    .lscp-pdf-dialog .lscp-button:disabled { opacity:.5;cursor:not-allowed; }
    .lscp-pdf-dialog [hidden] { display:none!important; }
    #lscpEditMessage { margin-top:10px;color:#a5edd5; }
    #lscpEditMessage.is-error { color:#ffbdbd; }
    .lscp-edit-notice { display:block;margin-top:10px;font-size:.76rem;color:#536e7e; }
    @media(max-width:720px) { .lscp-pdf-dialog { width:calc(100vw - 12px);height:calc(100dvh - 16px);border-radius:12px; }.lscp-pdf-tools,.lscp-pdf-dialog header { padding:12px; } }
  </style>
</head>
<body class="lscp-page">
  <nav class="nav-menu" aria-label="Principal navigation">
    <button class="nav-item" type="button" onclick="window.location.href='adm-request.html'">FLP Request Form</button>
    <button class="nav-item" type="button" onclick="window.location.href='learner.html'">Learner Record</button>
    <button class="nav-item" type="button" onclick="window.location.href='admin-students.html'">Student Dashboard</button>
    <button class="nav-item" type="button" onclick="window.location.href='lscp-submission.html'">LSCP Submission</button>
    <button class="nav-item" type="button" onclick="window.location.href='reports.html'">School Reports</button>
    <button class="nav-item" type="button" onclick="window.location.href='account.html'">My Account</button>
  </nav>
  <main class="lscp-main">
    <section class="lscp-hero itrack-abstract-hero itrack-abstract-students" aria-labelledby="lscp-title">
      <div>
      <h1 id="lscp-title">Learning and Service Continuity Plan Submission</h1>
      <p id="lscpSubtitle">Submit your school’s LSCP PDF and keep your submission in one place.</p>
      </div>
    </section>
    <div class="lscp-account"><span>School: <span id="lscpSchool">Loading…</span></span><span>District: <span id="lscpDistrict">Loading…</span></span></div>
    <section class="lscp-stats" aria-label="Submission overview">
      <div class="lscp-stat"><span class="lscp-stat-icon" aria-hidden="true">▤</span><div><small>Submissions</small><strong id="lscpTotalSubmissions">0</strong></div></div>
      <div class="lscp-stat"><span class="lscp-stat-icon" aria-hidden="true">◇</span><div><small>Districts represented</small><strong id="lscpDistrictCount">0</strong></div></div>
      <div class="lscp-stat"><span class="lscp-stat-icon" aria-hidden="true">⌂</span><div><small>Schools represented</small><strong id="lscpSchoolCount">0</strong></div></div>
    </section>
    <div id="lscpStatus" class="lscp-status" role="status" aria-live="polite" hidden></div>
    <section id="lscpPrincipalSection" class="lscp-workspace" aria-labelledby="lscp-form-title" hidden>
      <h2 id="lscp-form-title">Submit your LSCP</h2>
      <p class="lscp-section-note">Select a district to see its schools. Confirm your assigned school details, then attach the PDF document. Submissions must match your account’s assigned school.</p>
      <p>School year: <strong id="lscpYear">—</strong> · You may replace your PDF within 24 hours of the original submission. After that, editing is locked.</p>
      <form id="lscpForm" novalidate>
        <fieldset id="lscpFields" disabled><div class="lscp-grid">
          <label for="lscpDistrictSelect">District<select id="lscpDistrictSelect" required><option value="">Select district</option></select></label>
          <label for="lscpSchoolNameSelect">School Name<select id="lscpSchoolNameSelect" required><option value="">Select school name</option></select></label>
          <label for="lscpSchoolIdSelect">School ID<input id="lscpSchoolIdSelect" type="text" readonly placeholder="Filled automatically after choosing a school" aria-describedby="lscpSchoolIdHelp"><small id="lscpSchoolIdHelp">Automatically filled from the selected school.</small></label>
        </div>
        <div class="lscp-upload"><div><strong>LSCP document</strong><p id="lscpPdfHelp">PDF only · Maximum file size: 10 MB</p><span id="lscpPdfName" role="status">No PDF selected</span></div><button id="lscpChoosePdf" class="lscp-button secondary" type="button"><span aria-hidden="true">↑</span> Upload PDF</button><input id="lscpPdfInput" name="document" type="file" accept=".pdf,application/pdf" aria-label="Select LSCP PDF document" aria-describedby="lscpPdfHelp" required hidden></div>
        <button id="lscpSubmit" class="lscp-button" type="submit">Submit LSCP</button></fieldset>
      </form>
      <a class="lscp-back" href="/admin-students.html">← Back to Student Dashboard</a>
    </section>
    <section id="lscpAdminSection" class="lscp-workspace" aria-labelledby="lscp-admin-title" hidden>
      <div class="lscp-toolbar"><h2 id="lscp-admin-title">Find a submission</h2><button id="lscpClearFilters" class="lscp-button secondary" type="button">Clear filters</button></div>
      <p class="lscp-section-note">Choose a district or school to narrow the list. Leave both at “All” to view every submission.</p>
      <div class="lscp-grid lscp-filter-grid">
        <label for="lscpFilterDistrict">District<select id="lscpFilterDistrict" data-optional><option value="">All districts</option></select></label>
        <label for="lscpFilterSchool">School<select id="lscpFilterSchool" data-optional><option value="">All schools</option></select></label>
      </div>
    </section>
    <section class="lscp-workspace" aria-labelledby="lscp-records-title">
      <div class="lscp-toolbar"><h2 id="lscp-records-title">Submission directory</h2><button id="lscpRefresh" class="lscp-button secondary" type="button"><span aria-hidden="true">↻</span> Refresh</button></div>
      <p id="lscpCount" role="status">Loading submissions…</p>
      <div id="lscpRecords"></div>
    </section>
  </main>
  <dialog id="lscpPdfDialog" class="lscp-pdf-dialog" aria-labelledby="lscpPdfTitle">
    <header><div><h2 id="lscpPdfTitle">LSCP document</h2><p id="lscpPdfSchool"></p></div><button id="lscpPdfClose" class="lscp-button" type="button">Close</button></header>
    <iframe id="lscpPdfFrame" title="Full LSCP PDF preview"></iframe>
    <div class="lscp-pdf-tools"><p id="lscpEditDeadline"></p><p id="lscpEditInstructions">To change text or layout, download the PDF and edit it in your PDF editor, or edit the original document and export a new PDF. Upload the revised PDF here before the deadline.</p>
      <div class="lscp-pdf-actions"><a id="lscpPreviewDownload" class="lscp-button" data-no-loader="true">↓ Download PDF</a><a id="lscpPreviewOpen" class="lscp-button" target="_blank" rel="noopener" data-no-loader="true">Open PDF in new tab</a><button id="lscpEditChoose" class="lscp-button" type="button">↑ Choose revised PDF</button><button id="lscpEditSave" class="lscp-button" type="button" disabled>Save revised PDF</button><span id="lscpEditFileName">No revised PDF selected</span></div>
      <input id="lscpEditInput" type="file" accept=".pdf,application/pdf" aria-label="Choose revised LSCP PDF" data-optional hidden><p id="lscpEditMessage" role="status" aria-live="polite"></p>
    </div>
  </dialog>
  <script src="/lscp-submission.js"></script>
  <script src="/theme.js"></script>
</body>
</html>`;
