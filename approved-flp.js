const crypto = require('crypto');
// Shared authorization for principal-approved FLP enrollment. Never trust form location.
function approvedFlpQuery(db, staff) {
  const query = db('adm_requests as ar').leftJoin('users as requester', 'requester.id', 'ar.requestor_user_id')
    .where('ar.status', 'approved');
  const role = String(staff.role || '').toLowerCase();
  if (!['admin', 'teacher', 'principal'].includes(role)) return query.whereRaw('1 = 0');
  if (role !== 'admin') {
    if (!String(staff.district || '').trim() || !String(staff.school || '').trim()) return query.whereRaw('1 = 0');
    query.where('ar.district', String(staff.district).trim()).where('ar.school', String(staff.school).trim())
      .where(function () { this.where('requester.role', 'principal').orWhere('ar.requestor_user_id', staff.id); });
  }
  return query;
}

function nameTokens(value) {
  return String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean);
}
function locationKey(value) {
  return String(value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}
function approvedNameMatches(requestName, data) {
  const remaining = nameTokens(requestName);
  const first = nameTokens(data.firstname), family = nameTokens(data.family_name);
  if (!first.length || !family.length) return false;
  // First and family names must match in full, including compound names.
  // The FLP form may use either "Family, First Middle" or "First Middle Family".
  for (const token of [...first, ...family]) {
    const index = remaining.indexOf(token);
    if (index < 0) return false;
    remaining.splice(index, 1);
  }
  const middle = /^(?:n\/?a|none|-)?$/i.test(String(data.middlename || '').trim()) ? [] : nameTokens(data.middlename);
  if (remaining.length !== middle.length) return false;
  // Match full middle names first; only middle initials may expand to full names.
  const unmatched = [...middle];
  for (let index = remaining.length - 1; index >= 0; index--) {
    const exact = unmatched.indexOf(remaining[index]);
    if (exact >= 0) { remaining.splice(index, 1); unmatched.splice(exact, 1); }
  }
  return remaining.every((token) => {
    const index = unmatched.findIndex((other) => (token.length === 1 || other.length === 1) && token[0] === other[0]);
    if (index < 0) return false;
    unmatched.splice(index, 1); return true;
  });
}
function approvedMatchIssues(request, data) {
  if (!request) return ['approval'];
  const issues = [];
  if (!approvedNameMatches(request.learner_name, data)) issues.push('learner name');
  if (!locationKey(request.district) || locationKey(request.district) !== locationKey(data.district)) issues.push('district');
  if (!locationKey(request.school) || locationKey(request.school) !== locationKey(data.school)) issues.push('school');
  return issues;
}
function matchesApprovedLearner(request, data) {
  return approvedMatchIssues(request, data).length === 0;
}
function scopeLearnerQuery(query, staff, prefix = '') {
  const role = String((staff || {}).role || '').toLowerCase();
  if (role === 'admin') return query;
  const district = String((staff || {}).district || '').trim();
  const school = String((staff || {}).school || '').trim();
  if (!district || !['teacher', 'principal', 'supervisor'].includes(role)) return query.whereRaw('1 = 0');
  query.where(prefix + 'district', district);
  if (role !== 'supervisor') {
    if (!school) return query.whereRaw('1 = 0');
    query.where(prefix + 'school', school);
  }
  if (role === 'teacher') {
    if (!staff.id) return query.whereRaw('1 = 0');
    query.where(prefix + 'user_id', staff.id);
  }
  return query;
}
function flpDuplicateGuard(request) {
  const name = nameTokens(request.learner_name).sort().join('|');
  if (!name || !request.school_year || !locationKey(request.school) || !locationKey(request.district)) return null;
  return crypto.createHash('sha256').update(JSON.stringify([request.school_year, name, locationKey(request.school), locationKey(request.district)])).digest('hex');
}
function mergeApprovedFlpOptions(requests, schoolYear = '2026-2027') {
  const groups = new Map(), result = [];
  for (const request of requests) {
    const key = request.school_year === schoolYear ? flpDuplicateGuard(request) : null;
    if (!key) { result.push({ ...request }); continue; }
    if (groups.has(key)) { groups.get(key).merged_request_count += 1; continue; }
    const option = { ...request, merged_request_count: 1 };
    groups.set(key, option); result.push(option);
  }
  return result;
}
async function findActiveFlpDuplicate(db, request) {
  const key = flpDuplicateGuard(request);
  if (!key) return null;
  const rows = await db('adm_requests').where({ school_year: request.school_year }).whereIn('status', ['pending', 'approved'])
    .select('id', 'learner_name', 'school', 'district', 'school_year', 'status');
  return rows.find((row) => flpDuplicateGuard(row) === key) || null;
}
module.exports = { approvedFlpQuery, matchesApprovedLearner, scopeLearnerQuery, approvedMatchIssues, flpDuplicateGuard, mergeApprovedFlpOptions, findActiveFlpDuplicate };
