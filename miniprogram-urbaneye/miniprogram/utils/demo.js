// Synthetic boxes exercise the same tracker and alert path. No camera or model output.
const stages = [
  { name: '路邊電單車', object: 'motorcycle', box: [88, 169, 194, 143] },
  { name: '前方施工路障', object: 'construction_barrier', box: [123, 126, 234, 206] },
  { name: '頭頂凸出招牌', object: 'protruding_signboard', box: [136, 36, 250, 238] }
]
function demoFrame(step) {
  const stage = stages[step]
  return [{class:stage.object, bbox:stage.box.slice(), score:1}]
}
function drawStreet(ctx,step) {
  const rect = (c,x,y,w,h) => { ctx.fillStyle=c; ctx.fillRect(x,y,w,h) }
  function circle(c,x,y,r) {
    ctx.fillStyle=c
    ctx.beginPath()
    ctx.arc(x,y,r,0,Math.PI*2)
    ctx.fill()
  }
  rect('#1c4259',0,0,480,360)
  circle('#f9d092',285,76,23)
  for (let i=0;i<12;i++) {
    const y=38+(i*47)%107
    rect(i%2 ? '#11253b':'#17324b',i*40,y,40,225-y)
    for (let j=0;j<3;j++) for(let k=y+13;k<207;k+=21) {
      rect((j+i+k)%4 ? '#345569':'#c59c66',i*40+4+j*11,k,6,9)
    }
  }
  rect('#27384a',0,218,480,142)
  for(let i=0;i<8;i++) rect('#45586b',i*67-26,290,44,31)
  ctx.lineWidth=5
  ctx.strokeStyle='#8fa2ae'
  ctx.beginPath()
  ctx.moveTo(0,347); ctx.lineTo(174,218)
  ctx.moveTo(480,347); ctx.lineTo(306,218); ctx.stroke()
  if (step===0) {
    for (const x of [124,246]) {
      circle('#08131f',x,277,34)
      circle('#88a8bc',x,277,19)
      circle('#24384b',x,277,10)
    }
    rect('#eb7750',96,225,109,38)
    rect('#121d2e',92,212,84,14)
    rect('#eb7750',218,181,23,89)
    rect('#fdedd0',229,193,19,14)
    rect('#121d2e',196,176,45,8)
    rect('#eb7750',177,253,58,15)
  } else if (step===1) {
    for (const x of [149,309]) {
      rect('#91a7ae',x,140,22,185)
      rect('#0a1525',x-19,310,60,20)
    }
    for(const y of [147,222]) {
      rect('#f8f2db',124,y,231,56)
      for (let x=125;x<325;x+=57) {
        ctx.fillStyle='#e14c31';ctx.beginPath()
        ctx.moveTo(x+22,y);ctx.lineTo(x+56,y);ctx.lineTo(x+34,y+56);ctx.lineTo(x,y+56);ctx.fill()
      }
    }
  } else {
    rect('#13212e',431,0,49,360)
    rect('#8398a8',358,70,73,16);rect('#8398a8',358,212,73,16)
    rect('#f1d49e',138,38,246,234);rect('#a83030',146,46,230,218)
    ctx.fillStyle='#fff6d8';ctx.font='bold 63px sans-serif'
    ctx.fillText('茶 餐',186,138);ctx.fillText('廳',231,218)
  }
}
module.exports={stages,demoFrame,drawStreet}

