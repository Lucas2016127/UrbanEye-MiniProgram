// Triangular filter widened by the reduction ratio. Pixel centres, cropped
// edge support, and rounding after each axis match Pillow RGB BILINEAR.
const UNIT = 1 << 22
const HALF = UNIT >> 1

function axis(src, dst) {
  const scale = src / dst
  const radius = Math.max(1, scale)
  const first = new Int32Array(dst)
  const offsets = new Int32Array(dst + 1)
  const weights = []
  let span = 0
  for (let i=0; i<dst; i++) {
    const center = (i+0.5)*scale
    const left = Math.max(0, Math.floor(center-radius+0.5))
    const right = Math.min(src, Math.floor(center+radius+0.5))
    first[i] = left
    span = Math.max(span, right-left)
    let sum = 0
    for (let j=left; j<right; j++) {
      const v = Math.max(0, 1-Math.abs((j+0.5-center)/radius))
      sum += v
      weights.push(v)
    }
    offsets[i+1] = weights.length
    for (let j=offsets[i]; j<weights.length; j++)
      weights[j] = Math.floor(weights[j]/sum*UNIT+0.5)
  }
  return { first, offsets, weights: Int32Array.from(weights), span }
}

function makePlan(w,h,size) {
  const x=axis(w,size), y=axis(h,size)
  return { w,h,size,x,y, ring:new Uint8Array(y.span*size*3), indices:new Int32Array(y.span) }
}

function filterRow(src, start, plan, row) {
  const { size,w,x,ring }=plan
  if (w===size) {
    for(let i=0; i<size; i++,start+=4) {
      ring[row++]=src[start]
      ring[row++]=src[start+1]
      ring[row++]=src[start+2]
    }
    return
  }
  const { first,offsets,weights }=x
  for(let i=0;i<size;i++) {
    let r=HALF,g=HALF,b=HALF
    let j=start+first[i]*4
    for(let t=offsets[i]; t<offsets[i+1];t++,j+=4) {
      const v=weights[t]
      r+=src[j]*v
      g+=src[j+1]*v
      b+=src[j+2]*v
    }
    ring[row++]=r>>22
    ring[row++]=g>>22
    ring[row++]=b>>22
  }
}

// Keep only the source rows needed by one output row. Reset the cursor
// for every frame so reused memory never carries an earlier image over.
function resizeRGB(src, out, plan) {
  const { w,h,size,y,ring,indices }=plan
  const { first,offsets,weights,span }=y
  const plane=size*size, inv=1/255
  if(src.length<w*h*4 || out.length<plane*3) throw Error('影像緩衝區大小不足')
  let next=0,d=0
  for(let line=0;line<size;line++) {
    const base=offsets[line], count=offsets[line+1]-base
    const end=first[line]+count
    while(next<end) {
      filterRow(src,next*w*4,plan,(next%span)*size*3)
      next++
    }
    for(let j=0;j<count;j++) indices[j]=((first[line]+j)%span)*size*3
    for(let i=0;i<size*3;i+=3,d++) {
      let r=HALF,g=HALF,b=HALF
      for(let t=0;t<count;t++) {
        const p=indices[t]+i,v=weights[base+t]
        r+=ring[p]*v
        g+=ring[p+1]*v
        b+=ring[p+2]*v
      }
      out[d]=(r>>22)*inv
      out[plane+d]=(g>>22)*inv
      out[2*plane+d]=(b>>22)*inv
    }
  }
  return out
}
module.exports={makePlan,resizeRGB}
