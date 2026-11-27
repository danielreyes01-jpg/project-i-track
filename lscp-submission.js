(function () {
  const element = (id) => document.getElementById(id);
  const district = element('lscpDistrictSelect'), schoolId = element('lscpSchoolIdSelect'), schoolName = element('lscpSchoolNameSelect');
  const districtFilter = element('lscpFilterDistrict'), schoolFilter = element('lscpFilterSchool');
  const submit = element('lscpSubmit'), refresh = element('lscpRefresh');
  let schools = [], submissions = [], role = '', saving = false;
  function message(text, error = false) {
    const status = element('lscpStatus'); status.hidden = !text; status.textContent = text || ''; status.classList.toggle('is-error', error);
  }
  async function request(url, options) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload) throw new Error(payload && payload.message || 'Unable to complete this request. Please sign in again or retry.');
    return payload;
  }
  function options(select, entries, placeholder, selected) {
    select.replaceChildren(new Option(placeholder, ''));
    entries.forEach(([value, label]) => select.add(new Option(label, value)));
    if (entries.some(([value]) => value === selected)) select.value = selected;
    else if (entries.length === 1 && role === 'principal') select.value = entries[0][0];
  }
  function syncSchoolOptions() {
    const scoped = schools.filter((school) => school.district === district.value);
    options(schoolId, scoped.map((school) => [school.school_id, school.school_id]), 'Select school ID', schoolId.value);
    options(schoolName, scoped.map((school) => [school.school_id, school.school_name]), 'Select school name', schoolId.value);
  }
  district.addEventListener('change', syncSchoolOptions);
  schoolId.addEventListener('change', () => { schoolName.value = schoolId.value; });
  schoolName.addEventListener('change', () => { schoolId.value = schoolName.value; });
  function time(value) {
    const date = new Date(value);
    return value && !Number.isNaN(date.getTime()) ? new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' }).format(date) + ' (PH)' : '—';
  }
  function node(tag, text, className) {
    const item = document.createElement(tag); if (text != null) item.textContent = text; if (className) item.className = className; return item;
  }
  function populateFilters() {
    const selectedDistrict = districtFilter.value, selectedSchool = schoolFilter.value;
    const districts = [...new Set(submissions.map((row) => row.district))].sort();
    options(districtFilter, districts.map((value) => [value, value]), 'All districts', selectedDistrict);
    const visible = submissions.filter((row) => !districtFilter.value || row.district === districtFilter.value);
    const schoolMap = new Map(visible.map((row) => [row.school_id, row.school_id + ' — ' + row.school_name]));
    options(schoolFilter, [...schoolMap.entries()].sort((a, b) => a[1].localeCompare(b[1])), 'All schools', selectedSchool);
  }
  function render() {
    const rows = submissions.filter((row) => role !== 'admin' || ((!districtFilter.value || row.district === districtFilter.value) && (!schoolFilter.value || row.school_id === schoolFilter.value)));
    const groups = new Map();
    rows.forEach((row) => {
      if (!groups.has(row.district)) groups.set(row.district, new Map());
      const schoolKey = row.school_id + '|' + row.school_name, group = groups.get(row.district);
      if (!group.has(schoolKey)) group.set(schoolKey, []);
      group.get(schoolKey).push(row);
    });
    const records = element('lscpRecords'); records.replaceChildren();
    let schoolCount = 0;
    groups.forEach((schoolGroups, name) => {
      const section = node('section', null, 'lscp-district'); section.appendChild(node('h3', name));
      schoolGroups.forEach((entries) => {
        schoolCount += 1; const school = node('section', null, 'lscp-school'); school.appendChild(node('h4', entries[0].school_id + ' — ' + entries[0].school_name));
        entries.forEach((entry) => {
          const details = node('div', null, 'lscp-entry');
          [['Submitted by', entry.submitter_name || 'Principal'], ['School year', entry.school_year], ['Submitted', time(entry.created_at)]].forEach(([label, value]) => { const field = node('div'); field.append(node('small', label), node('span', value)); details.appendChild(field); });
          school.appendChild(details);
        }); section.appendChild(school);
      }); records.appendChild(section);
    });
    element('lscpCount').textContent = rows.length + ' submission(s) · ' + groups.size + ' district(s) · ' + schoolCount + ' school(s)';
    if (!rows.length) records.appendChild(node('p', 'No LSCP school entries found for this view.'));
  }
  async function loadSubmissions() {
    refresh.disabled = true;
    try { const data = await request('/api/lscp/submissions'); submissions = Array.isArray(data.submissions) ? data.submissions : []; if (role === 'admin') populateFilters(); render(); }
    catch (error) { message(error.message, true); element('lscpCount').textContent = 'Unable to load submissions.'; }
    finally { refresh.disabled = false; }
  }
  districtFilter.addEventListener('change', () => { schoolFilter.value = ''; populateFilters(); render(); });
  schoolFilter.addEventListener('change', render);
  refresh.addEventListener('click', loadSubmissions);
  element('lscpForm').addEventListener('submit', async (event) => {
    event.preventDefault(); if (saving) return;
    const selected = schools.find((school) => school.district === district.value && school.school_id === schoolId.value && school.school_id === schoolName.value);
    if (!selected) { message('Select a matching District, School ID and School Name.', true); district.focus(); return; }
    saving = true; submit.disabled = true; submit.textContent = 'Submitting…'; message('');
    try {
      const result = await request('/api/lscp/submissions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ district: selected.district, school_id: selected.school_id, school_name: selected.school_name }) });
      message(result.message); await loadSubmissions();
    } catch (error) { message(error.message, true); }
    finally { saving = false; submit.disabled = false; submit.textContent = 'Submit school details'; }
  });
  (async () => {
    try {
      const session = await request('/api/auth/me'), user = session.user || {}; role = String(user.role || '').toLowerCase();
      if (!['principal', 'admin'].includes(role)) { window.location.replace('/index.html'); return; }
      element('lscpSchool').textContent = role === 'admin' ? 'All schools' : user.school || 'Not assigned';
      element('lscpDistrict').textContent = role === 'admin' ? 'All districts' : user.district || 'Not assigned';
      element('lscpAdminSection').hidden = role !== 'admin'; element('lscpPrincipalSection').hidden = role !== 'principal';
      if (role === 'admin') { element('lscpSubtitle').textContent = 'Review principal submissions grouped by district and school.'; }
      else {
        const data = await request('/api/lscp/options'); schools = Array.isArray(data.schools) ? data.schools : [];
        element('lscpYear').textContent = data.school_year || '—';
        options(district, [...new Set(schools.map((school) => school.district))].map((name) => [name, name]), 'Select district'); syncSchoolOptions();
        element('lscpFields').disabled = !schools.length;
        if (!schools.length) message(data.message || 'Your assigned school could not be matched to the directory.', true);
      }
      await loadSubmissions();
    } catch (error) { message(error.message, true); element('lscpCount').textContent = 'Unable to initialize LSCP submissions.'; }
  })();
})();
