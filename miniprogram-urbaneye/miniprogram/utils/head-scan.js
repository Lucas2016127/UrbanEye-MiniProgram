// A second pass on the SAME exposure. Preserve full-frame coordinates for calibration and tracking.
const {MODEL_CONFIG,THRESHOLDS}=require('./constants')
const {getScenePartition}=require('./geometry')
const {boundingBoxIoU}=require('./tracker')
const classes=new Set([...MODEL_CONFIG.airborneClasses, 'scaffolding'])

function region(width,height,pose,settings) {
  const w=Math.round(width*0.6), h=Math.round(height*0.6)
  const boundary=getScenePartition(width,height,pose,settings).headChestBoundaryY
  const y=Math.max(0,Math.min(height-h,Math.round(boundary-h*0.72)))
  return {x:Math.floor((width-w)/2), y, width:w, height:h}
}

function merge(full,local,roi) {
  const out=full.slice()
  for(const pred of local.slice().sort((a,b)=>b.score-a.score)){
    if (!classes.has(pred.class) || !Number.isFinite(pred.score) || pred.score<0.5) continue
    const [x,y,w,h]=pred.bbox
    // Reject partial boxes cut by a crop edge. Do not turn a fragment into a new range estimate.
    if(!(w>=4 && h>=4 && x>=1 && y>=1 && x+w<=roi.width-1 && y+h<=roi.height-1)) continue
    const box=[x+roi.x,y+roi.y,w,h]
    if(out.some(p=>{
      const iou=boundingBoxIoU(p.bbox,box)
      const [px,py,pw,ph]=p.bbox
      const area=Math.max(0,Math.min(px+pw,box[0]+w)-Math.max(px,box[0]))*
        Math.max(0,Math.min(py+ph,box[1]+h)-Math.max(py,box[1]))
      return iou>=0.28 || area>=0.65*Math.min(w*h,pw*ph)
    })) continue
    out.push({...pred,bbox:box,fromHeadScan:true})
  }
  return out
}

class HeadScan {
  constructor(){
    this.next=0
    this.status='等待全畫面穩定'
    this.total=0
    this.added=0
    this.disabled=false
    this.burst=0
    this.pendingTimer=null
    this.pendingCancel=null
  }
  cancel(){
    if(this.pendingTimer){clearTimeout(this.pendingTimer);this.pendingTimer=null}
    if(this.pendingCancel){
      const fn=this.pendingCancel
      this.pendingCancel=null
      fn()
    }
  }
  prepare(frame,pose,settings,now,info) {
    if(settings.headScanEnabled!==true) return {state:'off',text:'已關閉'}
    if(settings.algorithmMode!=='full_fusion') return {state:'control',text:'對照模式不補掃'}
    if(settings.lowPowerMode) return {state:'power',text:'低耗電模式暫停'}
    if(this.disabled) return {state:'disabled',text:this.status}
    if(info.warming || info.busy || info.lowLight || info.shaking || info.slow) {
      return {state:'deferred',text:'優先處理全畫面'}
    }
    if(now<this.next && !info.sampling) return {state:'interval',text:this.status}
    if(frame.width<160 || frame.height<160 || frame.data.byteLength!==frame.width*frame.height*4) {
      return {state:'size',text:'畫面解像度不足'}
    }
    const roi=region(frame.width,frame.height,pose,settings)
    const length=roi.width*roi.height*4
    if (!this.pixels || this.pixels.length!==length) this.pixels=new Uint8Array(length)
    const src=ArrayBuffer.isView(frame.data)
      ? new Uint8Array(frame.data.buffer,frame.data.byteOffset,frame.data.byteLength)
      : new Uint8Array(frame.data)
    // Camera buffers may be reused once the first inference yields.
    for(let row=0;row<roi.height;row++){
      const offset=((roi.y+row)*frame.width+roi.x)*4
      this.pixels.set(src.subarray(offset,offset+roi.width*4),row*roi.width*4)
    }
    return {state:'ready',roi}
  }
  async run(engine,full,plan,now) {
    const {roi}=plan
    const started=Date.now()
    if(started-now>110 || full.some(p=>p.bbox[3]>roi.height*0.8)){
      return {state:'busy',text:'優先處理全畫面'}
    }
    this.next=now+1000
    const timeoutMs=THRESHOLDS.HEAD_SCAN_TIMEOUT_MS || 350
    let timedOut=false
    let cancelled=false
    const signal={cancelled:false}
    try {
      const inferPromise=Promise.resolve().then(()=>engine.runNativeFrame(this.pixels.buffer,roi.width,roi.height,{aux:true,signal}))
      inferPromise.catch(()=>{})
      const guardPromise=new Promise(resolve=>{
        this.pendingCancel=()=>{cancelled=true;signal.cancelled=true;resolve(null)}
        this.pendingTimer=setTimeout(()=>{
          this.pendingTimer=null
          this.pendingCancel=null
          timedOut=true
          signal.cancelled=true
          resolve(null)
        },timeoutMs)
      })
      let local
      try {
        local=await Promise.race([inferPromise,guardPromise])
      } finally {
        if(this.pendingTimer){clearTimeout(this.pendingTimer);this.pendingTimer=null}
        this.pendingCancel=null
      }
      if(cancelled) {
        signal.cancelled=true
        if(typeof engine.discardAuxSession==='function') engine.discardAuxSession()
        return {state:'cancelled',text:''}
      }
      const ms=Math.max(0,Date.now()-started)
      if(timedOut) {
        signal.cancelled=true
        if(typeof engine.discardAuxSession==='function') engine.discardAuxSession()
        this.disabled=true
        this.status='補掃逾時，本次只用全畫面'
        return {state:'timeout',text:this.status,ms}
      }
      if(ms>220 || Date.now()-now>320) {
        this.disabled=true
        this.status='補掃耗時過長，本次只用全畫面'
        return {state:'slow',text:this.status,ms}
      }
      const predictions=merge(full,local,roi)
      const added=predictions.length-full.length
      this.total++
      this.added+=added
      // Get confirmation frames without running two inferences on every frame indefinitely.
      this.burst=added && this.burst<2 ? this.burst+1 : 0
      if(this.burst) this.next=now+100
      this.status='已掃 '+this.total+' 次 · 新增候選框 '+this.added+' 個 · 最近 '+ms+' ms'
      return {state:'ok',text:this.status,ms,roi,added,predictions,full}
    } catch (_) {
      signal.cancelled=true
      if(typeof engine.discardAuxSession==='function') engine.discardAuxSession()
      this.disabled=true
      this.status='補掃不可用，本次只用全畫面'
      return {state:'error',text:this.status}
    }
  }
}

// Compare raw class presence on one exposure. Neither a confirmed alert nor an independent trial.
function pairedResult(scan,expected) {
  if(!scan) return {}
  const values={scanState:scan.state,scanMs:scan.ms}
  if(scan.state!=='ok') return values
  return {...values,scanAdded:scan.added,
    fullFound:scan.full.some(p=>p.class===expected),
    combinedFound:scan.predictions.some(p=>p.class===expected)}
}
module.exports={HeadScan,region,merge,pairedResult}
