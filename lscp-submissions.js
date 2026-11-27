const crypto = require('crypto');

function registerLscpSubmissions(app, { db, hasActiveAccountSession, loadDistrictSchoolReference, getActiveSchoolYear }) {
  const key = (value) => String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  async function access(req, res, next) {
    try {
      const account = await hasActiveAccountSession(req);
      if (!account) return res.status(401).json({ message: 'Please sign in again.' });
      if (!['principal', 'admin'].includes(String(account.role || '').toLowerCase())) return res.status(403).json({ message: 'LSCP access is limited to principals and administrators.' });
      req.lscpAccount = account;
      res.setHeader('Cache-Control', 'private, no-store');
      return next();
    } catch (_) { return res.status(500).json({ message: 'Unable to verify LSCP access.' }); }
  }
  function assignment(account) {
    const reference = loadDistrictSchoolReference();
    const district = reference.districts.find((name) => key(name) === key(account.district));
    if (!district || !key(account.school)) return [];
    return (reference.schoolsByDistrict[district] || []).filter((school) => key(school.name) === key(account.school))
      .map((school) => ({ district, school_name: school.name, school_id: String(school.id || account.school_id || '').trim() }))
      .filter((school) => school.school_id);
  }
  app.get('/api/lscp/options', access, (req, res) => {
    if (String(req.lscpAccount.role).toLowerCase() !== 'principal') return res.status(403).json({ message: 'Only principals can submit an LSCP school entry.' });
    try {
      const schools = assignment(req.lscpAccount);
      return res.json({ schools, school_year: getActiveSchoolYear(), message: schools.length ? '' : 'Your assigned district, school and school ID could not be matched to the school directory. Please ask the administrator to check your account assignment.' });
    } catch (_) { return res.status(503).json({ message: 'The school directory is unavailable. Please try again later.' }); }
  });
  app.post('/api/lscp/submissions', access, async (req, res) => {
    if (String(req.lscpAccount.role).toLowerCase() !== 'principal') return res.status(403).json({ message: 'Only principals can submit an LSCP school entry.' });
    try {
      const body = req.body || {};
      const selected = assignment(req.lscpAccount).find((school) => school.district === String(body.district || '').trim() && school.school_name === String(body.school_name || '').trim() && school.school_id === String(body.school_id || '').trim());
      if (!selected) return res.status(403).json({ message: 'District, School ID and School Name must match your assigned school in the school directory.' });
      const schoolYear = getActiveSchoolYear();
      const existing = await db('lscp_submissions').where({ district: selected.district, school_id: selected.school_id, school_year: schoolYear }).first('id');
      if (existing) return res.status(409).json({ message: 'This school already has an LSCP school entry for ' + schoolYear + '. It is available in the administrator submission view.' });
      const row = { id: crypto.randomUUID(), principal_user_id: req.lscpAccount.id, submitter_name: [req.lscpAccount.firstname, req.lscpAccount.middlename, req.lscpAccount.lastname].filter(Boolean).join(' '), ...selected, school_year: schoolYear, created_at: new Date().toISOString() };
      await db('lscp_submissions').insert(row);
      return res.status(201).json({ message: 'LSCP school entry submitted successfully.', submission: row });
    } catch (error) {
      if (['SQLITE_CONSTRAINT', 'ER_DUP_ENTRY', '23505'].includes(error.code)) return res.status(409).json({ message: 'This school has already submitted an LSCP school entry for the current school year.' });
      return res.status(500).json({ message: 'Unable to save the LSCP school entry. Please try again.' });
    }
  });
  app.get('/api/lscp/submissions', access, async (req, res) => {
    try {
      let query = db('lscp_submissions');
      if (String(req.lscpAccount.role).toLowerCase() === 'principal') query = query.where({ principal_user_id: req.lscpAccount.id });
      const district = String((req.query || {}).district || '').trim(), schoolId = String((req.query || {}).school_id || '').trim();
      if (district) query = query.where({ district });
      if (schoolId) query = query.where({ school_id: schoolId });
      const submissions = await query.select('id', 'district', 'school_id', 'school_name', 'school_year', 'submitter_name', 'created_at').orderBy('district', 'asc').orderBy('school_name', 'asc').orderBy('created_at', 'desc');
      return res.json({ submissions });
    } catch (_) { return res.status(500).json({ message: 'Unable to load LSCP school entries.' }); }
  });
}
module.exports = { registerLscpSubmissions };
