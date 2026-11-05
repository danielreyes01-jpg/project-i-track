// Shared authorization for principal-approved FLP enrollment. Never trust form location.
function approvedFlpQuery(db, staff) {
  const query = db('adm_requests as ar').leftJoin('users as requester', 'requester.id', 'ar.requestor_user_id')
    .where('ar.status', 'approved');
  if (String(staff.role || '').toLowerCase() !== 'admin') {
    if (!String(staff.district || '').trim() || !String(staff.school || '').trim()) return query.whereRaw('1 = 0');
    query.where('ar.district', String(staff.district).trim()).where('ar.school', String(staff.school).trim())
      .where(function () { this.where('requester.role', 'principal').orWhere('ar.requestor_user_id', staff.id); });
  }
  return query;
}

function matchesApprovedLearner(request, data, normalizeName) {
  return Boolean(request && normalizeName(request.learner_name) === normalizeName(data.firstname, data.middlename, data.family_name)
    && String(request.district || '').trim() === String(data.district || '').trim()
    && String(request.school || '').trim() === String(data.school || '').trim());
}
module.exports = { approvedFlpQuery, matchesApprovedLearner };
