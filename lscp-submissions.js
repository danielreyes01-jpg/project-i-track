const crypto = require('crypto');

const LSCP_EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;
function getLscpEditState(row, account, now = Date.now()) {
  const start = Date.parse(row.created_at);
  const deadline = Number.isFinite(start) ? start + LSCP_EDIT_WINDOW_MS : 0;
  return { edit_deadline: deadline ? new Date(deadline).toISOString() : null, can_edit: !row.deleted_at && String(account.role).toLowerCase() === 'principal' && row.principal_user_id === account.id && !!row.document_size && now >= start && now < deadline };
}

function registerLscpSubmissions(app, { db, hasActiveAccountSession, loadDistrictSchoolReference, getActiveSchoolYear, multer, PDFDocument, ExcelJS }) {
  const uploadPdf = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 }, fileFilter: (req, file, done) => {
    if (!/\.pdf$/i.test(file.originalname || '') || file.mimetype !== 'application/pdf') return done(new Error('Only PDF files are accepted.'));
    done(null, true);
  } }).single('document');
  const key = (value) => String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  async function access(req, res, next) {
    try {
      const account = await hasActiveAccountSession(req);
      if (!account) return res.status(401).json({ message: 'Please sign in again.' });
      if (!['principal', 'admin','supervisor'].includes(String(account.role || '').toLowerCase())) return res.status(403).json({ message: 'LSCP access is limited to principals, district supervisors and administrators.' });
      if(String(account.role).toLowerCase()==='supervisor'){
        const district=loadDistrictSchoolReference().districts.find(name=>key(name)===key(account.district));
        if(!district)return res.status(403).json({message:'Your account has no valid assigned district. Please ask the administrator to update your account.'});
        req.lscpDistrict=district;
      }
      req.lscpAccount = account;
      res.setHeader('Cache-Control', 'private, no-store');
      return next();
    } catch (_) { return res.status(500).json({ message: 'Unable to verify LSCP access.' }); }
  }
  function scopedSubmissions(req) {
    let query=db('lscp_submissions').whereNull('deleted_at');
    const role=String(req.lscpAccount.role).toLowerCase();
    if(role==='principal')query=query.where({principal_user_id:req.lscpAccount.id});
    if(role==='supervisor')query=query.where({district:req.lscpDistrict});
    return query;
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
  function principalOnly(req, res, next) {
    if (String(req.lscpAccount.role).toLowerCase() !== 'principal') return res.status(403).json({ message: 'Only principals can submit an LSCP school entry.' });
    next();
  }
  function receivePdf(req, res, next) {
    uploadPdf(req, res, (error) => {
      if (error) return res.status(400).json({ message: error.code === 'LIMIT_FILE_SIZE' ? 'The PDF must be 10 MB or smaller.' : error.message || 'Unable to upload the PDF.' });
      next();
    });
  }
  app.delete('/api/lscp/submissions/:id',access,principalOnly,async(req,res)=>{
    try {
      const result=await db.transaction(async trx=>{
        const row=await trx('lscp_submissions').where({id:String(req.params.id || ''),principal_user_id:req.lscpAccount.id}).forUpdate().first();
        if(!row || row.deleted_at)return {status:404,message:'No active submission was found.'};
        if(!getLscpEditState(row,req.lscpAccount).can_edit)return {status:403,message:'Deletion is locked. The original 24-hour period has ended.'};
        await trx('lscp_submissions').where({id:row.id}).whereNull('deleted_at').update({deleted_at:new Date().toISOString()});
        return {status:200,message:'Submission removed from the active list. The PDF is retained in the database. Any re-upload must be within the original 24-hour deadline.'};
      });
      return res.status(result.status).json({message:result.message});
    }catch(_){return res.status(500).json({message:'Unable to remove this submission. Please try again.'});}
  });
  app.put('/api/lscp/submissions/:id/document', access, principalOnly, receivePdf, async (req, res) => {
    try {
      const file = req.file;
      if (!file || !file.buffer || file.buffer.subarray(0, 5).toString() !== '%PDF-') return res.status(400).json({ message: 'Please upload a valid PDF document.' });
      try { const pdf = await PDFDocument.load(file.buffer); if (!pdf.getPageCount()) throw new Error('Empty PDF'); }
      catch (_) { return res.status(400).json({ message: 'This PDF is damaged, empty, or password-protected. Upload a readable PDF document.' }); }
      const result = await db.transaction(async (trx) => {
        const row = await trx('lscp_submissions').where({ id: String(req.params.id || ''), principal_user_id: req.lscpAccount.id }).forUpdate().first();
        if (!row || row.deleted_at || !row.document_size) return { status:404, message:'No editable PDF submission was found.' };
        if (!getLscpEditState(row, req.lscpAccount).can_edit) return { status:403, message:'Editing is locked. The 24-hour editing period has ended.' };
        // Original creation time is never changed: replacing a PDF cannot restart the clock.
        let query = trx('lscp_submissions').where({ id:row.id, principal_user_id:req.lscpAccount.id });
        query = row.document_uploaded_at ? query.where({ document_uploaded_at:row.document_uploaded_at }) : query.whereNull('document_uploaded_at');
        const changed = await query.update({ document_name:String(file.originalname || 'LSCP.pdf').split(/[\\/]/).pop().slice(0,255), document_mime_type:'application/pdf', document_size:file.size, document_data:file.buffer, document_uploaded_at:new Date().toISOString() });
        return changed ? { status:200, message:'Revised LSCP PDF saved. The original 24-hour deadline is unchanged.' } : { status:409, message:'The document changed while you were editing. Refresh and try again.' };
      });
      return res.status(result.status).json({ message:result.message });
    } catch (_) { return res.status(500).json({ message:'Unable to update the LSCP PDF. Your saved document has not been replaced.' }); }
  });
  app.post('/api/lscp/submissions', access, principalOnly, (req, res, next) => {
    uploadPdf(req, res, (error) => {
      if (error) return res.status(400).json({ message: error.code === 'LIMIT_FILE_SIZE' ? 'The PDF must be 10 MB or smaller.' : error.message || 'Unable to upload the PDF.' });
      next();
    });
  }, async (req, res) => {
    try {
      const body = req.body || {};
      const selected = assignment(req.lscpAccount).find((school) => school.district === String(body.district || '').trim() && school.school_name === String(body.school_name || '').trim() && school.school_id === String(body.school_id || '').trim());
      if (!selected) return res.status(403).json({ message: 'District, School ID and School Name must match your assigned school in the school directory.' });
      const schoolYear = getActiveSchoolYear();
      if(body.school_year && String(body.school_year)!==schoolYear)return res.status(409).json({message:'The school year has changed. Refresh the page and submit for '+schoolYear+'.'});
      const file = req.file;
      if (!file || !file.buffer || file.buffer.subarray(0, 5).toString() !== '%PDF-') return res.status(400).json({ message: 'Please upload a valid PDF document. Other file formats are not accepted.' });
      try { const pdf = await PDFDocument.load(file.buffer); if (!pdf.getPageCount()) throw new Error('Empty PDF'); }
      catch (_) { return res.status(400).json({ message: 'This PDF is damaged, empty, or password-protected. Upload a readable PDF document.' }); }
      const now = new Date().toISOString();
      const document = { document_name: String(file.originalname || 'LSCP.pdf').split(/[\\/]/).pop().slice(0, 255), document_mime_type: 'application/pdf', document_size: file.size, document_data: file.buffer, document_uploaded_at: now };
      const existing = await db('lscp_submissions').where({school_year:schoolYear}).andWhere(function(){this.where({district:selected.district,school_id:selected.school_id}).orWhere({principal_user_id:req.lscpAccount.id});}).first('id', 'principal_user_id', 'document_size','created_at','district','school_id','deleted_at');
      if (existing) {
        if (existing.principal_user_id === req.lscpAccount.id && existing.district===selected.district && existing.school_id===selected.school_id && (!existing.document_size || existing.deleted_at)) {
          const deadline=Date.parse(existing.created_at)+LSCP_EDIT_WINDOW_MS;
          if(!Number.isFinite(deadline)||Date.now()>=deadline)return res.status(403).json({message:'Uploading is locked. The 24-hour period from the original submission has ended.'});
          let restore=db('lscp_submissions').where({id:existing.id});restore=existing.deleted_at?restore.where({deleted_at:existing.deleted_at}):restore.whereNull('document_data');
          const attached = await restore.update({...document,deleted_at:null});
          if (attached) return res.json({ message: 'PDF uploaded to your existing LSCP school entry. The original 24-hour deadline is unchanged.', submission: { id: existing.id } });
        }
        return res.status(409).json({ message: 'Only one LSCP submission is allowed per school/principal for ' + schoolYear + '. Use Edit / View PDF on the saved submission to replace its file within the original 24-hour period.' });
      }
      const row = { id: crypto.randomUUID(), principal_user_id: req.lscpAccount.id, submitter_name: [req.lscpAccount.firstname, req.lscpAccount.middlename, req.lscpAccount.lastname].filter(Boolean).join(' '), ...selected, school_year: schoolYear, created_at: now, ...document };
      await db('lscp_submissions').insert(row);
      return res.status(201).json({ message: 'LSCP PDF submitted successfully.', submission: { id: row.id } });
    } catch (error) {
      if (['SQLITE_CONSTRAINT', 'ER_DUP_ENTRY', '23505'].includes(error.code)) return res.status(409).json({ message: 'This school has already submitted an LSCP school entry for the current school year.' });
      return res.status(500).json({ message: 'Unable to save the LSCP school entry. Please try again.' });
    }
  });
  app.get('/api/lscp/report', access, async (req, res) => {
    try {
      const ownOnly = String(req.lscpAccount.role).toLowerCase() === 'principal';
      let query = scopedSubmissions(req);
      const district=String(req.query.district || '').trim(),schoolId=String(req.query.school_id || '').trim(),schoolYear=String(req.query.school_year || '').trim();
      if(district)query=query.where({district});if(schoolId)query=query.where({school_id:schoolId});
      if(schoolYear)query=query.where({school_year:schoolYear});
      const rows=await query.select('district','school_id','school_name','school_year','submitter_name','created_at','document_name','document_size','document_uploaded_at').orderBy('district','asc').orderBy('school_name','asc');
      const now=new Date(),buffer=await require('./lscp-report').buildLscpReport(ExcelJS,rows,{now,district:district || req.lscpDistrict || '',schoolId,schoolYear,ownOnly,scopeLabel:req.lscpDistrict?'Assigned district supervisor view':''});
      res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.attachment('LSCP-Submission-Report-'+now.toISOString().replace(/[:.]/g,'-')+'.xlsx');
      return res.send(Buffer.from(buffer));
    } catch (_) { return res.status(500).json({message:'Unable to extract the LSCP submission report. Please try again.'}); }
  });
  app.get('/api/lscp/submissions', access, async (req, res) => {
    try {
      let query = scopedSubmissions(req);
      const district = String((req.query || {}).district || '').trim(), schoolId = String((req.query || {}).school_id || '').trim();
      if (district) query = query.where({ district });
      if (schoolId) query = query.where({ school_id: schoolId });
      const submissions = await query.select('id', 'principal_user_id', 'district', 'school_id', 'school_name', 'school_year', 'submitter_name', 'created_at', 'document_name', 'document_size', 'document_uploaded_at').orderBy('district', 'asc').orderBy('school_name', 'asc').orderBy('created_at', 'desc');
      const now = Date.now();
      const withdrawn=String(req.lscpAccount.role).toLowerCase()==='principal'?await db('lscp_submissions').where({principal_user_id:req.lscpAccount.id}).whereNotNull('deleted_at').select('school_year','created_at'):[];
      return res.json({ server_time:new Date(now).toISOString(), assigned_district:req.lscpDistrict || null, active_school_year:getActiveSchoolYear(), withdrawn_submissions:withdrawn.map(row=>({school_year:row.school_year,edit_deadline:getLscpEditState(row,req.lscpAccount,now).edit_deadline})), submissions:submissions.map((row) => { const { principal_user_id, ...fields } = row; return { ...fields, ...getLscpEditState(row, req.lscpAccount, now) }; }) });
    } catch (_) { return res.status(500).json({ message: 'Unable to load LSCP school entries.' }); }
  });
  app.get('/api/lscp/submissions/:id/document', access, async (req, res) => {
    try {
      let query = scopedSubmissions(req).where({ id: String(req.params.id || '') });
      const row = await query.first('document_name', 'document_data');
      if (!row || !row.document_data) return res.status(404).json({ message: 'No PDF is available for this submission.' });
      const name = String(row.document_name || 'LSCP.pdf').replace(/[^a-zA-Z0-9._ -]/g, '_');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.type('application/pdf');
      if (req.query.inline === '1') res.setHeader('Content-Disposition', 'inline; filename="' + name + '"');
      else res.attachment(name);
      return res.send(Buffer.from(row.document_data));
    } catch (_) { return res.status(500).json({ message: 'Unable to download the LSCP PDF.' }); }
  });
}
module.exports = { registerLscpSubmissions, getLscpEditState };
