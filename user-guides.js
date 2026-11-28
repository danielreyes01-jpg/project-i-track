const crypto=require('crypto');
function registerUserGuides(app,{db,hasActiveAccountSession,multer,PDFDocument}){
  const upload=multer({storage:multer.memoryStorage(),limits:{fileSize:10*1024*1024,files:1,fields:2},fileFilter:(req,file,next)=>next(null,/\.pdf$/i.test(file.originalname || '')&&file.mimetype==='application/pdf')}).single('document');
  async function access(req,res,next){
    try{const user=await hasActiveAccountSession(req);if(!user)return res.status(401).json({message:'Please sign in to access user guides.'});
      if(!['admin','teacher','principal','supervisor','student'].includes(String(user.role || '').trim().toLowerCase()))return res.status(403).json({message:'This account cannot access user guides.'});
      req.guideAccount=user;res.setHeader('Cache-Control','private, no-store');next();
    }catch(_){res.status(500).json({message:'Unable to verify access to user guides.'});}
  }
  app.get('/api/user-guides',access,async(req,res)=>{
    try{const guides=await db('user_guides').select('id','title','description','document_name','document_size','created_at').orderBy('created_at','desc');res.json({guides,can_upload:String(req.guideAccount.role).toLowerCase()==='admin'});}
    catch(_){res.status(500).json({message:'Unable to load user guides.'});}
  });
  app.post('/api/user-guides',access,(req,res,next)=>{
    if(String(req.guideAccount.role).toLowerCase()!=='admin')return res.status(403).json({message:'Only administrators can upload user guides.'});
    upload(req,res,error=>{if(error)return res.status(400).json({message:error.code==='LIMIT_FILE_SIZE'?'PDF files must be 10 MB or smaller.':'Upload one PDF guide with a title and optional description.'});next();});
  },async(req,res)=>{
    try{
      const body=req.body || {},title=String(body.title || '').trim(),description=String(body.description || '').trim(),file=req.file;
      if(!title || title.length>160 || description.length>1200)return res.status(400).json({message:'Enter a title of 1–160 characters and a description of at most 1,200 characters.'});
      if(!file || !file.buffer || file.buffer.subarray(0,5).toString()!=='%PDF-')return res.status(400).json({message:'Choose a valid PDF user guide. Other formats are not accepted.'});
      try{const pdf=await PDFDocument.load(file.buffer);if(!pdf.getPageCount())throw new Error('Empty PDF');}catch(_){return res.status(400).json({message:'The PDF is damaged, empty or password-protected. Upload a readable PDF.'});}
      const id=crypto.randomUUID();await db('user_guides').insert({id,title,description,document_name:String(file.originalname).split(/[\\/]/).pop().slice(0,255),document_size:file.size,document_data:file.buffer,uploaded_by:req.guideAccount.id,created_at:new Date().toISOString()});
      res.status(201).json({message:'User guide uploaded. All signed-in users can now view and download it.',guide:{id}});
    }catch(_){res.status(500).json({message:'Unable to save this user guide. Please try again.'});}
  });
  app.get('/api/user-guides/:id/document',access,async(req,res)=>{
    try{const guide=await db('user_guides').where({id:String(req.params.id || '')}).first('document_name','document_data');if(!guide)return res.status(404).json({message:'User guide not found.'});
      const name=String(guide.document_name).replace(/[^a-zA-Z0-9._ -]/g,'_');res.setHeader('X-Content-Type-Options','nosniff');res.type('application/pdf');res.setHeader('Content-Disposition',(req.query.inline==='1'?'inline':'attachment')+'; filename="'+name+'"');res.send(Buffer.from(guide.document_data));
    }catch(_){res.status(500).json({message:'Unable to open this user guide.'});}
  });
}
module.exports={registerUserGuides};
