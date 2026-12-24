const pptxgen = require('pptxgenjs');

const pptx = new pptxgen();
pptx.layout = 'LAYOUT_WIDE';
pptx.author = '连镜插件平台';
pptx.company = '连镜';
pptx.subject = 'Video Canvas 插件平台 V1 方案';
pptx.title = '连镜插件平台总体方案 V1';
pptx.lang = 'zh-CN';
pptx.theme = {
  headFontFace: 'STSong',
  bodyFontFace: 'STSong',
  lang: 'zh-CN'
};

const W = 13.333;
const H = 7.5;
const C = {
  bg: '0B1020',
  panel: '141B2D',
  panel2: '1B2439',
  text: 'F7F8FB',
  muted: 'A8B0C2',
  blue: '5BA7FF',
  cyan: '5FE0D1',
  amber: 'F4BA62',
  violet: 'B69CFF',
  border: '2A3652',
  red: 'FF7D8A',
  green: '70D8A4'
};

function addBg(slide, color=C.bg) {
  slide.background = { color };
}
function addFooter(slide, n, section='V1 方案') {
  slide.addText(section, { x:0.55, y:7.16, w:3, h:0.16, fontFace:'STSong', fontSize:8, color:C.muted, margin:0, isTextBox:true });
  slide.addText(String(n).padStart(2,'0'), { x:12.35, y:7.12, w:0.42, h:0.18, fontFace:'STSong', fontSize:9, color:C.muted, align:'right', margin:0, isTextBox:true });
}
function addTitle(slide, kicker, title, sub, n) {
  slide.addText(kicker.toUpperCase(), { x:0.7, y:0.52, w:3.5, h:0.18, fontFace:'STSong', fontSize:9, bold:true, charSpacing:1.5, color:C.blue, margin:0, isTextBox:true });
  slide.addText(title, { x:0.7, y:0.82, w:11.5, h:0.55, fontFace:'STSong', fontSize:28, bold:true, color:C.text, margin:0, breakLine:false, fit:'shrink', isTextBox:true });
  if (sub) slide.addText(sub, { x:0.7, y:1.5, w:10.8, h:0.36, fontFace:'STSong', fontSize:12, color:C.muted, margin:0, fit:'shrink', isTextBox:true });
  slide.addShape(pptx.ShapeType.line, { x:0.7, y:2.04, w:11.92, h:0, line:{color:C.border, width:1} });
  addFooter(slide, n);
}
function addCard(slide, x,y,w,h, opts={}) {
  slide.addShape(pptx.ShapeType.roundRect, { x,y,w,h,rectRadius:0.08, fill:{color:opts.fill||C.panel, transparency:opts.transparency||0}, line:{color:opts.line||C.border,width:opts.lineWidth||1} });
}
function addText(slide, text, x,y,w,h, size=13, color=C.text, opts={}) {
  slide.addText(text, { x,y,w,h,fontFace:'STSong',fontSize:size,color,bold:!!opts.bold,margin:opts.margin===undefined?0:opts.margin,fit:'shrink',breakLine:false,align:opts.align||'left',valign:opts.valign||'mid',isTextBox:true,bullet:opts.bullet,italic:opts.italic });
}
function pill(slide, label, x,y,color=C.blue) {
  slide.addShape(pptx.ShapeType.roundRect,{x,y,w:1.22,h:0.28,rectRadius:0.09,fill:{color,transparency:82},line:{color,transparency:100}});
  addText(slide,label,x,y+0.01,1.22,0.22,9,color,{bold:true,align:'center'});
}
function note(slide, text) { slide.addNotes(text); }

