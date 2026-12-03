'use strict';
const $=s=>document.querySelector(s), canvas=$('canvas'), g=canvas.getContext('2d'), dialog=$('dialog');
const names=['草莓','香草','薄荷'], colors=['#ff9eaf','#fff0bb','#9ae2bb'], keys=new Set();
let state='ready', cup, aim, layers, falling, spills, flavor, wanted, target, left, pay, sales, fines, streak, boss, cycle, audited, pour, timer, cleaning, tip, tipTime, serial;
function say(s){tip=s;tipTime=2.6}
function order(){wanted=Math.floor(Math.random()*3);target=[50,70,90][Math.floor(Math.random()*3)];serial++}
function reset(){cup=aim=360;layers=[];falling=[];spills=[];flavor=0;left=90;pay=30;sales=fines=streak=serial=0;boss='远处理账';cycle=8;audited=false;pour=false;timer=cleaning=0;tipTime=0;order();choose(0)}
function modal(title,body,button){$('dialog h2').textContent=title;$('dialog p').textContent=body;$('#start').textContent=button;dialog.showModal()}
function choose(i){flavor=i;[...$('#flavors').children].forEach((b,j)=>b.setAttribute('aria-pressed',i===j))}
names.forEach((n,i)=>{let b=document.createElement('button');b.textContent=n;b.onclick=()=>choose(i);$('#flavors').append(b)});
function drop(p,v=0){falling.push({x:p.x,y:p.y,v,dy:15,f:p.f,m:p.m,loose:true})}
function serve(){if(state!=='play'||cleaning||!layers.length)return;
 let mass=layers.reduce((s,p)=>s+p.m,0), right=layers.reduce((s,p)=>s+(p.f===wanted?p.m:0),0);
 let ok=Math.abs(mass-target)<=10&&right/mass>=.85;
 if(ok){streak++;let gain=5+Math.min(streak,5);pay+=gain;sales++;say('客人收下甜筒！工资 +¥'+gain+' · 连单 '+streak)}
 else{streak=0;say('客人退单：'+(right/mass<.85?'口味不对':'份量超出 ±10 克')+'，重新做一支');}
 layers=[];if(ok)order()}
