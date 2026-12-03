'use strict';
const $=s=>document.querySelector(s), canvas=$('canvas'), g=canvas.getContext('2d'), dialog=$('dialog');
const names=['草莓','香草','薄荷'], colors=['#ff9eaf','#fff0bb','#9ae2bb'], keys=new Set();
let state='ready', cup, aim, rim, aimY, cream, spills, flavor, wanted, target, left, pay, sales, fines, streak, boss, cycle, audited, pour, timer, cleaning, tip, tipTime, serial;
function say(s){tip=s;tipTime=2.6}
function order(){wanted=Math.floor(Math.random()*3);target=[50,70,90][Math.floor(Math.random()*3)];serial++}
function reset(){cup=aim=360;rim=aimY=215;cream=new SoftServe();spills=cream.puddles;flavor=0;left=90;pay=30;sales=fines=streak=serial=0;boss='远处理账';cycle=8;audited=false;pour=false;timer=cleaning=0;tipTime=0;order();choose(0)}
function modal(title,body,button){$('dialog h2').textContent=title;$('dialog p').textContent=body;$('#start').textContent=button;dialog.showModal()}
function choose(i){flavor=i;[...$('#flavors').children].forEach((b,j)=>b.setAttribute('aria-pressed',i===j))}
names.forEach((n,i)=>{let b=document.createElement('button');b.textContent=n;b.onclick=()=>choose(i);$('#flavors').append(b)});
function serve(){if(state!=='play'||cleaning)return;
 const held=cream.points.filter(p=>p.held);
 if(!held.length)return;
 let mass=2*held.length, right=2*held.filter(p=>p.flavor===wanted).length;
 let ok=Math.abs(mass-target)<=10&&right/mass>=.85;
 if(ok){streak++;let gain=5+Math.min(streak,5);pay+=gain;sales++;say('客人收下甜筒！工资 +¥'+gain+' · 连单 '+streak)}
 else{streak=0;say('客人退单：'+(right/mass<.85?'口味不对':'份量超出 ±10 克')+'，重新做一支');}
 cream.remove(p=>p.held);if(ok)order()}
function wipe(){if(state==='play'&&spills.length&&!cleaning){cleaning=1.3;pour=false}}
function pause(){if(state==='play'){state='pause';pour=false;drag=null;keys.clear();modal('歇一会儿','班次计时已暂停。','继续营业')}}
$('#serve').onclick=serve;$('#clean').onclick=wipe;$('#pause').onclick=pause;
$('#start').onclick=()=>{if(state!=='pause')reset();dialog.close();state='play';$('#start').blur()};
dialog.oncancel=e=>e.preventDefault();
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
let drag=null;
canvas.onpointerdown=e=>{
 if(state!=='play'||drag)return;
 canvas.setPointerCapture(e.pointerId);
 drag={id:e.pointerId,x:e.clientX,y:e.clientY,cup:aim,rim:aimY};
 pour=true;
};
canvas.onpointermove=e=>{
 if(drag?.id!==e.pointerId)return;
 const b=canvas.getBoundingClientRect();
 aim=clamp(drag.cup+(e.clientX-drag.x)*720/b.width,120,600);
 aimY=clamp(drag.rim+(e.clientY-drag.y)*380/b.height,115,269);
};
canvas.onlostpointercapture=()=>{drag=null;pour=false};
$('#pour').onpointerdown=e=>{if(state==='play'){e.target.setPointerCapture(e.pointerId);pour=true}};
$('#pour').onlostpointercapture=()=>pour=false;
onkeydown=e=>{if(state!=='play')return;if(['Space','ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Enter'].includes(e.code)){e.preventDefault();keys.add(e.code);if(e.code==='Enter'&&!e.repeat)serve()}};
onkeyup=e=>keys.delete(e.code);onblur=pause;
function update(dt){
 left-=dt;if(left<=0){left=0;state='end';keys.clear();modal('夜班工资单','合格订单　'+sales+' 单\n底薪　¥30\n订单与连单收入　¥'+(pay+fines-30)+'\n巡店扣款　¥'+fines+'\n实发工资　¥'+pay,'再上一班');return}
 cycle-=dt;if(cycle<=-3){cycle=7+Math.random()*6;audited=false}
 boss=cycle>2?'远处理账':cycle>0?'脚步靠近…':'正在巡店';
 if(cycle<=0&&spills.length&&!audited){audited=true;pay-=3;fines+=3;say('老板发现地面污渍，工资 −¥3')}
 if(cleaning){cleaning=Math.max(0,cleaning-dt);if(!cleaning){spills.length=0;say('地板擦干净了')}}
 tipTime-=dt;
 aim=Math.max(140,Math.min(580,aim+((keys.has('ArrowRight')?1:0)-(keys.has('ArrowLeft')?1:0))*220*dt));
 aimY=clamp(aimY+((keys.has('ArrowDown')?1:0)-(keys.has('ArrowUp')?1:0))*140*dt,115,269);
 const old=cup, oldY=rim;
 cup+=clamp((aim-cup)*12,-320,320)*dt;
 rim+=clamp((aimY-rim)*12,-220,220)*dt;
 cream.step(dt,cup,rim,cup-old,rim-oldY,(pour||keys.has('Space'))&&!cleaning,flavor);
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
 poly([[cup-34,rim],[cup+34,rim],[cup,rim+69]],'#dd995d');for(let i=1;i<5;i++){let w=34-i*6;box(cup-w,rim+i*12,w*2,2,'#ae6e4d')}
 cream.draw(g,colors);
 for(let p of spills)oval(p.x,353,Math.min(30,5+Math.sqrt(p.m)*2),3,colors[p.f],true);
 box(505,68,169,70,'#fff0cd');box(505,68,169,5,cycle<=2?'#b33e50':'#488473');label(517,97,'店长 / 巡视窗',16);label(517,121,boss,18);
 $('#clock').textContent='收班 '+Math.ceil(left)+'s　¥'+pay;$('#order').textContent='票 #'+String(serial).padStart(2,'0')+'　'+names[wanted]+' '+target+' 克';$('#weight').textContent='筒内 '+(2*cream.points.filter(p=>p.held).length)+' 克 / 容差 ±10';$('#notice').textContent=cleaning?'正在擦地板…':tipTime>0?tip:spills.length?'地上有奶油，趁店长转身擦掉。':'按住台面挤花，左右小幅折返铺底，边堆边降低甜筒。';
}
reset();draw();modal('半勺夜班','今晚值班 90 秒，底薪 ¥30。按票选口味。按住台面出料，拖动甜筒上下左右接住奶油带。先抬高靠近喷嘴，再缓慢左右折返，逐层降低甜筒。松手收尾，等重量稳定后交单。\n\n高塔急移会倒，偏到边上的奶油会慢慢融落。连单有小费，擦地需要 1.3 秒；老板看到污渍要扣 ¥3。','打卡上班');
let last=performance.now(),acc=0;function frame(now){if(state==='play'){acc+=Math.min(.08,(now-last)/1000);while(acc>=1/120&&state==='play'){update(1/120);acc-=1/120}draw()}last=now;requestAnimationFrame(frame)}requestAnimationFrame(frame);
