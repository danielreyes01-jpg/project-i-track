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
    .lscp-upload-progress { margin:12px 0 16px;padding:12px 14px;border:1px solid #c8e0eb;border-radius:12px;background:#f2f8fc; }
    .lscp-upload-progress[hidden] { display:none!important; }
    .lscp-upload-progress progress { display:block;width:100%;height:12px;margin:0 0 8px;border:0;border-radius:999px;overflow:hidden;accent-color:#187c9b;background:#dceaf0; }
    .lscp-upload-progress progress::-webkit-progress-bar { background:#dceaf0;border-radius:999px; }
    .lscp-upload-progress progress::-webkit-progress-value { background:linear-gradient(90deg,#14516e,#20998b);border-radius:999px; }
    .lscp-upload-progress progress::-moz-progress-bar { background:#187c9b;border-radius:999px; }
    .lscp-upload-progress p { margin:0;color:#315568;font-size:.78rem;line-height:1.45; }
    .lscp-upload-progress.is-error { border-color:#e4b6b6;background:#fff4f4; }.lscp-upload-progress.is-error p { color:#a42626; }
    .lscp-grid select:disabled { opacity:1;background:#eff6f8;color:#315568;cursor:default; }
    .lscp-empty { margin-top:20px;border:1px dashed #d4e2e9;border-radius:15px;padding:30px 20px;text-align:center;background:#fafcfd; }
    .lscp-empty-icon { display:grid;place-items:center;width:54px;height:54px;margin:0 auto 12px;border-radius:16px;background:#eaf3f8;color:#40839b;font-size:1.7rem; }
    .lscp-empty h3 { margin:0;color:#23465c;font-size:1rem; }.lscp-empty p { margin:8px auto 0;max-width:480px;font-size:.82rem; }.lscp-empty .lscp-button { margin-top:16px; }
    .lscp-district h3 { display:flex;align-items:center;gap:10px;justify-content:space-between;font-size:.97rem; }
    .lscp-pill { display:inline-block;padding:4px 9px;border-radius:999px;background:#edf5f8;color:#426b7c;font-size:.68rem;font-weight:700; }
    .lscp-school-head { display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:10px; }.lscp-school-head h4 { margin:0; }
    .lscp-file-row { display:flex;flex-direction:column;align-items:stretch;gap:12px;padding-top:12px;font-size:.78rem; }.lscp-file-row .lscp-button { margin:0; }
    .lscp-file-name { display:block;overflow-wrap:anywhere; }
    .lscp-file-actions { display:flex;align-items:center;justify-content:flex-start;gap:8px;flex-wrap:wrap; }
    body.lscp-page #lscpRecords .lscp-file-actions>.lscp-button,body.lscp-page #lscpRecords .lscp-row-actions>.lscp-button,body.lscp-page #lscpPdfDialog .lscp-pdf-actions>.lscp-button { display:inline-flex;align-items:center;justify-content:center;min-height:42px!important;height:42px!important;padding:10px 16px!important;margin:0!important;line-height:1.2;text-decoration:none!important;white-space:nowrap; }
    @media(max-width:560px) { .lscp-file-actions { display:grid;grid-template-columns:repeat(2,minmax(0,1fr)); }body.lscp-page #lscpRecords .lscp-file-actions>.lscp-button { width:100%!important;min-width:0!important;min-height:44px!important;height:auto!important;padding:9px 10px!important;white-space:normal; } }
    @media(max-width:720px) { body.lscp-page main.lscp-main { width:calc(100% - 24px);margin:16px auto!important; }.lscp-hero { padding:22px; }.lscp-hero-icon { display:none; }.lscp-stats { gap:8px; }.lscp-stat { padding:14px 10px;display:block; }.lscp-stat-icon { display:none; }.lscp-stat strong { font-size:1.4rem; }.lscp-stat small { font-size:.65rem; }.lscp-filter-grid { grid-template-columns:1fr; }.lscp-workspace { padding:20px; } }
    .lscp-pdf-dialog { width:calc(100vw - 40px);max-width:1400px;height:calc(100dvh - 50px);max-height:none;padding:0;border:1px solid #d4e3e9;border-radius:18px;background:#fff;color:#153950;overflow:hidden;box-shadow:0 24px 80px #12304735;color-scheme:light; }
    .lscp-pdf-dialog::backdrop { background:#58708060;backdrop-filter:blur(4px); }
    .lscp-pdf-dialog[open] { display:flex;flex-direction:column; }
    .lscp-pdf-dialog header { display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 22px;background:#f5fafc;border-bottom:1px solid #d8e5eb; }
    .lscp-pdf-dialog h2 { margin:0;font-size:1.2rem;color:#153950; }
    .lscp-pdf-dialog header p { margin:4px 0 0;font-size:.8rem;color:#536e7e; }
    .lscp-pdf-dialog iframe { flex:1;min-height:120px;width:100%;border:0;background:#eef3f6; }
    .lscp-pdf-tools { flex:none;padding:14px 22px;background:#fff;border-top:1px solid #d8e5eb; }
    .lscp-pdf-tools p { margin:0 0 10px;color:#425f70;font-size:.8rem;line-height:1.5; }
    .lscp-pdf-tools .lscp-pdf-actions { display:flex;align-items:center;flex-wrap:wrap;gap:10px; }
    .lscp-pdf-dialog .lscp-button { color:#fff!important;background:#176f91!important;border:1px solid #558c9f!important; }
    .lscp-pdf-dialog .lscp-button:disabled { opacity:.5;cursor:not-allowed; }
    .lscp-pdf-dialog [hidden] { display:none!important; }
    #lscpEditMessage { margin-top:10px;color:#14754f; }
    #lscpEditMessage.is-error { color:#b42318; }
    body.lscp-page #lscpRecords .lscp-delete,body.lscp-page #lscpPdfDialog #lscpDeleteSubmission { background:#ae3030!important;border-color:#ae3030!important;color:#fff!important; }
    .lscp-edit-notice { display:block;margin-top:10px;font-size:.76rem;color:#536e7e; }
    @media(max-width:720px) { .lscp-pdf-dialog { width:calc(100vw - 12px);height:calc(100dvh - 16px);border-radius:12px; }.lscp-pdf-tools,.lscp-pdf-dialog header { padding:12px; } }
    .lscp-stat.lscp-progress-card { display:flex;flex-direction:row;align-items:center;gap:16px;min-width:0;padding:18px;text-align:left;min-height:148px; }
    .lscp-stats>.lscp-stat:first-child { display:flex;align-items:center;min-height:148px;padding:18px 20px;background:linear-gradient(125deg,#f1f7fd,#fff); }
    .lscp-stats:not(.has-division-charts)>.lscp-stat:first-child { min-height:96px; }
    .lscp-school-year-control { margin-left:auto;display:grid;gap:5px;font-size:.78rem;color:#315568; }
    .lscp-school-year-control[hidden] { display:none!important; }
    .lscp-school-year-control select { width:180px;max-width:100%;min-height:42px;padding:8px 12px;border:1px solid #bdd7e4;border-radius:10px;background:#fff;font:inherit;color:#153950; }
    @media(max-width:560px) { .lscp-school-year-control select { width:145px; } }
    #lscpDistrictCard { background:#f5f9ff;border-color:#cbdff4; }
    #lscpSchoolCard { background:#f4fbf7;border-color:#cbe6d9; }
    .lscp-stat.lscp-progress-card[hidden] { display:none!important; }
    .lscp-stats:not(.has-division-charts) { grid-template-columns:1fr; }
    .lscp-donut { --fill-angle:0deg;--ring-color:#1774c8;--ring-track:#cfe3f9;position:relative;display:grid;place-items:center;flex:none;width:112px;height:112px;border-radius:50%;background:conic-gradient(var(--ring-color) var(--fill-angle),var(--ring-track) 0);box-shadow:0 4px 12px #123e5b08; }
    .lscp-donut::before { content:"";position:absolute;inset:15px;border-radius:50%;background:#fff;box-shadow:0 0 0 1px #ffffffaa; }
    .lscp-donut-center { position:relative;z-index:1;display:grid;gap:3px; }
    .lscp-donut-center>span { font-size:1.32rem;line-height:1.2;font-weight:800;color:#153950;letter-spacing:-.04em; }
    .lscp-donut-center>small { color:#647e90;font-size:.65rem; }
    .lscp-donut.school-donut { --ring-color:#129466;--ring-track:#c5e9d7; }
    .lscp-progress-copy { min-width:0;width:100%; }
    .lscp-progress-copy h2 { margin:0 0 4px;font-size:.95rem;line-height:1.35;color:#153950; }
    .lscp-progress-copy p { margin:3px 0;font-size:.74rem;color:#536e7e;line-height:1.4; }
    .lscp-progress-copy strong { display:inline;font-size:1.1rem;margin:0;color:#153950; }
    .lscp-progress-copy .lscp-progress-total { font-size:1.1rem;font-weight:750;color:#153950; }
    .lscp-progress-copy .lscp-remaining-pill { display:inline-block;margin-top:6px;padding:3px 9px;border-radius:999px;background:#e9f1f6;font-size:.68rem; }
    .lscp-progress-copy .lscp-chart-scope { font-size:.65rem;color:#6a8190; }
    @media(max-width:1100px) { .lscp-stats { grid-template-columns:repeat(2,minmax(0,1fr)); }.lscp-stats>.lscp-stat:first-child { grid-column:1/-1;min-height:88px; }.lscp-stat.lscp-progress-card { gap:12px;padding:16px; }.lscp-donut { width:104px;height:104px; } }
    @media(max-width:560px) { .lscp-stats { grid-template-columns:1fr; }.lscp-stat.lscp-progress-card { padding:16px;min-height:136px; }.lscp-donut { width:104px;height:104px; } }
    .lscp-district-head { display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;padding-bottom:14px;border-bottom:1px solid #cddfe7; }
    .lscp-district-head h3 { border:0;padding:0;margin:0;gap:12px; }
    .lscp-row-actions,.lscp-directory-actions { display:flex;align-items:center;flex-wrap:wrap;gap:8px; }
    .lscp-directory-filters { margin:16px 0;padding:16px;border:1px solid #d6e5eb;border-radius:12px;background:#f5f9fb; }
    .lscp-directory-filters .lscp-filter-grid { grid-template-columns:1fr 1fr auto;align-items:end; }
    .lscp-directory-filters .lscp-button { margin:0; }
    .lscp-pagination { display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap;margin-top:18px;padding-top:16px;border-top:1px solid #d7e5eb; }
    .lscp-pagination[hidden] { display:none!important; }
    .lscp-page-controls { display:flex;gap:10px;align-items:center;flex-wrap:wrap; }
    .lscp-page-controls select { width:auto;min-width:70px;padding:8px;border:1px solid #c5dce5;border-radius:8px;background:#fff;font:inherit; }
    .lscp-pagination p,.lscp-pagination label { font-size:.78rem;color:#536e7e; }
    @media(max-width:720px) { .lscp-directory-filters .lscp-filter-grid { grid-template-columns:1fr; } }
    .lscp-school-line { display:grid;grid-template-columns:minmax(130px,1.1fr) minmax(120px,.9fr) minmax(170px,1.3fr) minmax(365px,1.5fr);gap:18px;align-items:start;padding:18px 0;border-bottom:1px solid #d8e6eb; }
    .lscp-school-line:last-child { border-bottom:0;padding-bottom:0; }
    .lscp-school-line>div { min-width:0;overflow-wrap:anywhere; }
    .lscp-school-line strong,.lscp-school-line span { display:block;font-size:.84rem;color:#153950; }
    .lscp-school-line small { display:block;margin-top:5px;font-size:.72rem;line-height:1.5;color:#627c8c; }
    .lscp-school-line .lscp-button,.lscp-district-head .lscp-button { font-size:.72rem;padding:8px 10px;white-space:normal; }
    @media(max-width:1200px) { .lscp-school-line { grid-template-columns:1fr 1fr; }.lscp-school-line>.lscp-row-actions { grid-column:1/-1; } }
    @media(max-width:560px) { .lscp-school-line { grid-template-columns:1fr;gap:10px; }.lscp-directory-actions { width:100%; } }
    /* Administrator district tables: compact rows, stable pastel district accents. */
    body.lscp-page #lscpRecords .lscp-district-table { padding:16px;background:var(--district-pastel);border-color:var(--district-border);border-left-color:var(--district-accent);border-radius:15px; }
    body.lscp-page #lscpRecords .lscp-district-table .lscp-district-head { padding-bottom:12px;margin-bottom:12px;border-color:var(--district-border); }
    body.lscp-page #lscpRecords .lscp-schools-table { width:100%!important;table-layout:fixed!important;border-collapse:separate;border-spacing:0;border:1px solid var(--district-border);border-radius:10px;overflow:hidden;background:#fff; }
    body.lscp-page #lscpRecords .lscp-schools-table th { padding:9px 10px!important;background:var(--district-heading)!important;color:#153950!important;border:0;border-bottom:1px solid var(--district-border);font-size:.72rem!important;line-height:1.3!important;text-align:left; }
    body.lscp-page #lscpRecords .lscp-schools-table th:nth-child(1) { width:23%; }body.lscp-page #lscpRecords .lscp-schools-table th:nth-child(2) { width:19%; }body.lscp-page #lscpRecords .lscp-schools-table th:nth-child(3) { width:31%; }body.lscp-page #lscpRecords .lscp-schools-table th:nth-child(4) { width:27%; }
    body.lscp-page #lscpRecords .lscp-schools-table .lscp-school-line { display:table-row!important; }
    body.lscp-page #lscpRecords .lscp-schools-table td { padding:10px!important;vertical-align:middle!important;border:0;border-bottom:1px solid #e0e9ee;background:#ffffffc9;color:#153950;font-size:.77rem!important;line-height:1.35!important; }
    body.lscp-page #lscpRecords .lscp-schools-table tr:nth-child(even) td { background:var(--district-pastel); }body.lscp-page #lscpRecords .lscp-schools-table tr:last-child td { border-bottom:0; }
    body.lscp-page #lscpRecords .lscp-schools-table strong,body.lscp-page #lscpRecords .lscp-schools-table span { font-size:.77rem;line-height:1.35; }body.lscp-page #lscpRecords .lscp-schools-table small { margin-top:3px;font-size:.67rem;line-height:1.4; }
    body.lscp-page #lscpRecords .lscp-schools-table .lscp-table-filename { overflow:hidden;text-overflow:ellipsis;white-space:nowrap; }
    body.lscp-page #lscpRecords .lscp-table-actions { display:flex;gap:6px;flex-wrap:wrap; }
    body.lscp-page #lscpRecords .lscp-schools-table .lscp-table-actions>.lscp-button { min-height:34px!important;height:34px!important;padding:7px 9px!important;font-size:.68rem!important;border-radius:8px!important;box-shadow:none!important; }
    @media(max-width:720px) { body.lscp-page #lscpRecords .lscp-schools-table thead { display:none; }body.lscp-page #lscpRecords .lscp-schools-table,body.lscp-page #lscpRecords .lscp-schools-table tbody { display:block; }body.lscp-page #lscpRecords .lscp-schools-table .lscp-school-line { display:block!important;border-bottom:1px solid var(--district-border); }body.lscp-page #lscpRecords .lscp-schools-table td { display:block;padding:7px 10px!important;border-bottom:0; }body.lscp-page #lscpRecords .lscp-schools-table td::before { content:attr(data-label);display:block;margin-bottom:3px;font-size:.62rem;font-weight:700;color:#627c8c; } }
    body.lscp-page #lscpRecords .lscp-file-actions,body.lscp-page #lscpRecords .lscp-table-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
    body.lscp-page #lscpRecords .lscp-file-actions>.lscp-icon-action,body.lscp-page #lscpRecords .lscp-row-actions>.lscp-icon-action{display:inline-flex;align-items:center;justify-content:center;width:40px!important;min-width:40px!important;max-width:40px!important;height:40px!important;min-height:40px!important;padding:0!important;margin:0!important;border-radius:11px!important;flex:0 0 40px}
    .lscp-icon-action svg{width:20px;height:20px;pointer-events:none}.lscp-icon-action:focus-visible{outline:3px solid #e9b627;outline-offset:3px}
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
    <section id="lscpStats" class="lscp-stats" aria-label="Submission overview">
      <div class="lscp-stat"><span class="lscp-stat-icon" aria-hidden="true">▤</span><div><small>Submissions</small><strong id="lscpTotalSubmissions">0</strong></div><label id="lscpSchoolYearControl" class="lscp-school-year-control" for="lscpSchoolYearSelect" hidden>School year<select id="lscpSchoolYearSelect" data-optional aria-describedby="lscpSchoolYearHelp"></select><small id="lscpSchoolYearHelp">New year added every June 1</small></label></div>
      <div id="lscpDistrictCard" class="lscp-stat lscp-progress-card" hidden><div id="lscpDistrictDonut" class="lscp-donut" role="img" aria-label="District submission progress"><div class="lscp-donut-center" aria-hidden="true"><span id="lscpDistrictPercent">0.0%</span><small>Districts</small></div></div><div class="lscp-progress-copy"><h2 class="lscp-progress-total"><strong id="lscpDistrictCount">0</strong> / 58</h2><p>Districts with submissions</p><p class="lscp-chart-scope">Current view / division target</p><p class="lscp-remaining-pill"><span id="lscpDistrictRemaining">58</span> remaining</p></div></div>
      <div id="lscpSchoolCard" class="lscp-stat lscp-progress-card" hidden><div id="lscpSchoolDonut" class="lscp-donut school-donut" role="img" aria-label="School submission progress"><div class="lscp-donut-center" aria-hidden="true"><span id="lscpSchoolPercent">0.0%</span><small>Schools</small></div></div><div class="lscp-progress-copy"><h2 class="lscp-progress-total"><strong id="lscpSchoolCount">0</strong> / 1,346</h2><p>Schools with submissions</p><p class="lscp-chart-scope">Current view / division target</p><p class="lscp-remaining-pill"><span id="lscpSchoolRemaining">1,346</span> remaining</p></div></div>
    </section>
    <div id="lscpStatus" class="lscp-status" role="status" aria-live="polite" hidden></div>
    <p id="lscpHistoricalNotice" class="lscp-status" hidden></p>
    <p id="lscpSubmissionLimitNotice" class="lscp-status" role="status" hidden></p>
    <section id="lscpPrincipalSection" class="lscp-workspace" aria-labelledby="lscp-form-title" hidden>
      <h2 id="lscp-form-title">Submit your LSCP</h2>
      <p class="lscp-section-note">District, School Name and School ID are filled automatically from your registered account. Attach your LSCP PDF to submit. If these details are incorrect, have your account assignment corrected before submitting.</p>
      <p>School year: <strong id="lscpYear">—</strong> · Only one submission is allowed per school/principal per school year. You may replace its PDF within 24 hours of the original submission. After that, editing and re-uploading are locked.</p>
      <form id="lscpForm" novalidate>
        <fieldset id="lscpFields" disabled><div class="lscp-grid">
          <label for="lscpDistrictSelect">District<select id="lscpDistrictSelect" required><option value="">Select district</option></select></label>
          <label for="lscpSchoolNameSelect">School Name<select id="lscpSchoolNameSelect" required><option value="">Select school name</option></select></label>
          <label for="lscpSchoolIdSelect">School ID<input id="lscpSchoolIdSelect" type="text" readonly placeholder="Your registered School ID" aria-describedby="lscpSchoolIdHelp"><small id="lscpSchoolIdHelp">Automatically filled from your registered school.</small></label>
        </div>
        <div class="lscp-upload"><div><strong>LSCP document</strong><p id="lscpPdfHelp">PDF only · Maximum file size: 10 MB</p><span id="lscpPdfName" role="status">No PDF selected</span></div><button id="lscpChoosePdf" class="lscp-button secondary" type="button"><span aria-hidden="true">↑</span> Upload PDF</button><input id="lscpPdfInput" name="document" type="file" accept=".pdf,application/pdf" aria-label="Select LSCP PDF document" aria-describedby="lscpPdfHelp" required hidden></div>
        <div id="lscpUploadProgress" class="lscp-upload-progress" hidden><progress id="lscpUploadProgressBar" max="100" value="0" aria-label="PDF upload progress"></progress><p id="lscpUploadProgressText" role="status" aria-live="polite"></p></div>
        <button id="lscpSubmit" class="lscp-button" type="submit">Submit LSCP</button></fieldset>
      </form>
      <a class="lscp-back" href="/admin-students.html">← Back to Student Dashboard</a>
    </section>
    <section class="lscp-workspace" aria-labelledby="lscp-records-title">
      <div class="lscp-toolbar"><h2 id="lscp-records-title">Submission directory</h2><div class="lscp-directory-actions"><a id="lscpReport" class="lscp-button" href="/api/lscp/report" data-no-loader="true">↓ Submission Report (Excel)</a><button id="lscpRefresh" class="lscp-button secondary" type="button"><span aria-hidden="true">↻</span> Refresh</button></div></div>
      <div id="lscpAdminSection" class="lscp-directory-filters" aria-label="Filter submission directory" hidden>
        <div class="lscp-grid lscp-filter-grid">
          <label for="lscpFilterDistrict">District<select id="lscpFilterDistrict" data-optional><option value="">All districts</option></select></label>
          <label for="lscpFilterSchool">School<select id="lscpFilterSchool" data-optional><option value="">All schools</option></select></label>
          <button id="lscpClearFilters" class="lscp-button secondary" type="button">Clear filters</button>
        </div>
      </div>
      <p id="lscpCount" role="status">Loading submissions…</p>
      <p class="lscp-section-note">Uploaded PDFs remain stored after checking, after the 24-hour editing lock, and across school years. They are not automatically deleted.</p>
      <div id="lscpRecords"></div>
      <nav id="lscpPagination" class="lscp-pagination" aria-label="Submission pages" hidden><p id="lscpPageInfo" role="status"></p><div class="lscp-page-controls"><label for="lscpPageSize">Rows per page <select id="lscpPageSize" data-optional><option value="10">10</option><option value="25">25</option><option value="50">50</option></select></label><button id="lscpPrevPage" class="lscp-button secondary" type="button">← Previous</button><button id="lscpNextPage" class="lscp-button secondary" type="button">Next →</button></div></nav>
    </section>
  </main>
  <dialog id="lscpPdfDialog" class="lscp-pdf-dialog" aria-labelledby="lscpPdfTitle">
    <header><div><h2 id="lscpPdfTitle">LSCP document</h2><p id="lscpPdfSchool"></p></div><button id="lscpPdfClose" class="lscp-button" type="button">Close</button></header>
    <iframe id="lscpPdfFrame" title="Full LSCP PDF preview"></iframe>
    <div class="lscp-pdf-tools"><p id="lscpEditDeadline"></p><p id="lscpEditInstructions">To change text or layout, download the PDF and edit it in your PDF editor, or edit the original document and export a new PDF. Upload the revised PDF here before the deadline.</p>
      <div class="lscp-pdf-actions"><a id="lscpPreviewDownload" class="lscp-button" data-no-loader="true">↓ Download PDF</a><button id="lscpPdfPrint" class="lscp-button" type="button">Print PDF</button><a id="lscpPreviewOpen" class="lscp-button" target="_blank" rel="noopener" data-no-loader="true">Open PDF in new tab</a><button id="lscpEditChoose" class="lscp-button" type="button">↑ Choose revised PDF</button><button id="lscpEditSave" class="lscp-button" type="button" disabled>Save revised PDF</button><button id="lscpDeleteSubmission" class="lscp-button lscp-delete" type="button" hidden>Delete submission</button><span id="lscpEditFileName">No revised PDF selected</span></div>
      <input id="lscpEditInput" type="file" accept=".pdf,application/pdf" aria-label="Choose revised LSCP PDF" data-optional hidden><div id="lscpEditProgress" class="lscp-upload-progress" hidden><progress id="lscpEditProgressBar" max="100" value="0" aria-label="Revised PDF upload progress"></progress><p id="lscpEditProgressText" role="status" aria-live="polite"></p></div><p id="lscpEditMessage" role="status" aria-live="polite"></p>
    </div>
  </dialog>
  <script src="/lscp-submission.js"></script>
  <script src="/theme.js"></script>
</body>
</html>`;
