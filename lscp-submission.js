(function () {
  const element = (id) => document.getElementById(id);
  const district = element('lscpDistrictSelect'), schoolId = element('lscpSchoolIdSelect'), schoolName = element('lscpSchoolNameSelect');
  const districtFilter = element('lscpFilterDistrict'), schoolFilter = element('lscpFilterSchool');
  const submit = element('lscpSubmit'), refresh = element('lscpRefresh');
  const pdfInput = element('lscpPdfInput');
  let schools = [], directorySchools = [], submissions = [], withdrawnSubmissions = [], role = '', saving = false, pdfFile = null;
  let currentPage = 1, pageSize = 10;
  let activeSchoolYear = '', selectedSchoolYear = '';
  let assignedDistrict = '';
  const schoolYearSelect=element('lscpSchoolYearSelect');
  function calendarSchoolYear(date = new Date(Date.now()+serverOffset)) {
    const parts=new Intl.DateTimeFormat('en-US',{timeZone:'Asia/Manila',year:'numeric',month:'numeric'}).formatToParts(date);
    const year=Number(parts.find(part=>part.type==='year').value),month=Number(parts.find(part=>part.type==='month').value),start=month>=6?year:year-1;
    return start+'-'+(start+1);
  }
  function populateSchoolYears(nextActive) {
    const oldActive=activeSchoolYear;activeSchoolYear=nextActive || activeSchoolYear || calendarSchoolYear();
    if(!selectedSchoolYear || (oldActive && oldActive!==activeSchoolYear && selectedSchoolYear===oldActive))selectedSchoolYear=activeSchoolYear;
    const end=Number(activeSchoolYear.slice(0,4)),years=new Set();
    for(let start=2026;start<=end;start++)years.add(start+'-'+(start+1));
    [...submissions,...withdrawnSubmissions].forEach(row=>{const value=String(row.school_year || ''),start=Number(value.slice(0,4));if(/^\d{4}-\d{4}$/.test(value)&&Number(value.slice(5))===start+1&&start<=end)years.add(value);});
    years.add(activeSchoolYear);options(schoolYearSelect,[...years].sort().reverse().map(year=>[year,year]),'Select school year',selectedSchoolYear);
    selectedSchoolYear=schoolYearSelect.value || activeSchoolYear;element('lscpYear').textContent=activeSchoolYear;
  }
  schoolYearSelect.addEventListener('change',()=>{selectedSchoolYear=schoolYearSelect.value || activeSchoolYear;currentPage=1;render();});
  let serverOffset = 0, previewEntry = null, revisedPdf = null, replacing = false, editTimer = null, previewTrigger = null;
  const pdfDialog = element('lscpPdfDialog'), editInput = element('lscpEditInput');
  function editable(entry) { return role === 'principal' && entry.can_edit === true && Date.now() + serverOffset < Date.parse(entry.edit_deadline); }
  function updateEditControls() {
    if (!previewEntry) return;
    const canEdit = editable(previewEntry);
    element('lscpEditChoose').hidden = !canEdit; element('lscpEditSave').hidden = !canEdit;
    element('lscpDeleteSubmission').hidden=role!=='principal';element('lscpDeleteSubmission').disabled=replacing || !canEdit;
    element('lscpDeleteSubmission').title=canEdit?'Delete within the original 24-hour window':'Deletion is disabled after the original 24-hour deadline. The PDF remains stored.';
    element('lscpEditFileName').hidden = !canEdit; element('lscpEditInstructions').hidden = !canEdit;
    element('lscpEditChoose').disabled = replacing; element('lscpEditSave').disabled = replacing || !revisedPdf || !canEdit;
    editInput.disabled=replacing;
    element('lscpEditDeadline').textContent = canEdit ? 'Editing available until ' + time(previewEntry.edit_deadline) + '. Replacing the file will not extend this deadline.' : role !== 'principal' ? 'Read-only '+(role==='supervisor'?'assigned-district':'administrator')+' preview · Only the submitting principal can change the PDF during its first 24 hours.' : 'Editing locked · The 24-hour period from the original submission has ended. You can still view and download your PDF.';
  }
  function closePreview() {
    if (replacing) return;
    pdfDialog.close(); element('lscpPdfFrame').onload=null; element('lscpPdfFrame').src = 'about:blank';
    resetUploadProgress('lscpEdit');
    window.clearInterval(editTimer); editTimer = null; previewEntry = null; revisedPdf = null; editInput.value = '';
    if (previewTrigger) previewTrigger.focus();
  }
  function printCurrentPdf() {
    try { const frame=element('lscpPdfFrame'); frame.contentWindow.focus(); frame.contentWindow.print(); }
    catch (_) { element('lscpEditMessage').textContent='Use the print icon in the PDF viewer, or open the PDF in a new tab to print.'; }
  }
  element('lscpPdfPrint').addEventListener('click', printCurrentPdf);
  function openPreview(entry, trigger, printRequested = false) {
    if (pdfDialog.open) return;
    previewEntry = entry; previewTrigger = trigger; revisedPdf = null; editInput.value = '';
    element('lscpEditFileName').textContent = 'No revised PDF selected'; element('lscpEditMessage').textContent = '';
    resetUploadProgress('lscpEdit');
    element('lscpPdfSchool').textContent = entry.school_name + ' · ' + entry.district;
    const url = '/api/lscp/submissions/' + encodeURIComponent(entry.id) + '/document';
    element('lscpPdfFrame').src = url + '?inline=1&v=' + encodeURIComponent(entry.document_uploaded_at || entry.created_at) + '#view=FitH';
    element('lscpPreviewDownload').href = url; element('lscpPreviewDownload').download = entry.document_name;
    element('lscpPreviewOpen').href = url + '?inline=1';
    updateEditControls(); pdfDialog.showModal(); editTimer = window.setInterval(updateEditControls, 1000);
    element('lscpPdfFrame').onload = printRequested ? () => { element('lscpPdfFrame').onload=null; printCurrentPdf(); } : null;
  }
  element('lscpPdfClose').addEventListener('click', closePreview);
  async function deleteSubmission(entry,button) {
    if(replacing || saving)return;
    if(!editable(entry)){message('Deletion is locked. The original 24-hour period has ended.',true);render();return;}
    if(!window.confirm('Remove the LSCP submission for '+entry.school_name+' ('+entry.school_year+') from the active list? The PDF will be retained in the database. Re-uploading is allowed only before '+time(entry.edit_deadline)+'.'))return;
    replacing=true;button.disabled=true;updateEditControls();
    try {
      const result=await request('/api/lscp/submissions/'+encodeURIComponent(entry.id),{method:'DELETE'});
      replacing=false;if(pdfDialog.open)closePreview();
      resetUploadProgress('lscpUpload');resetUploadProgress('lscpEdit');
      pdfFile=null;pdfInput.value='';element('lscpPdfName').textContent='No PDF selected';
      revisedPdf=null;editInput.value='';element('lscpEditFileName').textContent='No revised PDF selected';
      message(result.message);await loadSubmissions();
    }catch(error){message(error.message,true);if(pdfDialog.open)element('lscpEditMessage').textContent=error.message;}
    finally{replacing=false;button.disabled=!editable(entry);updateEditControls();}
  }
  element('lscpDeleteSubmission').addEventListener('click',()=>{if(previewEntry)deleteSubmission(previewEntry,element('lscpDeleteSubmission'));});
  pdfDialog.addEventListener('cancel', (event) => { event.preventDefault(); closePreview(); });
  element('lscpEditChoose').addEventListener('click', () => { updateEditControls(); if (previewEntry && editable(previewEntry) && !replacing) editInput.click(); });
  editInput.addEventListener('change', () => {
    resetUploadProgress('lscpEdit');
    const file = editInput.files && editInput.files[0]; revisedPdf = null;
    element('lscpEditMessage').textContent = ''; element('lscpEditMessage').classList.toggle('is-error', false);
    if (file && (!/\.pdf$/i.test(file.name) || (file.type && file.type !== 'application/pdf') || file.size > 10 * 1024 * 1024)) {
      editInput.value = ''; element('lscpEditMessage').textContent = 'Choose a PDF file that is 10 MB or smaller.'; element('lscpEditMessage').classList.toggle('is-error', true);
    } else revisedPdf = file || null;
    element('lscpEditFileName').textContent = revisedPdf ? revisedPdf.name : 'No revised PDF selected'; updateEditControls();
  });
  element('lscpEditSave').addEventListener('click', async () => {
    if (replacing || !previewEntry || !revisedPdf) return;
    if (!editable(previewEntry)) { updateEditControls(); return; }
    replacing = true; updateEditControls(); element('lscpEditMessage').textContent = 'Saving revised PDF…'; element('lscpEditMessage').classList.toggle('is-error', false);
    try {
      const body = new FormData(); body.append('document', revisedPdf);
      const result = await uploadPdf('/api/lscp/submissions/' + encodeURIComponent(previewEntry.id) + '/document','PUT',body,'lscpEdit');
      replacing = false; closePreview(); message(result.message); await loadSubmissions();
    } catch (error) { element('lscpEditMessage').textContent = error.message; element('lscpEditMessage').classList.toggle('is-error', true); }
    finally { replacing = false; updateEditControls(); }
  });
  element('lscpChoosePdf').addEventListener('click', () => pdfInput.click());
  pdfInput.addEventListener('change', () => {
    resetUploadProgress('lscpUpload');
    const file = pdfInput.files && pdfInput.files[0];
    if (!file) { pdfFile = null; element('lscpPdfName').textContent = 'No PDF selected'; return; }
    if (!/\.pdf$/i.test(file.name) || (file.type && file.type !== 'application/pdf') || file.size > 10 * 1024 * 1024) {
      pdfFile = null; pdfInput.value = ''; element('lscpPdfName').textContent = 'No PDF selected';
      message('Choose a PDF file that is 10 MB or smaller. Other formats are not accepted.', true); return;
    }
    pdfFile = file; element('lscpPdfName').textContent = file.name + ' · ' + Math.max(1, Math.ceil(file.size / 1024)) + ' KB'; message('');
  });
  function message(text, error = false) {
    const status = element('lscpStatus'); status.hidden = !text; status.textContent = text || ''; status.classList.toggle('is-error', error);
  }
  async function request(url, options) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options });
    const payload = await response.json().catch(() => null);
    if (!response.ok || !payload) throw new Error(payload && payload.message || 'Unable to complete this request. Please sign in again or retry.');
    return payload;
  }
  function uploadPdf(url, method, body, prefix) {
    const wrapper=element(prefix+'Progress'),bar=element(prefix+'ProgressBar'),label=element(prefix+'ProgressText');
    wrapper.hidden=false;wrapper.classList.toggle('is-error',false);wrapper.setAttribute('aria-busy','true');bar.value=0;label.textContent='Uploading PDF… 0%';
    return new Promise((resolve,reject)=>{
      const xhr=new XMLHttpRequest();let settled=false;
      const fail=text=>{if(settled)return;settled=true;wrapper.setAttribute('aria-busy','false');wrapper.classList.toggle('is-error',true);label.textContent=text;reject(new Error(text));};
      const processing=()=>{if(settled)return;bar.value=100;label.textContent='100% uploaded · Processing PDF… Please wait for confirmation.';};
      xhr.open(method,url,true);xhr.withCredentials=true;xhr.responseType='json';xhr.timeout=300000;xhr.setRequestHeader('Accept','application/json');
      xhr.upload.onprogress=event=>{
        if(settled)return;
        if(!event.lengthComputable || event.total<=0){bar.removeAttribute('value');label.textContent='Uploading PDF…';return;}
        const percentage=Math.min(100,Math.max(0,Math.floor(event.loaded/event.total*100)));bar.value=percentage;label.textContent='Uploading PDF… '+percentage+'%';if(percentage===100)processing();
      };
      xhr.upload.onload=processing;
      xhr.onload=()=>{
        const data=xhr.response;
        if(xhr.status<200 || xhr.status>=300 || !data || typeof data!=='object'){fail(data && data.message || 'PDF upload was not saved. Please refresh and try again.');return;}
        if(settled)return;settled=true;resetUploadProgress(prefix);resolve(data);
      };
      xhr.onerror=()=>fail('Connection interrupted. Refresh the submission list to check whether the PDF was saved before retrying.');
      xhr.ontimeout=()=>fail('Upload timed out. Refresh the submission list before retrying.');
      xhr.onabort=()=>fail('Upload cancelled. Refresh the submission list before retrying.');
      try{xhr.send(body);}catch(_){fail('Unable to start the PDF upload. Please try again.');}
    });
  }
  function resetUploadProgress(prefix) {
    const wrapper=element(prefix+'Progress');wrapper.hidden=true;wrapper.setAttribute('aria-busy','false');wrapper.classList.toggle('is-error',false);
    element(prefix+'ProgressBar').value=0;element(prefix+'ProgressText').textContent='';
  }
  function options(select, entries, placeholder, selected) {
    select.replaceChildren(new Option(placeholder, ''));
    entries.forEach(([value, label]) => select.add(new Option(label, value)));
    if (entries.some(([value]) => value === selected)) select.value = selected;
    else if (entries.length === 1 && role === 'principal') select.value = entries[0][0];
  }
  function syncSchoolOptions(selectedId = schoolName.value) {
    const scoped = schools.filter((school) => school.district === district.value);
    options(schoolName, scoped.map((school) => [school.school_id, school.school_name]), 'Select school name', selectedId);
    syncSchoolId();
  }
  function syncSchoolId() {
    const selected = schools.find((school) => school.district === district.value && school.school_id === schoolName.value);
    schoolId.value = selected ? selected.school_id : '';
  }
  district.addEventListener('change', () => { schoolName.value = ''; syncSchoolOptions(); });
  schoolName.addEventListener('change', syncSchoolId);
  function time(value) {
    const date = new Date(value);
    return value && !Number.isNaN(date.getTime()) ? new Intl.DateTimeFormat('en-PH', { timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short' }).format(date) + ' (PH)' : '—';
  }
  function node(tag, text, className) {
    const item = document.createElement(tag); if (text != null) item.textContent = text; if (className) item.className = className; return item;
  }
  function districtHue(name){let hash=0;for(const letter of String(name).normalize('NFKC').trim().toLowerCase())hash=(hash*31+letter.charCodeAt(0))>>>0;return hash%360;}
  function iconAction(tag, action, label, icon = action) {
    const item=node(tag,null,'lscp-button lscp-icon-action '+(action==='delete'?'lscp-delete':'secondary'));
    item.dataset.action=action;item.title=label;item.setAttribute('aria-label',label);
    const paths={download:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',view:'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12m13 0a3 3 0 1 0-6 0 3 3 0 0 0 6 0',edit:'m15 4 5 5M4 20l4-1L21 6l-5-5L3 14l-1 8Z',print:'M6 9V3h12v6M6 18H3V9h18v9h-3M6 14h12v8H6Zm11-2h1',delete:'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7'};
    const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
    for(const [key,value] of Object.entries({viewBox:'0 0 24 24',fill:'none',stroke:'currentColor','stroke-width':'1.8','stroke-linecap':'round','stroke-linejoin':'round','aria-hidden':'true',focusable:'false'}))svg.setAttribute(key,value);
    const path=document.createElementNS('http://www.w3.org/2000/svg','path');path.setAttribute('d',paths[icon]);svg.appendChild(path);item.appendChild(svg);return item;
  }
  function populateFilters() {
    const selectedDistrict = districtFilter.value, selectedSchool = schoolFilter.value;
    const districts = [...new Set(directorySchools.map((row) => row.district))].sort();
    options(districtFilter, districts.map((value) => [value, value]), 'All districts', selectedDistrict);
    if(role==='supervisor'){options(districtFilter,[[assignedDistrict,assignedDistrict]],'Assigned district',assignedDistrict);districtFilter.disabled=true;}
    const visible = directorySchools.filter((row) => !districtFilter.value || row.district === districtFilter.value);
    const schoolMap = new Map(visible.map((row) => [row.school_id, row.school_id + ' — ' + row.school_name]));
    options(schoolFilter, [...schoolMap.entries()].sort((a, b) => a[1].localeCompare(b[1])), 'All schools', selectedSchool);
  }
  function clearFilters() { currentPage=1; districtFilter.value = ''; schoolFilter.value = ''; populateFilters(); render(); }
  function reportUrl(districtValue, schoolValue) { return '/api/lscp/report?district='+encodeURIComponent(districtValue || '')+'&school_id='+encodeURIComponent(schoolValue || '')+(role==='principal'?'&school_year='+encodeURIComponent(selectedSchoolYear):''); }
  function printDistrictReport(name, rows) {
    const popup=window.open('', '_blank');
    if(!popup){message('Please allow pop-ups to print the district submission report.',true);return;}
    popup.opener=null;const doc=popup.document;doc.title='LSCP Submission Report - '+name;
    const append=(parent,tag,text)=>{const item=doc.createElement(tag);if(text!=null)item.textContent=text;parent.appendChild(item);return item;};
    const style=append(doc.head,'style','body{font:12px Arial,sans-serif;color:#153950;padding:24px}h1{font-size:22px}table{width:100%;border-collapse:collapse;margin-top:20px}th,td{padding:10px;border:1px solid #ccdfe7;text-align:left;vertical-align:top;overflow-wrap:anywhere}th{background:#edf5f8}button{padding:10px 16px;background:#14516e;color:white;border:0;border-radius:8px}@media print{button{display:none}body{padding:0}thead{display:table-header-group}tr{break-inside:avoid}}@page{size:A4 landscape;margin:12mm}');
    append(doc.body,'h1','LSCP Submission Report — '+name);append(doc.body,'p','Project I-TRACK · Division of Cebu Province');
    append(doc.body,'p','As of '+time(new Date(Date.now()+serverOffset).toISOString()));
    const print=append(doc.body,'button','Print report');print.onclick=()=>popup.print();
    const table=append(doc.body,'table'),head=append(append(table,'thead'),'tr');
    ['School','School ID','School year','Submitted by','Submitted (PH)','PDF filename'].forEach(text=>append(head,'th',text));
    const body=append(table,'tbody');rows.forEach(row=>{const tr=append(body,'tr');[row.school_name,row.school_id,row.school_year,row.submitter_name,time(row.created_at),row.document_name || 'PDF not attached'].forEach(text=>append(tr,'td',text));});
    popup.focus();popup.setTimeout(()=>popup.print(),200);
  }
  element('lscpClearFilters').addEventListener('click', clearFilters);
  function render() {
    const rows = submissions.filter((row) => role === 'principal' ? row.school_year===selectedSchoolYear : ((role!=='supervisor'||row.district===assignedDistrict) && (!districtFilter.value || row.district === districtFilter.value) && (!schoolFilter.value || row.school_id === schoolFilter.value)));
    if(role==='principal'){
      const historical=selectedSchoolYear!==activeSchoolYear;
      const saved=rows.find(row=>row.document_size || Date.now()+serverOffset>=Date.parse(row.created_at)+86400000);
      element('lscpPrincipalSection').hidden=historical || !!saved;element('lscpHistoricalNotice').hidden=!historical;
      element('lscpSubmissionLimitNotice').hidden=historical || !saved;
      element('lscpSubmissionLimitNotice').textContent=saved && editable(saved)?'Your LSCP is already submitted for '+selectedSchoolYear+'. Only one submission is allowed. Use Edit / View PDF below to replace the file before '+time(saved.edit_deadline)+'. Replacing the PDF does not restart the 24-hour period.':'Your LSCP submission is locked for '+selectedSchoolYear+'. The 24-hour editing period has ended. You can still view, download and print it, but cannot edit or re-upload.';
      const withdrawn=withdrawnSubmissions.find(row=>row.school_year===selectedSchoolYear);
      if(!saved && withdrawn && !historical){
        const canRestore=Date.now()+serverOffset<Date.parse(withdrawn.edit_deadline);
        element('lscpPrincipalSection').hidden=!canRestore;element('lscpSubmissionLimitNotice').hidden=false;
        element('lscpSubmissionLimitNotice').textContent=canRestore?'Your submission was removed from the active list. Its PDF is retained in the database. You may re-upload only before '+time(withdrawn.edit_deadline)+'. The original deadline does not restart.':'Your submission was removed from the active list and its PDF remains retained in the database. The original 24-hour period has ended; deletion, editing and re-uploading are locked for this school year.';
      }
      element('lscpHistoricalNotice').textContent='Viewing school year '+selectedSchoolYear+'. New submissions are accepted for the current school year '+activeSchoolYear+'.';
    }
    const totalPages=Math.max(1,Math.ceil(rows.length/pageSize));currentPage=Math.max(1,Math.min(currentPage,totalPages));
    const pageRows=role!=='principal'?rows.slice((currentPage-1)*pageSize,currentPage*pageSize):rows;
    const visibleIds=new Set(pageRows.map(row=>row.id)),visibleDistricts=new Set(pageRows.map(row=>row.district));
    element('lscpPagination').hidden=role==='principal'||rows.length<=10;
    element('lscpPrevPage').disabled=currentPage<=1;element('lscpNextPage').disabled=currentPage>=totalPages;
    element('lscpPageInfo').textContent=rows.length?'Showing '+((currentPage-1)*pageSize+1)+'–'+Math.min(currentPage*pageSize,rows.length)+' of '+rows.length+' submissions · Page '+currentPage+' of '+totalPages:'No submissions';
    const groups = new Map();
    rows.forEach((row) => {
      if (!groups.has(row.district)) groups.set(row.district, new Map());
      const schoolKey = row.school_id + '|' + row.school_name, group = groups.get(row.district);
      if (!group.has(schoolKey)) group.set(schoolKey, []);
      group.get(schoolKey).push(row);
    });
    const records = element('lscpRecords'); records.replaceChildren();
    element('lscpReport').href=reportUrl(role!=='principal'?districtFilter.value:'',role!=='principal'?schoolFilter.value:'');
    const schoolCount = new Set(rows.map(row=>row.district+'|'+row.school_id+'|'+row.school_name)).size;
    groups.forEach((schoolGroups, name) => {
      if(!visibleDistricts.has(name))return;
      const section = node('section', null, 'lscp-district');
      if(role==='admin'){
        const hue=districtHue(name);section.className+=' lscp-district-table';section.style.setProperty('--district-pastel','hsl('+hue+',65%,95%)');section.style.setProperty('--district-border','hsl('+hue+',45%,78%)');section.style.setProperty('--district-accent','hsl('+hue+',44%,39%)');section.style.setProperty('--district-heading','hsl('+hue+',58%,90%)');
      }
      const districtHead=node('div',null,'lscp-district-head'),heading = node('h3', name); heading.appendChild(node('span', schoolGroups.size + (schoolGroups.size === 1 ? ' school' : ' schools'), 'lscp-pill'));
      const tools=node('div',null,'lscp-row-actions'),download=iconAction('a','download-report','Download report for '+name,'download');download.href=reportUrl(name,role!=='principal'?schoolFilter.value:'');download.dataset.noLoader='true';
      const print=iconAction('button','print-report','Print report for '+name,'print');print.type='button';print.addEventListener('click',()=>printDistrictReport(name,[...schoolGroups.values()].flat()));tools.append(download,print);districtHead.append(heading,tools);section.appendChild(districtHead);
      let tableBody=null;
      if(role==='admin'){
        const table=node('table',null,'lscp-schools-table');table.setAttribute('aria-label',name+' school submissions');const head=node('thead'),header=node('tr');
        ['School','Submitted by','Submission','Actions'].forEach(label=>{const th=node('th',label);th.scope='col';header.appendChild(th);});head.appendChild(header);tableBody=node('tbody');table.append(head,tableBody);section.appendChild(table);
      }
      schoolGroups.forEach((entries) => {
        entries.filter(entry=>visibleIds.has(entry.id)).forEach((entry) => {
          if (role === 'principal') {
            const card=node('section',null,'lscp-school'),header=node('div',null,'lscp-school-head');
            header.append(node('h4',entry.school_name),node('span','School ID '+entry.school_id,'lscp-pill'));card.appendChild(header);
            const details=node('div',null,'lscp-entry');[['Submitted by',entry.submitter_name || 'Principal'],['School year',entry.school_year],['Submitted',time(entry.created_at)]].forEach(([label,value])=>{const field=node('div');field.append(node('small',label),node('span',value));details.appendChild(field);});card.appendChild(details);
            const actions=node('div',null,'lscp-file-row');
            if(entry.document_name && entry.document_size){
              card.appendChild(node('span',editable(entry)?'Editable until '+time(entry.edit_deadline):'Editing locked after 24 hours','lscp-edit-notice'));
              const link=iconAction('a','download','Download PDF for '+entry.school_name);link.href='/api/lscp/submissions/'+encodeURIComponent(entry.id)+'/document';link.download=entry.document_name;link.dataset.noLoader='true';
              const view=iconAction('button','view',(editable(entry)?'Edit / View PDF for ':'View PDF for ')+entry.school_name,editable(entry)?'edit':'view');view.type='button';view.addEventListener('click',()=>openPreview(entry,view));
              const print=iconAction('button','print','Print PDF for '+entry.school_name);print.type='button';print.addEventListener('click',()=>openPreview(entry,print,true));
              const buttonGroup=node('div',null,'lscp-file-actions');buttonGroup.append(link,view,print);
              const remove=iconAction('button','delete','Delete PDF for '+entry.school_name);remove.type='button';remove.disabled=!editable(entry);remove.title=editable(entry)?'Delete within the original 24-hour window':'Deletion is disabled after 24 hours. Your PDF remains stored and viewable.';remove.addEventListener('click',()=>deleteSubmission(entry,remove));buttonGroup.appendChild(remove);
              actions.append(node('span',entry.document_name,'lscp-file-name'),buttonGroup);
            }else actions.appendChild(node('span','PDF not attached to this earlier school entry.','lscp-pill'));
            card.appendChild(actions);section.appendChild(card);return;
          }
          const tableMode=role==='admin',school=node(tableMode?'tr':'div',null,'lscp-school-line'),identity=node(tableMode?'td':'div'),person=node(tableMode?'td':'div'),details=node(tableMode?'td':'div'),fileRow=node('div',null,tableMode?'lscp-row-actions lscp-table-actions':'lscp-row-actions');
          if(tableMode){identity.dataset.label='School';person.dataset.label='Submitted by';details.dataset.label='Submission';}
          identity.append(node('strong',entry.school_name),node('small','School ID '+entry.school_id));
          person.append(node('span',entry.submitter_name || 'Principal'),node('small','SY '+entry.school_year));
          const filename=node('small',entry.document_name || 'PDF not attached','lscp-table-filename');filename.title=entry.document_name || '';details.append(node('span',time(entry.created_at)),filename);
          if (entry.document_name && entry.document_size) {
            const link = iconAction('a','download','Download PDF for '+entry.school_name); link.href = '/api/lscp/submissions/' + encodeURIComponent(entry.id) + '/document'; link.download = entry.document_name; link.dataset.noLoader = 'true';
            fileRow.appendChild(link);
            const preview = iconAction('button','view','View PDF for '+entry.school_name); preview.type = 'button';
            preview.addEventListener('click', () => openPreview(entry, preview));
            fileRow.appendChild(preview);
            const printPdf=iconAction('button','print','Print PDF for '+entry.school_name);printPdf.type='button';printPdf.addEventListener('click',()=>openPreview(entry,printPdf,true));fileRow.appendChild(printPdf);
            details.appendChild(node('small','Updated: '+time(entry.document_uploaded_at)));
          } else fileRow.appendChild(node('span', 'PDF not attached to this earlier school entry.', 'lscp-pill'));
          if(tableMode){const actionsCell=node('td');actionsCell.dataset.label='Actions';actionsCell.appendChild(fileRow);school.append(identity,person,details,actionsCell);tableBody.appendChild(school);}
          else{school.append(identity,person,details,fileRow);section.appendChild(school);}
        });
      }); records.appendChild(section);
    });
    element('lscpTotalSubmissions').textContent = String(rows.length); element('lscpDistrictCount').textContent = String(groups.size); element('lscpSchoolCount').textContent = String(schoolCount);
    updateDonut('District', groups.size, 58, 'districts');
    updateDonut('School', schoolCount, 1346, 'schools');
    element('lscpCount').textContent = rows.length + (rows.length === 1 ? ' submission' : ' submissions') + ' in this view · Dates shown in Philippine time';
    if (!rows.length) {
      const filtered = role !== 'principal' && (schoolFilter.value || (role==='admin' && districtFilter.value));
      const empty = node('div', null, 'lscp-empty'); empty.append(node('span', '▤', 'lscp-empty-icon'), node('h3', filtered ? 'No matching submissions' : 'No submissions yet'), node('p', filtered ? 'Try another school, or clear the filters to see submissions in your permitted view.' : role !== 'principal' ? 'LSCP submissions will appear here when a school principal uploads a PDF.' : 'Your submitted LSCP PDF will appear here with its school details and submission date.'));
      if (filtered) { const reset = node('button', 'Clear filters', 'lscp-button secondary'); reset.type = 'button'; reset.addEventListener('click', clearFilters); empty.appendChild(reset); }
      records.appendChild(empty);
    }
  }
  function updateDonut(prefix, count, total, label) {
    const percentage = Math.min(100, Math.max(0, count / total * 100));
    const ring = element('lscp' + prefix + 'Donut');
    ring.style.setProperty('--fill-angle', (percentage * 3.6) + 'deg');
    ring.setAttribute('aria-label', count.toLocaleString('en-PH') + ' of ' + total.toLocaleString('en-PH') + ' ' + label + ' submitted in this view (' + percentage.toFixed(1) + '%)');
    element('lscp' + prefix + 'Percent').textContent = percentage.toFixed(1) + '%';
    element('lscp' + prefix + 'Remaining').textContent = Math.max(0, total - count).toLocaleString('en-PH');
  }
  async function loadSubmissions() {
    refresh.disabled = true;
    try { const data = await request('/api/lscp/submissions'); if (data.server_time && Number.isFinite(Date.parse(data.server_time))) serverOffset = Date.parse(data.server_time) - Date.now(); submissions = Array.isArray(data.submissions) ? data.submissions : []; withdrawnSubmissions=Array.isArray(data.withdrawn_submissions)?data.withdrawn_submissions:[]; if(role==='supervisor' && data.assigned_district)assignedDistrict=data.assigned_district; if (role !== 'principal') populateFilters(); else populateSchoolYears(data.active_school_year || activeSchoolYear); render(); }
    catch (error) { message(error.message, true); element('lscpCount').textContent = 'Unable to load submissions.'; }
    finally { refresh.disabled = false; }
  }
  districtFilter.addEventListener('change', () => { currentPage=1; schoolFilter.value = ''; populateFilters(); render(); });
  schoolFilter.addEventListener('change', () => { currentPage=1; render(); });
  element('lscpPrevPage').addEventListener('click',()=>{if(currentPage>1){currentPage--;render();}});
  element('lscpNextPage').addEventListener('click',()=>{currentPage++;render();});
  element('lscpPageSize').addEventListener('change',()=>{const size=Number(element('lscpPageSize').value);pageSize=[10,25,50].includes(size)?size:10;currentPage=1;render();});
  refresh.addEventListener('click', loadSubmissions);
  element('lscpForm').addEventListener('submit', async (event) => {
    event.preventDefault(); if (saving) return;
    const selected = schools.find((school) => school.district === district.value && school.school_id === schoolId.value && school.school_id === schoolName.value);
    if (!selected) { message('Select a matching District, School ID and School Name.', true); district.focus(); return; }
    if (!pdfFile) { message('Upload your LSCP document as a PDF before submitting.', true); element('lscpChoosePdf').focus(); return; }
    saving = true; submit.disabled = true;pdfInput.disabled=true;element('lscpChoosePdf').disabled=true; submit.textContent = 'Submitting…'; message('');
    try {
      const body = new FormData(); body.append('district', selected.district); body.append('school_id', selected.school_id); body.append('school_name', selected.school_name); body.append('school_year',selectedSchoolYear); body.append('document', pdfFile);
      const result = await uploadPdf('/api/lscp/submissions','POST',body,'lscpUpload');
      pdfFile = null; pdfInput.value = ''; element('lscpPdfName').textContent = 'No PDF selected'; message(result.message); await loadSubmissions();
    } catch (error) { message(error.message, true); }
    finally { saving = false; submit.disabled = false;pdfInput.disabled=false;element('lscpChoosePdf').disabled=false; submit.textContent = 'Submit LSCP'; }
  });
  (async () => {
    try {
      const session = await request('/api/auth/me'), user = session.user || {}; role = String(user.role || '').toLowerCase();
      if (!['principal', 'admin','supervisor'].includes(role)) { window.location.replace('/index.html'); return; }
      element('lscpSchool').textContent = role === 'admin' ? 'All schools' : role==='supervisor'?'Schools in assigned district':user.school || 'Not assigned';
      element('lscpDistrict').textContent = role === 'admin' ? 'All districts' : user.district || 'Not assigned';
      element('lscpAdminSection').hidden = role === 'principal'; element('lscpPrincipalSection').hidden = role !== 'principal';
      element('lscpSchoolYearControl').hidden=role!=='principal';
      element('lscpDistrictCard').hidden = role !== 'admin'; element('lscpSchoolCard').hidden = role !== 'admin';
      element('lscpStats').classList.toggle('has-division-charts', role === 'admin');
      if (role !== 'principal') {
        const reference = await request('/api/reference/district-schools');
        directorySchools = (reference.districts || []).flatMap((name) => (reference.schoolsByDistrict[name] || []).map((school) => ({ district: name, school_id: String(school.id || ''), school_name: school.name }))).filter((school) => school.school_id);
        if(role==='supervisor'){
          const districtKey=value=>String(value || '').normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
          assignedDistrict=(reference.districts || []).find(name=>districtKey(name)===districtKey(user.district)) || '';
          if(!assignedDistrict)throw new Error('Your account has no valid assigned district. Please ask the administrator to update your account.');
          directorySchools=directorySchools.filter(school=>school.district===assignedDistrict);
        }
        element('lscpSubtitle').textContent = role==='supervisor'?'Review LSCP submissions from schools in your assigned district.':'Review school LSCP documents, organized by district and school.';
      }
      else {
        const data = await request('/api/lscp/options');
        const assigned = Array.isArray(data.schools) ? data.schools : [];
        schools = assigned;
        populateSchoolYears(data.school_year || calendarSchoolYear());
        options(district, [...new Set(schools.map((school) => school.district))].map((name) => [name, name]), 'Select district', user.district);
        syncSchoolOptions(assigned[0] && assigned[0].school_id || '');
        district.disabled=true;schoolName.disabled=true;
        element('lscpFields').disabled = !schools.length;
        if (!schools.length) message(data.message || 'Your assigned school could not be matched to the directory.', true);
      }
      await loadSubmissions();
      if(role==='principal')window.setInterval(()=>{if(calendarSchoolYear()!==activeSchoolYear)loadSubmissions();else render();},60000);
    } catch (error) { message(error.message, true); element('lscpCount').textContent = 'Unable to initialize LSCP submissions.'; }
  })();
})();