function slide1() {
  const s=pptx.addSlide(); addBg(s);
  s.addShape(pptx.ShapeType.arc,{x:9.3,y:-1.2,w:5.2,h:5.2,line:{color:C.blue,width:1.5,transparency:55},adjustPoint:0.25,rotate:45});
  s.addShape(pptx.ShapeType.arc,{x:9.7,y:-0.8,w:4.4,h:4.4,line:{color:C.cyan,width:1,transparency:55},adjustPoint:0.25,rotate:45});
  addText(s,'LIANJING PLUGIN PLATFORM',0.78,0.8,4.5,0.2,10,C.blue,{bold:true});
  addText(s,'让插件从开发，\n走到画布。',0.78,1.42,8.2,1.55,40,C.text,{bold:true});
  addText(s,'一个管理后台，一套自部署宿主，一个开发 SDK。\n三部分共同构成连镜插件生态。',0.82,3.35,6.2,0.72,18,C.muted);
  pill(s,'方案讲解',0.82,5.15,C.violet); pill(s,'V1 设计',2.16,5.15,C.amber); pill(s,'团队讨论稿',3.5,5.15,C.cyan);
  addText(s,'连镜插件平台总体方案',0.82,6.8,4,0.2,10,C.muted);
  addText(s,'01',12.15,6.8,0.5,0.2,10,C.muted,{align:'right'});
  note(s,'开场：先用一句话让听众知道，这是一个平台方案，不是单个页面。');
}
function slide2() {
  const s=pptx.addSlide(); addBg(s); addTitle(s,'01 · 核心结论','这不是一个页面，而是一条插件供应链。','开发、发布、安装、运行分别由不同部分负责。',2);
  const cards=[['01','插件管理后台','所有商城插件的唯一发布来源。','开发者上传 / 审核 / 发布 / 制品交付',C.violet],['02','Video Canvas','自部署实例的插件宿主。','连接账号 / 安装 / 启用 / 画布运行',C.blue],['03','插件开发 SDK','开发者可以直接安装的 npm 依赖。','API 抽象 / 类型 / UI / 结果意图',C.amber]];
  cards.forEach((a,i)=>{const x=0.7+i*4.12;addCard(s,x,2.62,3.78,2.45,{fill:C.panel});s.addShape(pptx.ShapeType.ellipse,{x:x+0.25,y:2.92,w:0.56,h:0.56,fill:{color:a[4]},line:{color:a[4]}});addText(s,a[0],x+0.25,3.08,0.56,0.18,11,C.bg,{bold:true,align:'center'});addText(s,a[1],x+0.25,3.75,3.2,0.35,20,C.text,{bold:true});addText(s,a[2],x+0.25,4.3,3.15,0.38,12,C.muted);addText(s,a[3],x+0.25,4.88,3.15,0.22,10,a[4],{bold:true});});
  note(s,'核心共识：后台提供来源，宿主负责运行，SDK 负责开发体验。');
}
function slide3() {
  const s=pptx.addSlide(); addBg(s); addTitle(s,'02 · 三大块关系','每个项目都有自己的边界。','边界清晰，才能让插件独立交付、宿主安全运行、开发者快速上手。',3);
  const cols=[['插件管理后台',C.violet,['插件开发者 / 超级管理员','版本草稿和审核队列','发布快照和下载接口','商城账号和授权数据']],['Video Canvas',C.blue,['本地用户和实例超管','Docker 自部署环境','插件安装和版本回滚','节点工具栏与弹窗']],['插件 SDK',C.amber,['@lianjing/plugin-sdk','图片 v1 / 视频 v2','Manifest 和权限 Schema','宿主 API 与结果意图']]];
  cols.forEach((c,i)=>{const x=0.72+i*4.15;addCard(s,x,2.6,3.75,2.7,{fill:C.panel});pill(s,i===0?'项目一':i===1?'项目二':'项目三',x+0.25,2.85,c[1]);addText(s,c[0],x+0.25,3.35,3.2,0.24,18,C.text,{bold:true});c[2].forEach((v,j)=>addText(s,'• '+v,x+0.25,3.9+j*0.31,3.15,0.22,11,C.muted));});
  addText(s,'管理后台 ↔ Video Canvas',4.4,5.72,4.5,0.25,16,C.cyan,{bold:true,align:'center'});
  addText(s,'SDK 被开发者依赖，宿主负责最终权限校验。',3.15,6.16,6.9,0.22,12,C.muted,{align:'center'});
  note(s,'这页是架构边界，不要把三个项目混成一个部署包。');
}
function slide4() {
 const s=pptx.addSlide();addBg(s);addTitle(s,'03 · V1 范围','V1 先把连镜能力变成可依赖的开发基础。','先做 API 抽象和 SDK 封装，再用一个真实插件验证链路。',4);
 const rows=[['01','抽象 API','把 Video Canvas 后端和前端已有能力整理成稳定契约。',C.blue],['02','封装 SDK','通过 npm 包提供类型、注册入口、UI 组件、权限和结果。',C.amber],['03','开发插件','开发者在独立工程直接依赖 SDK，构建独立插件包。',C.violet],['04','宿主运行','Video Canvas 下载、预检、启用，并把插件接入画布。',C.green]];
 rows.forEach((r,i)=>{const y=2.55+i*0.86;s.addShape(pptx.ShapeType.ellipse,{x:0.95,y:y+0.09,w:0.45,h:0.45,fill:{color:r[3]},line:{color:r[3]}});addText(s,r[0],0.95,y+0.2,0.45,0.15,9,C.bg,{bold:true,align:'center'});addText(s,r[1],1.75,y,2.2,0.28,18,C.text,{bold:true});addText(s,r[2],4.15,y+0.03,7.6,0.25,13,C.muted);if(i<3)s.addShape(pptx.ShapeType.line,{x:1.17,y:y+0.55,w:0,h:0.31,line:{color:C.border,width:1.2}});});
 addCard(s,0.75,6.15,11.85,0.55,{fill:C.panel2});addText(s,'V1 不做：支付、分成、短剧工作室插件、复杂插件编排、任意宿主前端注入。',1.0,6.31,11.3,0.18,12,C.amber,{bold:true});
 note(s,'V1 的成功标准：开发者不需要读宿主内部代码，就能完成一个真实节点插件。');
}
function slide5() {
 const s=pptx.addSlide();addBg(s);addTitle(s,'04 · API 抽象','先整理连镜已有能力，再决定 SDK 的接口形状。','后端能力和前端组件必须共享同一套类型、权限和错误语义。',5);
 const left=['节点上下文','素材读取 / 上传','任务创建 / 进度','权限和配额','保存 / revision','结果意图'];
 const right=['图片预览组件','视频帧预览','弹窗 / 工具栏容器','参数控件','加载 / 错误 / 重试','主题 / 语言 / 键盘'];
 addCard(s,0.78,2.55,5.55,3.38,{fill:C.panel});addText(s,'后端 API 能力',1.08,2.83,3,0.3,19,C.blue,{bold:true});left.forEach((v,i)=>{s.addShape(pptx.ShapeType.ellipse,{x:1.08,y:3.4+i*.39,w:.16,h:.16,fill:{color:C.blue},line:{color:C.blue}});addText(s,v,1.42,3.33+i*.39,4.2,.22,13,C.text)});
 addCard(s,7.0,2.55,5.55,3.38,{fill:C.panel});addText(s,'前端组件能力',7.3,2.83,3,0.3,19,C.amber,{bold:true});right.forEach((v,i)=>{s.addShape(pptx.ShapeType.ellipse,{x:7.3,y:3.4+i*.39,w:.16,h:.16,fill:{color:C.amber},line:{color:C.amber}});addText(s,v,7.64,3.33+i*.39,4.2,.22,13,C.text)});
 addText(s,'统一的 API 层',5.45,6.17,2.4,.24,15,C.cyan,{bold:true,align:'center'});
 note(s,'这里的抽象不是重新发明能力，而是给已有宿主能力提供稳定边界。');
}
function slide6() {
 const s=pptx.addSlide();addBg(s);addTitle(s,'05 · SDK 封装','开发者只需要依赖一个 npm 包。','SDK 把类型、运行时注册、面板能力和宿主调用协议封装到一起。',6);
 addCard(s,.78,2.55,5.5,3.72,{fill:C.panel});pill(s,'开发者安装',1.08,2.86,C.amber);addText(s,'@lianjing/plugin-sdk',1.08,3.34,4.8,.36,23,C.text,{bold:true});addText(s,'npm install @lianjing/plugin-sdk',1.08,4.05,4.8,.28,14,C.cyan);addText(s,'包含：',1.08,4.7,1,.2,12,C.muted,{bold:true});['TypeScript 类型','Manifest / JSON Schema','definePlugin / definePluginUI','图片 v1、视频 v2 API'].forEach((v,i)=>addText(s,'• '+v,1.08,5.05+i*.28,4.5,.2,12,C.text));
 addCard(s,7.0,2.55,5.5,3.72,{fill:C.panel});pill(s,'插件项目',7.3,2.86,C.blue);addText(s,'独立工程 → 独立 ZIP',7.3,3.34,4.8,.35,22,C.text,{bold:true});addText(s,'开发者负责业务交互和算法。',7.3,4.12,4.8,.25,14,C.muted);addText(s,'宿主负责：',7.3,4.72,1.4,.2,12,C.muted,{bold:true});['权限校验','素材上传','节点写回','连线、撤销和版本冲突'].forEach((v,i)=>addText(s,'• '+v,7.3,5.05+i*.28,4.7,.2,12,C.text));
 note(s,'npm 包要支持开发期类型提示，也要支持构建期打进 dist/main.js，运行时不依赖宿主安装 npm。');
}
function slide7() {
 const s=pptx.addSlide();addBg(s);addTitle(s,'06 · SDK 使用方式','图片和视频节点使用同一套开发心智。','协议版本不同，但入口、权限、隔离和结果意图保持一致。',7);
 addCard(s,.78,2.55,5.7,3.75,{fill:C.panel});pill(s,'图片 v1',1.08,2.85,C.blue);addText(s,'definePluginUI(1, actions)',1.08,3.33,4.7,.3,19,C.text,{bold:true});addText(s,'适合图片灯光、裁切、调色等自定义面板。',1.08,3.83,4.7,.24,12,C.muted);addText(s,'上下文',1.08,4.38,1,.2,11,C.blue,{bold:true});addText(s,'image · theme · locale · commit()',2.1,4.38,3.85,.2,12,C.text);addText(s,'结果',1.08,4.82,1,.2,11,C.blue,{bold:true});addText(s,'create-node · replace-node · update-node',2.1,4.82,3.85,.2,12,C.text);
 addCard(s,6.9,2.55,5.7,3.75,{fill:C.panel});pill(s,'视频 v2',1,2.85,C.amber);addText(s,'definePluginUI(2, actions)',7.2,3.33,4.7,.3,19,C.text,{bold:true});addText(s,'适合视频封面、截帧、修剪和专业编辑界面。',7.2,3.83,4.7,.24,12,C.muted);addText(s,'API',7.2,4.38,1,.2,11,C.amber,{bold:true});addText(s,'read · metadata · frame · thumbnails · trim',8.22,4.38,3.95,.2,12,C.text);addText(s,'结果',7.2,4.82,1,.2,11,C.amber,{bold:true});addText(s,'video node · image frame · replace video',8.22,4.82,3.95,.2,12,C.text);
 note(s,'V1 不把每个插件的业务操作做成宿主专用 API，而是让插件组合通用能力。');
}
function slide8() {
 const s=pptx.addSlide();addBg(s);addTitle(s,'07 · 插件包协议','插件是独立安装包，不写进宿主源码。','管理后台审核 ZIP，宿主只安装审核过的固定版本。',8);
 const files=[['manifest.json','身份、版本、节点、权限、兼容范围'],['ui/panel.json','toolbar、dialog、custom 面板声明'],['dist/main.js','构建后的隔离脚本']];
 files.forEach((f,i)=>{const x=.9+i*4.1;addCard(s,x,2.65,3.6,2.15,{fill:C.panel});addText(s,'0'+(i+1),x+.25,2.93,.48,.3,22,[C.violet,C.blue,C.amber][i],{bold:true});addText(s,f[0],x+.25,3.52,3,.25,17,C.text,{bold:true});addText(s,f[1],x+.25,4.05,3.05,.55,12,C.muted);});
 addText(s,'ZIP ≤ 10 MiB · 安装前预检 · digest 固定 · 失败保留旧版本',2.05,5.55,9.2,.3,15,C.cyan,{bold:true,align:'center'});
 addCard(s,.9,6.1,11.6,.55,{fill:C.panel2});addText(s,'安全边界：插件不能直接访问 React Flow、payload_json、revision、其他用户数据或任意后端接口。',1.15,6.28,11.1,.18,11,C.amber,{bold:true});
 note(s,'这页是开发者和宿主的共同契约，任何新增能力都应该先进入协议和 SDK。');
}
function slide9() {
 const s=pptx.addSlide();addBg(s);addTitle(s,'08 · 管理后台与宿主','管理后台发布，Video Canvas 安装。','两边通过公开目录、绑定和制品交付接口连接。',9);
 const rows=[['目录','GET /market/v1/catalog','只返回已发布快照'],['授权','POST /market/v1/link/start','创建网页绑定会话'],['交付','GET /market/v1/deliveries','按 ID / 版本 / digest 提供 ZIP'],['预检','POST /admin/.../market/prepare','复用宿主 ZIP 预检'],['安装','POST /admin/product-plugins/install','权限、摘要、revision 事务安装']];
 const tableRows=rows.map(r=>r.map(x=>({text:x,options:{fontFace:'STSong',fontSize:11,color:C.text,margin:0,breakLine:false}})));
 s.addTable([[{text:'能力',options:{bold:true,color:C.muted}},{text:'接口',options:{bold:true,color:C.muted}},{text:'职责',options:{bold:true,color:C.muted}}],...tableRows],{x:.8,y:2.55,w:11.7,h:3.2,border:{type:'solid',color:C.border,pt:1},fill:C.panel,color:C.text,fontFace:'STSong',fontSize:11,margin:.12,autoFit:false,colW:[1.55,4.1,6.05],rowH:.45,breakLine:false});
 addText(s,'网页授权由商城页面完成，实例后端只保存绑定关系和受限凭据，不接触商城密码。',1.05,6.1,11.2,.3,13,C.muted,{align:'center'});
 note(s,'当前本地联调已能返回免费示例目录，正式域名、订单和支付仍未接入。');
}
function slide10() {
 const s=pptx.addSlide();addBg(s);addTitle(s,'09 · V1 验收链路','V1 先验证一个真实插件闭环。','最小验收不是“页面能打开”，而是插件真正进入节点并完成结果写回。',10);
 const steps=['抽象图片 / 视频 API','发布 SDK npm 包','开发图片灯光插件','开发视频封面插件','后台审核发布','Video Canvas 安装','节点入口出现','结果写回画布'];
 steps.forEach((v,i)=>{const col=i%4,row=Math.floor(i/4),x=.85+col*3.08,y=2.72+row*1.15;addCard(s,x,y,2.72,.78,{fill:i===6?C.panel2:C.panel});s.addShape(pptx.ShapeType.ellipse,{x:x+.16,y:y+.18,w:.4,h:.4,fill:{color:i===6?C.green:C.blue},line:{color:i===6?C.green:C.blue}});addText(s,String(i+1),x+.16,y+.29,.4,.14,9,C.bg,{bold:true,align:'center'});addText(s,v,x+.72,y+.25,1.78,.2,12,C.text,{bold:true});});
 addShapeLine(s,0);
 addCard(s,.85,5.42,11.7,.82,{fill:C.panel});addText(s,'验收结果',1.12,5.65,1.1,.2,12,C.cyan,{bold:true});addText(s,'开发者只依赖 SDK，宿主只处理受控 API，管理后台只发布不可变版本。三方边界清晰。',2.4,5.65,9.5,.2,13,C.text,{bold:true});
 note(s,'第一版先做这一条链路。其他插件类型和商城商业能力不要提前铺开。');
}
function addShapeLine(){ }
function slide11() {
 const s=pptx.addSlide();addBg(s);addTitle(s,'10 · 分阶段计划','V1 先做基础，商业能力后置。','每个阶段都要有独立可验收结果。',11);
 const stages=[['V1 · SDK 基础','API 抽象、npm 包、图片 / 视频协议、示例插件','开发者能独立开发插件',C.blue],['V2 · 免费商城闭环','公开目录、绑定、安装、启停、回滚','实例可以安装免费插件',C.green],['V3 · 商品与授权','商品详情、评分评论、购买、实例分配','已购权益可被实例使用',C.amber],['V4 · 运营扩展','支付、退款、分成、短剧工作室插件','平台具备商业运营能力',C.violet]];
 stages.forEach((v,i)=>{const y=2.55+i*.86;s.addShape(pptx.ShapeType.ellipse,{x:1,y:y+.08,w:.45,h:.45,fill:{color:v[3]},line:{color:v[3]}});addText(s,String(i+1),1,y+.19,.45,.15,9,C.bg,{bold:true,align:'center'});addText(s,v[0],1.75,y,2.6,.22,16,C.text,{bold:true});addText(s,v[1],4.45,y,4.9,.22,12,C.muted);addText(s,v[2],9.45,y,2.65,.22,12,v[3],{bold:true});});
 addCard(s,1,6.1,11.5,.52,{fill:C.panel2});addText(s,'当前开发优先级：V1 SDK 基础 → 免费插件闭环 → 再做付费商城。',1.25,6.27,11,.18,12,C.amber,{bold:true,align:'center'});
 note(s,'把复杂度拆开，每个阶段都能独立发布和回归。');
}
function slide12() {
 const s=pptx.addSlide();addBg(s);
 addText(s,'最终共识',.78,.82,2.2,.2,10,C.cyan,{bold:true});addText(s,'后台发布，宿主安装，SDK 开发。',.78,1.55,10.8,.7,38,C.text,{bold:true});addText(s,'这三句话就是 V1 以及后续所有实现讨论的边界。',.82,2.6,8.8,.3,18,C.muted);
 addCard(s,.8,3.55,3.6,1.45,{fill:C.panel});addText(s,'连镜插件管理后台',1.1,3.92,3,.25,17,C.violet,{bold:true});addText(s,'发布可信插件来源',1.1,4.43,2.8,.2,12,C.muted);
 addCard(s,4.86,3.55,3.6,1.45,{fill:C.panel});addText(s,'Video Canvas',5.16,3.92,3,.25,17,C.blue,{bold:true});addText(s,'在实例和画布中运行',5.16,4.43,2.8,.2,12,C.muted);
 addCard(s,8.92,3.55,3.6,1.45,{fill:C.panel});addText(s,'@lianjing/plugin-sdk',9.22,3.92,3.2,.25,17,C.amber,{bold:true});addText(s,'给开发者的统一依赖',9.22,4.43,2.8,.2,12,C.muted);
 addText(s,'下一步：冻结 V1 API → 打包 SDK → 完成第一个图片插件。',.82,6.2,8.8,.25,16,C.text,{bold:true});addFooter(s,12,'结论');
 note(s,'收尾：把团队讨论落到三个动作，而不是继续扩展范围。');
}

slide1();slide2();slide3();slide4();slide5();slide6();slide7();slide8();slide9();slide10();slide11();slide12();
pptx.writeFile({fileName:'docs/design/连镜插件平台讲解/连镜插件平台总体方案-V1.pptx'});
