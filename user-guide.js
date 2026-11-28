(function(){
  const el=id=>document.getElementById(id);let guides=[],canUpload=false,saving=false,previewTrigger=null,activityPage=1,activityPages=1;
  const node=(tag,text,className)=>{const item=document.createElement(tag);if(text!=null)item.textContent=text;if(className)item.className=className;return item;};
  function guideIcon(isImage){
    const box=node('span',null,'guide-icon'),ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg');
    box.setAttribute('role','img');box.setAttribute('aria-label',isImage?'Image guide':'PDF guide');box.style.background=isImage?'#e1f3f8':'#fdeceb';box.style.color=isImage?'#147f9a':'#c44941';
    [['viewBox','0 0 24 24'],['width','26'],['height','26'],['fill','none'],['stroke','currentColor'],['stroke-width','1.7'],['stroke-linecap','round'],['stroke-linejoin','round']].forEach(([key,value])=>svg.setAttribute(key,value));
    const path=document.createElementNS(ns,'path');path.setAttribute('d',isImage?'M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Zm-2 14 6-6 4 4 3-3 5 5M8 7h.01':'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9l-6-6Zm0 0v6h6');svg.appendChild(path);
    if(!isImage){const text=document.createElementNS(ns,'text');[['x','6.2'],['y','17'],['fill','currentColor'],['stroke','none'],['font-size','5.3'],['font-family','Arial,sans-serif'],['font-weight','700']].forEach(([key,value])=>text.setAttribute(key,value));text.textContent='PDF';svg.appendChild(text);}
    box.appendChild(svg);return box;
  }
  function trackDownload(link){link.addEventListener('click',()=>{const token=window.crypto && window.crypto.randomUUID?window.crypto.randomUUID():Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);link.href=link.href.split('?')[0]+'?download_token='+encodeURIComponent(token);});}
  trackDownload(el('guidePreviewDownload'));
  function message(text,error=false){el('guideMessage').hidden=!text;el('guideMessage').textContent=text || '';el('guideMessage').classList.toggle('is-error',error);}
  async function request(url){const res=await fetch(url,{credentials:'same-origin',cache:'no-store'}),data=await res.json().catch(()=>null);if(!res.ok || !data)throw new Error(data && data.message || 'Unable to load user guides. Please sign in or try again.');return data;}
  function close(){el('guideDialog').close();el('guideFrame').src='about:blank';el('guideImage').removeAttribute('src');if(previewTrigger)previewTrigger.focus();}
  el('guideClose').addEventListener('click',close);el('guideDialog').addEventListener('cancel',event=>{event.preventDefault();close();});
  function render(){
    const query=el('guideSearch').value.trim().toLowerCase(),rows=guides.filter(guide=>[guide.title,guide.description,guide.document_name].join(' ').toLowerCase().includes(query)),catalog=el('guideCatalog');catalog.replaceChildren();
    el('guideCount').textContent=rows.length+(rows.length===1?' guide':' guides')+' available';
    rows.forEach(guide=>{
      const isImage=String(guide.document_mime_type || '').startsWith('image/');
      const card=node('article',null,'guide-card');card.append(guideIcon(isImage),node('h3',guide.title));if(guide.description)card.appendChild(node('p',guide.description));
      const date=new Date(guide.created_at);card.appendChild(node('small','Uploaded '+(Number.isFinite(date.getTime())?new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short'}).format(date)+' (PH)':'—')));card.appendChild(node('small',guide.document_name+' · '+Math.max(1,Math.ceil(guide.document_size/1024))+' KB'));
      if(canUpload)card.appendChild(node('small',Number(guide.download_count || 0).toLocaleString('en-PH')+' download requests'));
      const url='/api/user-guides/'+encodeURIComponent(guide.id)+'/document',actions=node('div',null,'guide-actions'),view=node('button','View guide','guide-button'),download=node('a',isImage?'↓ Download image':'↓ Download PDF','guide-button');view.type='button';download.href=url;download.download=guide.document_name;download.dataset.noLoader='true';
      trackDownload(download);
      view.addEventListener('click',()=>{previewTrigger=view;el('guidePreviewTitle').textContent=guide.title;el('guidePreviewDownload').href=url;el('guidePreviewDownload').download=guide.document_name;el('guidePreviewDownload').textContent=isImage?'↓ Download image':'↓ Download PDF';el('guideFrame').hidden=isImage;el('guideImageStage').hidden=!isImage;el('guideFrame').src=isImage?'about:blank':url+'?inline=1#view=FitH';if(isImage){el('guideImage').src=url+'?inline=1';el('guideImage').alt=guide.title;}else el('guideImage').removeAttribute('src');el('guideDialog').showModal();});actions.append(view,download);card.appendChild(actions);catalog.appendChild(card);
    });
    if(!rows.length)catalog.appendChild(node('p',query?'No guides match your search.':'No user guides have been uploaded yet.','guide-empty'));
  }
  async function load(){el('guideRefresh').disabled=true;try{const data=await request('/api/user-guides');guides=Array.isArray(data.guides)?data.guides:[];canUpload=data.can_upload===true;el('guideUploadPanel').hidden=!canUpload;el('guideUploadFields').disabled=!canUpload || saving;el('guideActivityPanel').hidden=!canUpload;render();if(canUpload){const selected=el('guideActivityFilter').value;el('guideActivityFilter').replaceChildren(new Option('All guides',''));guides.forEach(guide=>el('guideActivityFilter').add(new Option(guide.title,guide.id)));if(guides.some(guide=>guide.id===selected))el('guideActivityFilter').value=selected;await loadActivity();}}catch(error){message(error.message,true);el('guideCount').textContent='Unable to load guides.';}finally{el('guideRefresh').disabled=false;}}
  async function loadActivity(){
    if(!canUpload)return;el('guideActivityRefresh').disabled=true;
    try{const data=await request('/api/user-guides/activity?page='+activityPage+'&guide_id='+encodeURIComponent(el('guideActivityFilter').value || ''));activityPage=data.page || 1;activityPages=data.pages || 1;
      el('guideDownloadTotal').textContent=Number(data.total_downloads || 0).toLocaleString('en-PH');el('guideDownloadUsers').textContent=Number(data.unique_users || 0).toLocaleString('en-PH');el('guideActivityRows').replaceChildren();
      (data.activities || []).forEach(activity=>{const row=node('div',null,'guide-activity-row');[['User',activity.user_name+' · '+activity.role],['Email / school',[activity.email,activity.school,activity.district].filter(Boolean).join(' · ')],['Guide',activity.guide_title],['Downloaded (PH)',new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'medium'}).format(new Date(activity.created_at))]].forEach(([label,value])=>{const cell=node('div');cell.append(node('small',label),node('span',value));row.appendChild(cell);});el('guideActivityRows').appendChild(row);});
      if(!(data.activities || []).length)el('guideActivityRows').appendChild(node('p','No download activity yet.','guide-empty'));el('guideActivityStatus').textContent='Page '+activityPage+' of '+activityPages+' · Latest first';el('guideActivityPrev').disabled=activityPage<=1;el('guideActivityNext').disabled=activityPage>=activityPages;
    }catch(error){el('guideActivityStatus').textContent=error.message;}finally{el('guideActivityRefresh').disabled=false;}
  }
  el('guideActivityRefresh').addEventListener('click',loadActivity);el('guideActivityFilter').addEventListener('change',()=>{activityPage=1;loadActivity();});el('guideActivityPrev').addEventListener('click',()=>{if(activityPage>1){activityPage--;loadActivity();}});el('guideActivityNext').addEventListener('click',()=>{if(activityPage<activityPages){activityPage++;loadActivity();}});
  el('guideRefresh').addEventListener('click',load);el('guideSearch').addEventListener('input',render);
  el('guideFile').addEventListener('change',()=>{el('guideProgress').hidden=true;});
  el('guideForm').addEventListener('submit',async event=>{
    event.preventDefault();if(saving || !canUpload)return;
    const title=el('guideTitle').value.trim(),description=el('guideDescription').value.trim(),file=el('guideFile').files && el('guideFile').files[0];
    if(!title || title.length>160 || description.length>1200){message('Enter a guide title of 1–160 characters and a description of at most 1,200 characters.',true);return;}
    const accepted={pdf:'application/pdf',png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp'},extension=file && file.name.split('.').pop().toLowerCase();
    if(!file || !accepted[extension] || (file.type && file.type!==accepted[extension]) || file.size>10*1024*1024){message('Choose a PDF, PNG, JPG or WebP file that is 10 MB or smaller.',true);return;}
    saving=true;el('guideUploadFields').disabled=true;el('guideUpload').textContent='Uploading…';message('');el('guideProgress').hidden=false;el('guideProgressBar').value=0;el('guideProgressText').textContent='Uploading… 0%';
    try{
      const body=new FormData();body.append('title',title);body.append('description',description);body.append('document',file);
      const result=await new Promise((resolve,reject)=>{const xhr=new XMLHttpRequest();xhr.open('POST','/api/user-guides',true);xhr.withCredentials=true;xhr.responseType='json';xhr.timeout=300000;
        xhr.upload.onprogress=event=>{if(!event.lengthComputable || event.total<=0){el('guideProgressBar').removeAttribute('value');el('guideProgressText').textContent='Uploading guide…';return;}const value=Math.min(100,Math.floor(event.loaded/event.total*100));el('guideProgressBar').value=value;el('guideProgressText').textContent=value===100?'100% uploaded · Processing guide…':'Uploading… '+value+'%';};
        xhr.onload=()=>{const data=xhr.response;if(xhr.status>=200 && xhr.status<300 && data)resolve(data);else reject(new Error(data && data.message || 'Unable to save the user guide.'));};xhr.onerror=()=>reject(new Error('Connection interrupted. Refresh the guide list before retrying.'));xhr.ontimeout=()=>reject(new Error('Upload timed out. Refresh the guide list before retrying.'));xhr.onabort=()=>reject(new Error('Upload cancelled.'));xhr.send(body);
      });
      el('guideTitle').value='';el('guideDescription').value='';el('guideFile').value='';message(result.message);await load();
    }catch(error){message(error.message,true);}finally{saving=false;el('guideProgress').hidden=true;el('guideProgressBar').value=0;el('guideUploadFields').disabled=!canUpload;el('guideUpload').textContent='↑ Upload user guide';}
  });
  load();
})();
