(function(){
  const el=id=>document.getElementById(id);let guides=[],canUpload=false,saving=false,previewTrigger=null;
  const node=(tag,text,className)=>{const item=document.createElement(tag);if(text!=null)item.textContent=text;if(className)item.className=className;return item;};
  function message(text,error=false){el('guideMessage').hidden=!text;el('guideMessage').textContent=text || '';el('guideMessage').classList.toggle('is-error',error);}
  async function request(url){const res=await fetch(url,{credentials:'same-origin',cache:'no-store'}),data=await res.json().catch(()=>null);if(!res.ok || !data)throw new Error(data && data.message || 'Unable to load user guides. Please sign in or try again.');return data;}
  function close(){el('guideDialog').close();el('guideFrame').src='about:blank';if(previewTrigger)previewTrigger.focus();}
  el('guideClose').addEventListener('click',close);el('guideDialog').addEventListener('cancel',event=>{event.preventDefault();close();});
  function render(){
    const query=el('guideSearch').value.trim().toLowerCase(),rows=guides.filter(guide=>[guide.title,guide.description,guide.document_name].join(' ').toLowerCase().includes(query)),catalog=el('guideCatalog');catalog.replaceChildren();
    el('guideCount').textContent=rows.length+(rows.length===1?' guide':' guides')+' available';
    rows.forEach(guide=>{
      const card=node('article',null,'guide-card');card.append(node('span','PDF','guide-icon'),node('h3',guide.title));if(guide.description)card.appendChild(node('p',guide.description));
      const date=new Date(guide.created_at);card.appendChild(node('small','Uploaded '+(Number.isFinite(date.getTime())?new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',dateStyle:'medium',timeStyle:'short'}).format(date)+' (PH)':'—')));card.appendChild(node('small',guide.document_name+' · '+Math.max(1,Math.ceil(guide.document_size/1024))+' KB'));
      const url='/api/user-guides/'+encodeURIComponent(guide.id)+'/document',actions=node('div',null,'guide-actions'),view=node('button','View guide','guide-button'),download=node('a','↓ Download PDF','guide-button');view.type='button';download.href=url;download.download=guide.document_name;download.dataset.noLoader='true';
      view.addEventListener('click',()=>{previewTrigger=view;el('guidePreviewTitle').textContent=guide.title;el('guidePreviewDownload').href=url;el('guidePreviewDownload').download=guide.document_name;el('guideFrame').src=url+'?inline=1#view=FitH';el('guideDialog').showModal();});actions.append(view,download);card.appendChild(actions);catalog.appendChild(card);
    });
    if(!rows.length)catalog.appendChild(node('p',query?'No guides match your search.':'No user guides have been uploaded yet.','guide-empty'));
  }
  async function load(){el('guideRefresh').disabled=true;try{const data=await request('/api/user-guides');guides=Array.isArray(data.guides)?data.guides:[];canUpload=data.can_upload===true;el('guideUploadPanel').hidden=!canUpload;el('guideUploadFields').disabled=!canUpload || saving;render();}catch(error){message(error.message,true);el('guideCount').textContent='Unable to load guides.';}finally{el('guideRefresh').disabled=false;}}
  el('guideRefresh').addEventListener('click',load);el('guideSearch').addEventListener('input',render);
  el('guideFile').addEventListener('change',()=>{el('guideProgress').hidden=true;});
  el('guideForm').addEventListener('submit',async event=>{
    event.preventDefault();if(saving || !canUpload)return;
    const title=el('guideTitle').value.trim(),description=el('guideDescription').value.trim(),file=el('guideFile').files && el('guideFile').files[0];
    if(!title || title.length>160 || description.length>1200){message('Enter a guide title of 1–160 characters and a description of at most 1,200 characters.',true);return;}
    if(!file || !/\.pdf$/i.test(file.name) || (file.type && file.type!=='application/pdf') || file.size>10*1024*1024){message('Choose a PDF file that is 10 MB or smaller.',true);return;}
    saving=true;el('guideUploadFields').disabled=true;el('guideUpload').textContent='Uploading…';message('');el('guideProgress').hidden=false;el('guideProgressBar').value=0;el('guideProgressText').textContent='Uploading… 0%';
    try{
      const body=new FormData();body.append('title',title);body.append('description',description);body.append('document',file);
      const result=await new Promise((resolve,reject)=>{const xhr=new XMLHttpRequest();xhr.open('POST','/api/user-guides',true);xhr.withCredentials=true;xhr.responseType='json';xhr.timeout=300000;
        xhr.upload.onprogress=event=>{if(!event.lengthComputable || event.total<=0){el('guideProgressBar').removeAttribute('value');el('guideProgressText').textContent='Uploading PDF…';return;}const value=Math.min(100,Math.floor(event.loaded/event.total*100));el('guideProgressBar').value=value;el('guideProgressText').textContent=value===100?'100% uploaded · Processing PDF…':'Uploading… '+value+'%';};
        xhr.onload=()=>{const data=xhr.response;if(xhr.status>=200 && xhr.status<300 && data)resolve(data);else reject(new Error(data && data.message || 'Unable to save the user guide.'));};xhr.onerror=()=>reject(new Error('Connection interrupted. Refresh the guide list before retrying.'));xhr.ontimeout=()=>reject(new Error('Upload timed out. Refresh the guide list before retrying.'));xhr.onabort=()=>reject(new Error('Upload cancelled.'));xhr.send(body);
      });
      el('guideTitle').value='';el('guideDescription').value='';el('guideFile').value='';message(result.message);await load();
    }catch(error){message(error.message,true);}finally{saving=false;el('guideProgress').hidden=true;el('guideProgressBar').value=0;el('guideUploadFields').disabled=!canUpload;el('guideUpload').textContent='↑ Upload user guide';}
  });
  load();
})();
