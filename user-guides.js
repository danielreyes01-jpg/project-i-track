const crypto=require('crypto');
const guideTypes={'.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'};
function fileMime(name){return guideTypes[(String(name || '').match(/\.[^.]+$/) || [''])[0].toLowerCase()] || '';}
function webpDimensions(bytes){
  if(bytes.length<20 || bytes.toString('ascii',0,4)!=='RIFF' || bytes.toString('ascii',8,12)!=='WEBP' || bytes.readUInt32LE(4)!==bytes.length-8)return null;
  let offset=12,dimensions=null;while(offset+8<=bytes.length){const type=bytes.toString('ascii',offset,offset+4),size=bytes.readUInt32LE(offset+4),start=offset+8,end=start+size;if(end>bytes.length)return null;
    if(type==='ANIM'||type==='ANMF')return null;
    if(type==='VP8 '){if(size<10 || (bytes[start]&1)!==0 || bytes.toString('hex',start+3,start+6)!=='9d012a')return null;dimensions=[bytes.readUInt16LE(start+6)&0x3fff,bytes.readUInt16LE(start+8)&0x3fff];}
    if(type==='VP8L'){if(size<5 || bytes[start]!==0x2f)return null;const bits=bytes.readUInt32LE(start+1);dimensions=[(bits&0x3fff)+1,((bits>>>14)&0x3fff)+1];}
    offset=end+(size%2);
  }return offset===bytes.length?dimensions:null;
}
async function validateGuideFile(file,PDFDocument){
  const mime=file && fileMime(file.originalname),bytes=file && file.buffer;if(!mime || !bytes || mime!==file.mimetype)throw new Error('Choose a PDF, PNG, JPG or WebP guide. Other formats are not accepted.');
  const validSize=dimensions=>dimensions&&dimensions[0]>0&&dimensions[1]>0&&dimensions[0]*dimensions[1]<=20000000;
  if(mime==='application/pdf'){if(bytes.subarray(0,5).toString()!=='%PDF-')throw new Error('Invalid PDF.');const pdf=await PDFDocument.load(bytes);if(!pdf.getPageCount())throw new Error('Empty PDF.');}
  else if(mime==='image/webp'){if(!validSize(webpDimensions(bytes)))throw new Error('Invalid or unsupported WebP image.');}
  else {
    const doc=await PDFDocument.create();let image;
    if(mime==='image/png'){if(bytes.length<33 || bytes.toString('hex',0,8)!=='89504e470d0a1a0a' || bytes.toString('ascii',12,16)!=='IHDR' || !validSize([bytes.readUInt32BE(16),bytes.readUInt32BE(20)]))throw new Error('Invalid PNG.');image=await doc.embedPng(bytes);}
    else {if(bytes.length<4 || bytes.toString('hex',0,3)!=='ffd8ff' || bytes.toString('hex',bytes.length-2)!=='ffd9')throw new Error('Invalid JPG.');image=await doc.embedJpg(bytes);}
    if(!validSize([image.width,image.height]))throw new Error('Image too large.');
  }return mime;
}
function registerUserGuides(app,{db,hasActiveAccountSession,multer,PDFDocument}){
  const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:10*1024*1024,files:1,fields:2},fileFilter:(req,file,next)=>next(null,!!fileMime(file.originalname)&&fileMime(file.originalname)===file.mimetype)}).single('document');
  async function access(req,res,next){
    try{const user=await hasActiveAccountSession(req);if(!user)return res.status(401).json({message:'Please sign in to access user guides.'});
      if(!['admin','teacher','principal','supervisor','student'].includes(String(user.role || '').trim().toLowerCase()))return res.status(403).json({message:'This account cannot access user guides.'});
      req.guideAccount=user;res.setHeader('Cache-Control','private, no-store');next();
    }catch(_){res.status(500).json({message:'Unable to verify access to user guides.'});}
  }
  app.get('/api/user-guides',access,async(req,res)=>{
    try{const guides=await db('user_guides').select('id','title','description','document_name','document_size','document_mime_type','created_at').orderBy('created_at','desc'),admin=String(req.guideAccount.role).toLowerCase()==='admin';
      if(admin){const counts=await db('user_guide_downloads').select('guide_id').count({total:'*'}).groupBy('guide_id'),byGuide=new Map(counts.map(row=>[row.guide_id,Number(row.total)]));guides.forEach(guide=>{guide.download_count=byGuide.get(guide.id)||0;});}
      res.json({guides,can_upload:admin});}
    catch(_){res.status(500).json({message:'Unable to load user guides.'});}
  });
  app.post('/api/user-guides/login-download',access,async(req,res)=>{
    try{
      if(!req.session || !req.session.loginToken)return res.json({guide:null,auto_download:false});
      let automatic=false;
      if(req.session.pendingGuideDownload){
        const guide=await db('user_guides').select('id','title','document_name').orderBy('created_at','desc').orderBy('id','desc').first();
        req.session.pendingGuideDownload=false;
        req.session.guideDownloadOffer=guide?{id:guide.id,title:guide.title,document_name:guide.document_name,token:crypto.createHash('sha256').update(req.session.loginToken+'|'+guide.id+'|login-guide').digest('hex')}:null;
        if(typeof req.session.save==='function')await new Promise((resolve,reject)=>req.session.save(error=>error?reject(error):resolve()));
        automatic=!!guide;
      }
      const offer=req.session.guideDownloadOffer;
      return res.json({auto_download:automatic,guide:offer?{id:offer.id,title:offer.title,document_name:offer.document_name,url:'/api/user-guides/'+encodeURIComponent(offer.id)+'/document?download_token='+offer.token}:null});
    }catch(_){return res.status(500).json({message:'The user guide is available from the User Guide menu.'});}
  });
  app.get('/api/user-guides/activity',access,async(req,res)=>{
    if(String(req.guideAccount.role).toLowerCase()!=='admin')return res.status(403).json({message:'Only administrators can view download activity.'});
    try{let query=db('user_guide_downloads');const id=String(req.query.guide_id || '').trim();if(id)query=query.where({guide_id:id});
      const total=Number((await query.clone().count({total:'*'}).first()).total),unique=Number((await query.clone().countDistinct({total:'user_id'}).first()).total),pages=Math.max(1,Math.ceil(total/25)),page=Math.min(pages,Math.max(1,parseInt(req.query.page,10)||1));
      const activities=await query.clone().select('id','guide_title','document_name','user_name','email','role','district','school','created_at').orderBy('created_at','desc').limit(25).offset((page-1)*25);
      res.json({total_downloads:total,unique_users:unique,page,pages,activities});
    }catch(_){res.status(500).json({message:'Unable to load guide download activity.'});}
  });
  app.post('/api/user-guides',access,(req,res,next)=>{
    if(String(req.guideAccount.role).toLowerCase()!=='admin')return res.status(403).json({message:'Only administrators can upload user guides.'});
    upload(req,res,error=>{if(error)return res.status(400).json({message:error.code==='LIMIT_FILE_SIZE'?'Guide files must be 10 MB or smaller.':'Upload one PDF or image guide with a title and optional description.'});next();});
  },async(req,res)=>{
    try{
      const body=req.body || {},title=String(body.title || '').trim(),description=String(body.description || '').trim(),file=req.file;
      if(!title || title.length>160 || description.length>1200)return res.status(400).json({message:'Enter a title of 1–160 characters and a description of at most 1,200 characters.'});
      let mime;try{mime=await validateGuideFile(file,PDFDocument);}catch(_){return res.status(400).json({message:'Upload a readable PDF or valid PNG, JPG or non-animated WebP image. Images must be 20 megapixels or smaller. SVG and other formats are not accepted.'});}
      const id=crypto.randomUUID();await db('user_guides').insert({id,title,description,document_name:String(file.originalname).split(/[\\/]/).pop().slice(0,255),document_size:file.size,document_mime_type:mime,document_data:file.buffer,uploaded_by:req.guideAccount.id,created_at:new Date().toISOString()});
      res.status(201).json({message:'User guide uploaded. All signed-in users can now view and download it.',guide:{id}});
    }catch(_){res.status(500).json({message:'Unable to save this user guide. Please try again.'});}
  });
  app.get('/api/user-guides/:id/document',access,async(req,res)=>{
    try{const guide=await db('user_guides').where({id:String(req.params.id || '')}).first('id','title','document_name','document_data','document_mime_type');if(!guide)return res.status(404).json({message:'User guide not found.'});
      if(req.method==='GET' && req.query.inline!=='1'){
        const user=req.guideAccount,provided=String(req.query.download_token || ''),token=/^[a-zA-Z0-9_-]{8,64}$/.test(provided)?provided:crypto.randomUUID();
        await db('user_guide_downloads').insert({id:crypto.randomUUID(),guide_id:guide.id,guide_title:guide.title,document_name:guide.document_name,user_id:user.id,user_name:[user.firstname,user.middlename,user.lastname].filter(Boolean).join(' ') || user.username || user.email || 'User',email:user.email || '',role:String(user.role),district:user.district || '',school:user.school || '',download_token:token,created_at:new Date().toISOString()}).onConflict(['user_id','guide_id','download_token']).ignore();
        if(req.session && req.session.guideDownloadOffer && req.session.guideDownloadOffer.id===guide.id && req.session.guideDownloadOffer.token===token)req.session.guideDownloadOffer=null;
      }
      const name=String(guide.document_name).replace(/[^a-zA-Z0-9._ -]/g,'_');res.setHeader('X-Content-Type-Options','nosniff');res.type(guide.document_mime_type || 'application/pdf');res.setHeader('Content-Disposition',(req.query.inline==='1'?'inline':'attachment')+'; filename="'+name+'"');res.send(Buffer.from(guide.document_data));
    }catch(_){res.status(500).json({message:'Unable to open this user guide.'});}
  });
}
module.exports={registerUserGuides};