function wipe(){if(state==='play'&&spills.length&&!cleaning){cleaning=1.3;pour=false}}
function pause(){if(state==='play'){state='pause';pour=false;keys.clear();modal('歇一会儿','班次计时已暂停。','继续营业')}}
$('#serve').onclick=serve;$('#clean').onclick=wipe;$('#pause').onclick=pause;
$('#start').onclick=()=>{if(state!=='pause')reset();dialog.close();state='play';$('#start').blur()};
dialog.oncancel=e=>e.preventDefault();
const nozzle=360,rim=269;
function move(e){let b=canvas.getBoundingClientRect();aim=Math.max(140,Math.min(580,(e.clientX-b.left)*720/b.width))}
canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);move(e)};canvas.onpointermove=e=>{if(e.pointerType==='mouse'||e.buttons)move(e)};
$('#pour').onpointerdown=e=>{if(state==='play'){e.target.setPointerCapture(e.pointerId);pour=true}};
$('#pour').onlostpointercapture=()=>pour=false;
onkeydown=e=>{if(state!=='play')return;if(['Space','ArrowLeft','ArrowRight','Enter'].includes(e.code)){e.preventDefault();keys.add(e.code);if(e.code==='Enter'&&!e.repeat)serve()}};
onkeyup=e=>keys.delete(e.code);onblur=pause;
function update(dt){
 left-=dt;if(left<=0){left=0;state='end';keys.clear();modal('夜班工资单','合格订单　'+sales+' 单\n底薪　¥30\n订单与连单收入　¥'+(pay+fines-30)+'\n巡店扣款　¥'+fines+'\n实发工资　¥'+pay,'再上一班');return}
 cycle-=dt;if(cycle<=-3){cycle=7+Math.random()*6;audited=false}
 boss=cycle>2?'远处理账':cycle>0?'脚步靠近…':'正在巡店';
 if(cycle<=0&&spills.length&&!audited){audited=true;pay-=3;fines+=3;say('老板发现地面污渍，工资 −¥3')}
 if(cleaning){cleaning=Math.max(0,cleaning-dt);if(!cleaning){spills=[];say('地板擦干净了')}}
 tipTime-=dt;
 aim=Math.max(140,Math.min(580,aim+((keys.has('ArrowRight')?1:0)-(keys.has('ArrowLeft')?1:0))*220*dt));
 let old=cup;cup+=(aim-cup)*(1-Math.exp(-9*dt));let shift=cup-old;
 timer-=dt;if((pour||keys.has('Space'))&&!cleaning&&timer<=0){timer=.18;falling.push({x:nozzle,y:86,v:0,dy:45,f:flavor,m:5,loose:false})}
 let support=cup;
 for(let i=0;i<layers.length;i++){let p=layers[i];p.x+=shift*(1-Math.min(.58,i*.035));let offset=p.x-support;
 p.y=rim-5-i*6;p.heat+=dt*(Math.abs(p.x-cup)>19?2.6:.13);
 if(Math.abs(offset)>(i?20:32)||Math.abs(p.x-cup)>Math.max(17,39-i*.9)||p.heat>6||p.y<89){
 let dir=Math.sign(offset||shift||1);layers.splice(i).forEach((q,j)=>drop(q,dir*(70+j*4)));break}
 support=p.x}
 for(let i=falling.length-1;i>=0;i--){let p=falling[i],prev=p.y;p.dy+=560*dt;p.y+=p.dy*dt;p.x+=p.v*dt;
 let top=layers.at(-1),surface=rim-5-layers.length*6;
 if(!p.loose&&prev<=surface&&p.y>=surface&&Math.abs(p.x-(top?top.x:cup))<(top?25:34)){layers.push({...p,y:surface,heat:0});falling.splice(i,1)}
 else if(p.y>=350){spills.push({x:p.x,f:p.f});falling.splice(i,1)}}
}
function box(x,y,w,h,c){g.fillStyle=c;g.fillRect(x,y,w,h)}
function oval(x,y,rx,ry,c,outline=false){g.beginPath();g.ellipse(x,y,rx,ry,0,0,7);g.fillStyle=c;g.fill();if(outline){g.strokeStyle='#453746';g.lineWidth=2;g.stroke()}}
function poly(points,c){g.beginPath();points.forEach(([x,y],i)=>i?g.lineTo(x,y):g.moveTo(x,y));g.closePath();g.fillStyle=c;g.fill();g.strokeStyle='#453746';g.lineWidth=3;g.stroke()}
function label(x,y,s,size,c='#453746'){g.font='bold '+size+'px monospace';g.fillStyle=c;g.fillText(s,x,y)}
function draw(){
 box(0,0,720,380,'#b9d9cb');for(let x=0;x<720;x+=40){box(x,0,2,310,'#99bdb2')}for(let y=0;y<310;y+=40)box(0,y,720,2,'#99bdb2');
 box(43,67,151,140,'#493d50');box(49,73,139,128,'#334858');oval(80,99,15,15,'#ffdc98');for(let i=0;i<8;i++){let h=18+(i*23)%58;box(50+i*17,200-h,16,h,'#253442');box(53+i*17,209-h,3,5,'#f6c782')}
 if(cycle<2){let x=cycle<=0?130:166;oval(x,175,23,26,'#ecc29b',true);oval(x,154,25,10,'#35303e');box(x-16,169,13,6,'#39323d');box(x+2,169,13,6,'#39323d');box(x-7,185,14,3,'#453746')}
 box(0,310,720,70,'#e8a58d');for(let i=0;i<12;i++)box(i*70-26,345,35,35,'#f2c3a4');box(0,307,720,5,'#534151');
 for(let i=0;i<16;i++){box(i*46,0,46,23,i%2?'#ffdcb0':'#ce6069');oval(i*46+23,23,23,9,i%2?'#ffdcb0':'#ce6069')}
 box(290,0,140,61,'#483b49');box(294,0,132,55,'#db7779');box(304,7,112,35,'#ffe4b9');label(315,31,'MILK BAR',20);poly([[337,58],[383,58],[371,83],[349,83]],'#8dabad');
 poly([[cup-34,rim],[cup+34,rim],[cup,338]],'#dd995d');for(let i=1;i<5;i++){let w=34-i*6;box(cup-w,rim+i*12,w*2,2,'#ae6e4d')}
 for(let p of layers){oval(p.x,p.y,19,7,colors[p.f],true);oval(p.x-5,p.y-2,8,1.5,'#fff5d9')}
 for(let p of falling)oval(p.x,p.y,p.loose?16:9,7,colors[p.f],true);
 for(let p of spills)oval(p.x,353,18,4,colors[p.f],true);
 box(505,68,169,70,'#fff0cd');box(505,68,169,5,cycle<=2?'#b33e50':'#488473');label(517,97,'店长 / 巡视窗',16);label(517,121,boss,18);
 $('#clock').textContent='收班 '+Math.ceil(left)+'s　¥'+pay;$('#order').textContent='票 #'+String(serial).padStart(2,'0')+'　'+names[wanted]+' '+target+' 克';$('#weight').textContent='筒内 '+layers.length*5+' 克 / 容差 ±10';$('#notice').textContent=cleaning?'正在擦地板…':tipTime>0?tip:spills.length?'地上有奶油，趁店长转身擦掉。':'看票选口味，按住出料；松手后等最后一滴落稳。';
}
reset();draw();modal('半勺夜班','今晚值班 90 秒，底薪 ¥30。按票选口味，把甜筒移到喷嘴下，按住出料。每滴 5 克，落稳后交单。\n\n高塔急移会倒，偏到边上的奶油会慢慢融落。连单有小费，擦地需要 1.3 秒；老板看到污渍要扣 ¥3。','打卡上班');
let last=performance.now(),acc=0;function frame(now){if(state==='play'){acc+=Math.min(.08,(now-last)/1000);while(acc>=1/120&&state==='play'){update(1/120);acc-=1/120}draw()}last=now;requestAnimationFrame(frame)}requestAnimationFrame(frame);
