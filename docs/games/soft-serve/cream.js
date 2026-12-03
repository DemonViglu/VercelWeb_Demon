/* A strand is sampled at equal mass intervals. Constraints are solved in world
   coordinates so the cone can move out from under an unsupported fold. */
class SoftServe {
  constructor() {
    this.points = [];
    this.puddles = [];
    this.tail = null;
    this.feed = 0;
    this.phase = 0;
  }
  step(dt, x, y, dx, dy, open, flavor) {
    const pts = this.points;
    this.phase += dt*13;
    if (open) {
      this.feed -= dt;
      if (this.feed <= 0) {
        this.feed += .034;
        const p = {x:360+1.4*Math.sin(this.phase), y:84, vx:0, vy:158, prev:this.tail, bonds:[], flavor, warm:0, held:false};
        pts.push(p);
        this.tail = p;
      }
    } else { this.tail = null; this.feed = 0; }
    for (const p of pts) {
      p.oldX=p.x; p.oldY=p.y;
      if(p.held){
        const drag=.075*(1-.7*p.warm);
        p.vx+=(dx/dt-p.vx)*drag;
        p.vy+=(dy/dt-p.vy)*drag;
        p.vx+=Math.sign(p.x-x)*p.warm*p.warm*80*dt;
      }
      p.vy+=570*dt;
      p.x+=p.vx*dt; p.y+=p.vy*dt;
      if(p.anchor!==undefined && (Math.abs(p.x-x-p.anchor)>8 || p.y<y-13 || p.warm>.9)) delete p.anchor;
      p.base=false; p.neighbors=[];
      p.bonds=p.bonds.filter(b=>!b.q.gone && p.warm<.85 && b.q.warm<.85 && Math.hypot(p.x-b.q.x,p.y-b.q.y)<17);
      if (p.held && Math.abs(p.x-x)>26) p.warm=Math.min(1,p.warm+dt*.34);
    }
    for (let iter=0;iter<4;iter++) {
      const grid=new Map();
      for (const p of pts) {
        for(const bond of p.bonds) this.relax(p,bond.q,bond.length,.45*(1-p.warm));
        const prev=p.prev;
        if (prev) {
          const stretch=Math.hypot(prev.x-p.x,prev.y-p.y);
          if(stretch>20 || (p.warm>.93 && stretch>7.3)) p.prev=null;
          else {
            this.relax(p,prev,5.7,.76-p.warm*.46);
            if(prev.prev) {
              const span=Math.hypot(p.x-prev.prev.x,p.y-prev.prev.y);
              if(span<10.8) this.relax(p,prev.prev,10.8,.28*(1-p.warm));
            }
          }
        }
        const gx=Math.floor(p.x/14), gy=Math.floor(p.y/14);
        for(let i=-1;i<=1;i++) for(let j=-1;j<=1;j++) {
          const bucket=grid.get(gx+i+128*(gy+j));
          if(!bucket) continue;
          for(const q of bucket) {
            if(p.prev===q || p.prev?.prev===q) continue;
            const d=Math.hypot(p.x-q.x,p.y-q.y);
            const width=11.8-2.8*Math.max(q.warm,p.warm);
            if(d<width) this.relax(p,q,width,.83);
            if(iter===3 && d<width+1.8){
              p.neighbors.push(q);q.neighbors.push(p);
              if((p.held||q.held) && p.warm<.65 && p.bonds.length<4 && !p.bonds.some(b=>b.q===q))
                p.bonds.push({q,length:Math.max(width,d)});
            }
          }
        }
        const cell=gx+128*gy;
        if(!grid.has(cell))grid.set(cell,[]);
        grid.get(cell).push(p);
        if(p.anchor!==undefined) p.x+=(x+p.anchor-p.x)*.55;
        const offset=p.x-x, surface=y+7-10*(offset/34)**2;
        if(Math.abs(offset)<35 && p.y>=surface-5 && p.oldY<=surface+6+Math.abs(dy)) {
          p.y=surface-5;
          p.x+=(dx-(p.x-p.oldX))*.45;
          p.base=true;
          if(p.anchor===undefined && p.warm<.85)p.anchor=offset;
        }
      }
    }
    const stack=[];
    for(const p of pts) {
      p.vx=(p.x-p.oldX)/dt*.994; p.vy=(p.y-p.oldY)/dt*.995;
      if(p.prev){p.neighbors.push(p.prev);p.prev.neighbors.push(p)}
      p.held=p.base;
      if(p.base) stack.push(p);
    }
    while(stack.length) {
      const p=stack.pop();
      for(const q of p.neighbors) if(!q.held && q.y<=y+9 && Math.abs(q.x-x)<57 && Math.abs(q.vy)<130) {
        q.held=true; stack.push(q);
      }
    }
    for(const p of pts) if(p.y>=350) {
      p.gone=true;
      let pool=this.puddles.find(q=>q.f===p.flavor && Math.abs(q.x-p.x)<16);
      if(!pool){pool={x:p.x,f:p.flavor,m:0};this.puddles.push(pool)}
      pool.m++;
    }
    this.remove(p=>p.gone);
  }
  relax(p,q,len,k) {
    let dx=q.x-p.x,dy=q.y-p.y;
    if(Math.abs(dx)+Math.abs(dy)<.0001) dx=.001;
    const d=Math.hypot(dx,dy), corr=(d-len)*k*.5/d;
    p.x+=dx*corr; p.y+=dy*corr; q.x-=dx*corr; q.y-=dy*corr;
  }
  remove(test) {
    for(const p of this.points) if(test(p)) p.gone=true;
    for(const p of this.points) if(p.prev?.gone) p.prev=null;
    if(this.tail?.gone)this.tail=null;
    this.points=this.points.filter(p=>!p.gone);
  }
  draw(g,colors) {
    const shade=['#bd5c77','#c69760','#529e86'];
    g.lineCap='round';g.lineJoin='round';
    for(const [width,ink,offset] of [[13,shade,1],[10,colors,0],[2,['#ffd4de','#fff9de','#d2f5db'],-2.5]]) {
      for(let f=0;f<3;f++){
        g.beginPath();
        for(const p of this.points) if(p.flavor===f){
          const q=p.prev||p;
          g.moveTo(q.x,q.y+offset);g.lineTo(p.x+.05,p.y+offset);
        }
        g.lineWidth=width;g.strokeStyle=ink[f];g.stroke();
      }
    }
  }
}
