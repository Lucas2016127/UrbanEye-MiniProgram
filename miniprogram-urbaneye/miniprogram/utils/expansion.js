// Experimental, class-independent visual cue. Compare a central high-contrast silhouette
// with the surrounding border. This does not estimate depth, class, or time to impact.
const COLS=64, ROWS=36
const N=COLS*ROWS

class ExpansionMonitor {
  constructor(){
    this.grid=new Uint8Array(N)
    this.queue=new Uint16Array(N)
    this.lastCue=-Infinity
    this.reset()
  }
  reset(){
    this.previous=null
    this.count=0
  }
  silhouette(frame){
    const {data,width,height}=frame
    if(width<COLS || height<ROWS*2 || !data || data.byteLength!==width*height*4) return null
    const rgba=ArrayBuffer.isView(data)?new Uint8Array(data.buffer,data.byteOffset,data.byteLength):new Uint8Array(data)
    const grid=this.grid,queue=this.queue,border=[]
    for(let y=0;y<ROWS;y++){
      const row=Math.floor((y+0.5)*height/(ROWS*2))*width
      for(let x=0;x<COLS;x++){
        const p=(row+Math.floor((x+0.5)*width/COLS))*4
        const v=(rgba[p]*77+rgba[p+1]*150+rgba[p+2]*29)>>8
        grid[y*COLS+x]=v
        if(!x || !y || x===COLS-1 || y===ROWS-1) border.push(v)
      }
    }
    border.sort((a,b)=>a-b)
    const bg=border[border.length>>1]
    if(bg<48 || border[Math.floor(border.length*0.8)]-border[Math.floor(border.length*0.2)]>55) return null
    for(let i=0;i<N;i++) grid[i]=grid[i]<bg-48?1:grid[i]>bg+48?2:0
    let best=null
    for(let i=0;i<N;i++){
      const polarity=grid[i]
      if(!polarity) continue
      let l=COLS,r=0,t=ROWS,b=0,tail=1
      queue[0]=i
      grid[i]=0
      for(let k=0;k<tail;k++){
        const p=queue[k],x=p%COLS,y=Math.floor(p/COLS)
        l=Math.min(l,x); r=Math.max(r,x); t=Math.min(t,y); b=Math.max(b,y)
        for(let d=0;d<4;d++){
          if((d===0 && !x) || (d===1 && x===COLS-1)) continue
          const q=p+(d===0?-1:d===1?1:d===2?-COLS:COLS)
          if(grid[q]===polarity){queue[tail++]=q;grid[q]=0}
        }
      }
      const w=r-l+1,h=b-t+1,cx=(r+l)/2,cy=(b+t)/2
      if(!l || !t || b===ROWS-1 || r===COLS-1 || w<7 || h<4 || tail<45 ||
          tail>N*0.5 || tail<w*h*0.5 || Math.abs(cx-COLS/2)>COLS*0.18) continue
      if(!best || tail>best.area) best={cx,cy,w,h,area:tail,polarity,bg,
        bbox:[l*width/COLS,t*height/(ROWS*2),w*width/COLS,h*height/(ROWS*2)]}
    }
    return best
  }
  observe(frame,now,eligible){
    const curr=eligible?this.silhouette(frame):null
    if(!curr){this.reset();return null}
    const prev=this.previous
    const grows=prev && now-prev.time>=70 && now-prev.time<=500 &&
      Math.abs(curr.bg-prev.bg)<22 && curr.polarity===prev.polarity &&
      Math.hypot(curr.cx-prev.cx,curr.cy-prev.cy)<=2.5 &&
      curr.w>prev.w && curr.h>prev.h && curr.area>=prev.area*1.16 && curr.area<prev.area*2.6
    this.previous={...curr,time:now}
    this.count=grows?this.count+1:1
    if(this.count<3) return null
    const announce=this.count===3 && now-this.lastCue>=5000
    if(announce) this.lastCue=now
    return {bbox:curr.bbox,announce}
  }
}

// Synthetic fixtures for a local, repeatable UI demonstration. No camera or experiment storage.
function runExpansionCheck(){
  return [
    {name:'持續放大',sizes:[10,14,18],expected:true},
    {name:'原地不動',sizes:[14,14,14],expected:false},
    {name:'逐漸縮小',sizes:[18,14,10],expected:false},
    {name:'晃動時放大',sizes:[10,14,18],expected:false,shake:true}
  ].map(row=>{
    const monitor=new ExpansionMonitor()
    let flagged=false
    const frames=row.sizes.map((size,i)=>{
      const data=new Uint8Array(COLS*ROWS*2*4).fill(210)
      for(let y=18-size/2;y<18+size/2;y++){
        const start=(y*COLS+32-size/2)*4
        data.fill(40,start,start+size*4)
      }
      const cue=monitor.observe({width:COLS,height:ROWS*2,data},i*150,!row.shake)
      if(cue) flagged=true
      return {id:i,size:size*2}
    })
    return {name:row.name,frames,flagged,pass:row.expected===flagged}
  })
}
module.exports={ExpansionMonitor,runExpansionCheck}
