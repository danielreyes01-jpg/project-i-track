async function buildLscpReport(ExcelJS, rows, { now = new Date(), district = '', schoolId = '', schoolYear = '', ownOnly = false,scopeLabel='' } = {}) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'Project I-TRACK'; workbook.created = now; workbook.modified = now;
  const sheet = workbook.addWorksheet('LSCP Submissions', { views:[{state:'frozen',ySplit:8}], pageSetup:{paperSize:9,orientation:'landscape',fitToPage:true,fitToWidth:1,fitToHeight:0} });
  sheet.columns = [24,16,38,16,30,42,25,25,25,24].map(width => ({width}));
  const phDate = value => { const date = new Date(value); return value && Number.isFinite(date.getTime()) ? new Date(date.getTime()+8*60*60*1000) : ''; };
  const dateFormat = 'mmm dd, yyyy hh:mm:ss AM/PM';
  sheet.mergeCells('A1:J1'); sheet.getCell('A1').value = 'LSCP Submission Report';
  sheet.getCell('A1').font = {name:'Calibri',size:20,bold:true,color:{argb:'FFFFFFFF'}};
  sheet.getCell('A1').fill = {type:'pattern',pattern:'solid',fgColor:{argb:'FF123E5B'}}; sheet.getRow(1).height = 36;
  sheet.mergeCells('A2:J2'); sheet.getCell('A2').value = 'Project I-TRACK · Division of Cebu Province';
  sheet.getCell('A3').value = 'As of (Philippine time)'; sheet.mergeCells('B3:J3'); sheet.getCell('B3').value = phDate(now); sheet.getCell('B3').numFmt = dateFormat;
  sheet.mergeCells('A4:J4'); sheet.getCell('A4').value = 'Scope: ' + (scopeLabel || (ownOnly ? 'Own submissions' : 'Administrator view')) + '; District: ' + (district || 'All districts') + '; School ID: ' + (schoolId || 'All schools') + '; School year: ' + (schoolYear || 'All years');
  const districtCount = new Set(rows.map(row => row.district)).size, schoolCount = new Set(rows.map(row => row.district+'|'+row.school_id)).size;
  sheet.mergeCells('A5:J5'); sheet.getCell('A5').value = 'Submissions: '+rows.length+'; Districts: '+districtCount+' / 58; Schools: '+schoolCount+' / 1,346';
  sheet.mergeCells('A6:J6'); sheet.getCell('A6').value = 'Source: saved LSCP submissions at extraction. All dates and times below are Philippine time (UTC+08:00).';
  const headers = ['District','School ID','School name','School year','Submitted by','PDF filename','Submitted (PH)','Last file update (PH)','Edit deadline (PH)','Editing status'];
  sheet.getRow(8).values = headers; sheet.getRow(8).height = 32;
  sheet.getRow(8).eachCell(cell => { cell.font={name:'Calibri',size:11,bold:true,color:{argb:'FFFFFFFF'}};cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FF14516E'}};cell.alignment={vertical:'middle',wrapText:true}; });
  rows.forEach((row,index) => {
    const deadline = Date.parse(row.created_at)+24*60*60*1000;
    const status = !row.document_size ? 'PDF not attached' : now.getTime() < deadline ? 'Within 24-hour window' : 'Locked after 24 hours';
    const excelRow = sheet.addRow([row.district,String(row.school_id || ''),row.school_name,row.school_year,row.submitter_name || '',row.document_name || '',phDate(row.created_at),phDate(row.document_uploaded_at),Number.isFinite(deadline)?phDate(new Date(deadline)):'',status]);
    excelRow.height = 44;
    excelRow.eachCell({includeEmpty:true},cell => { cell.font={name:'Calibri',size:11,color:{argb:'FF153950'}};cell.alignment={vertical:'top',wrapText:true};cell.fill={type:'pattern',pattern:'solid',fgColor:{argb:index%2?'FFF1F7FA':'FFFFFFFF'}};cell.border={bottom:{style:'hair',color:{argb:'FFD8E5EB'}}}; });
    [7,8,9].forEach(column => { excelRow.getCell(column).numFmt=dateFormat; }); excelRow.getCell(2).numFmt='@';
  });
  if (!rows.length) { sheet.mergeCells('A9:J9'); sheet.getCell('A9').value='No submissions match the selected scope.';sheet.getRow(9).height=26; }
  sheet.autoFilter = {from:{row:8,column:1},to:{row:Math.max(8,8+rows.length),column:10}};
  sheet.pageSetup.printTitlesRow = '1:8'; sheet.pageSetup.printArea='A1:J'+Math.max(9,8+rows.length);
  sheet.headerFooter.oddFooter = '&LProject I-TRACK&CPage &P of &N&RPhilippine time';
  for(let row=2;row<=6;row++){sheet.getRow(row).height=row===4?30:24;sheet.getRow(row).eachCell(cell=>{cell.font={name:'Calibri',size:11,color:{argb:'FF315568'}};cell.alignment={vertical:'middle',wrapText:true};});}
  return workbook.xlsx.writeBuffer();
}
module.exports = { buildLscpReport };
