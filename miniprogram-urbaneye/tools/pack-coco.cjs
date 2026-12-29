'use strict';
/**
 * Build the FULL 80-class COCO-SSD Lite MobileNetV2 ONNX graph from the local TFJS model.
 * - Pure Node.js (zero external dependencies)
 * - Exports ALL 80 standard COCO categories (no class restriction)
 * - Folds all Depthwise Mul/Add, FusedBatchNorm, and BiasAdd directly into static Conv(X, W, B)
 * - Uses static FP16 Conv initializers with FP32 I/O (only 3 Cast nodes total, matching YOLO11n on WeChat XNet)
 * - Outputs ONNX IR 7 / opset 12 and splits into <=1.5 MB WeChat subpackages (ssd1..ssdN)
 *
 * Run from project root: node tools/pack-coco.cjs
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.resolve(__dirname, '..');
const source = path.resolve(root, '../程式4.0/vendor/tensorflow/coco-ssd');
const dest = path.join(root, 'miniprogram');

// All 80 standard COCO categories (indices 1..90 in 91-channel ClassPredictor; index 0 is background).
// Exact match with vendor/tensorflow/coco-ssd.min.js
const COCO_CLASSES = [
  [1, 'person'], [2, 'bicycle'], [3, 'car'], [4, 'motorcycle'], [5, 'airplane'],
  [6, 'bus'], [7, 'train'], [8, 'truck'], [9, 'boat'], [10, 'traffic light'],
  [11, 'fire hydrant'], [13, 'stop sign'], [14, 'parking meter'], [15, 'bench'], [16, 'bird'],
  [17, 'cat'], [18, 'dog'], [19, 'horse'], [20, 'sheep'], [21, 'cow'],
  [22, 'elephant'], [23, 'bear'], [24, 'zebra'], [25, 'giraffe'], [27, 'backpack'],
  [28, 'umbrella'], [31, 'handbag'], [32, 'tie'], [33, 'suitcase'], [34, 'frisbee'],
  [35, 'skis'], [36, 'snowboard'], [37, 'sports ball'], [38, 'kite'], [39, 'baseball bat'],
  [40, 'baseball glove'], [41, 'skateboard'], [42, 'surfboard'], [43, 'tennis racket'], [44, 'bottle'],
  [46, 'wine glass'], [47, 'cup'], [48, 'fork'], [49, 'knife'], [50, 'spoon'],
  [51, 'bowl'], [52, 'banana'], [53, 'apple'], [54, 'sandwich'], [55, 'orange'],
  [56, 'broccoli'], [57, 'carrot'], [58, 'hot dog'], [59, 'pizza'], [60, 'donut'],
  [61, 'cake'], [62, 'chair'], [63, 'couch'], [64, 'potted plant'], [65, 'bed'],
  [67, 'dining table'], [70, 'toilet'], [72, 'tv'], [73, 'laptop'], [74, 'mouse'],
  [75, 'remote'], [76, 'keyboard'], [77, 'cell phone'], [78, 'microwave'], [79, 'oven'],
  [80, 'toaster'], [81, 'sink'], [82, 'refrigerator'], [84, 'book'], [85, 'clock'],
  [86, 'vase'], [87, 'scissors'], [88, 'teddy bear'], [89, 'hair drier'], [90, 'toothbrush']
];
const CLASS_IDS = COCO_CLASSES.map(c => c[0]);
const CLASS_NAMES = COCO_CLASSES.map(c => c[1]);

// ---- Float32 -> IEEE-754 Float16 encoder (round-to-nearest-even) ----
const f32Tmp = new Float32Array(1);
const u32Tmp = new Uint32Array(f32Tmp.buffer);
function float32ToFloat16Bits(val) {
  if (!Number.isFinite(val)) throw new Error('Non-finite weight value: ' + val);
  f32Tmp[0] = val;
  const x = u32Tmp[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = ((x >>> 23) & 0xff) - 127 + 15;
  let mant = x & 0x007fffff;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mant = (mant | 0x00800000) >>> (1 - exp);
    if ((mant & 0x00001000) && ((mant & 0x00002fff) !== 0)) mant += 0x00002000;
    return sign | (mant >>> 13);
  }
  if (exp >= 31) {
    // Clamp safely to max finite FP16 (65504) if tiny overflow occurs
    return sign | 0x7bff;
  }
  // Round to nearest even
  const roundBit = mant & 0x00001000;
  const sticky = mant & 0x00000fff;
  let halfMant = mant >>> 13;
  if (roundBit && (sticky !== 0 || (halfMant & 1))) {
    halfMant++;
    if (halfMant === 0x0400) {
      halfMant = 0;
      exp++;
      if (exp >= 31) return sign | 0x7bff;
    }
  }
  return sign | (exp << 10) | halfMant;
}

function toFp16Buffer(f32) {
  const u16 = new Uint16Array(f32.length);
  for (let i = 0; i < f32.length; i++) u16[i] = float32ToFloat16Bits(f32[i]);
  return Buffer.from(u16.buffer, u16.byteOffset, u16.byteLength);
}

function toFp32Buffer(f32) {
  const arr = f32 instanceof Float32Array ? f32 : Float32Array.from(f32);
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

function toInt64Buffer(vals) {
  const buf = Buffer.alloc(vals.length * 8);
  for (let i = 0; i < vals.length; i++) buf.writeBigInt64LE(BigInt(vals[i]), i * 8);
  return buf;
}

// ---- Minimal Protobuf encoder for ONNX ----
function varint(n) {
  let v = BigInt(n);
  if (v < 0n) v = BigInt.asUintN(64, v);
  const out = [];
  while (v >= 128n) {
    out.push(Number((v & 127n) | 128n));
    v >>= 7n;
  }
  out.push(Number(v));
  return Buffer.from(out);
}
function fieldBytes(num, buf) {
  const b = Buffer.isBuffer(buf) ? buf : Buffer.from(buf, 'utf8');
  return Buffer.concat([varint((num << 3) | 2), varint(b.length), b]);
}
function fieldVarint(num, val) {
  return Buffer.concat([varint((num << 3) | 0), varint(val)]);
}
function fieldFloat(num, val) {
  const b = Buffer.alloc(4);
  b.writeFloatLE(val, 0);
  return Buffer.concat([varint((num << 3) | 5), b]);
}
function series(num, list, fn) {
  return Buffer.concat(list.map(v => fn(num, v)));
}
function attr(name, val) {
  if (Array.isArray(val)) {
    return Buffer.concat([fieldBytes(1, name), fieldVarint(20, 7), series(8, val, fieldVarint)]);
  }
  if (typeof val === 'number' && !Number.isInteger(val)) {
    return Buffer.concat([fieldBytes(1, name), fieldVarint(20, 1), fieldFloat(2, val)]);
  }
  return Buffer.concat([fieldBytes(1, name), fieldVarint(20, 2), fieldVarint(3, val)]);
}
function valueInfo(name, dims, elemType = 1) {
  const shape = series(1, dims, (n, d) => fieldBytes(n, fieldVarint(1, d)));
  const tensorType = Buffer.concat([fieldVarint(1, elemType), fieldBytes(2, shape)]);
  return Buffer.concat([fieldBytes(1, name), fieldBytes(2, fieldBytes(1, tensorType))]);
}
function tensorProto(name, dims, dataType, rawBuf) {
  return Buffer.concat([
    series(1, dims, fieldVarint),
    fieldVarint(2, dataType),
    fieldBytes(8, name),
    fieldBytes(9, rawBuf)
  ]);
}

// ---- Load TFJS graph & weights ----
const manifest = JSON.parse(fs.readFileSync(path.join(source, 'model.json'), 'utf8'));
const nodes = manifest.modelTopology.node;
const nodeIds = new Map();
nodes.forEach((n, i) => nodeIds.set(n.name, i));
const getInputs = i => (nodes[i].input || []).map(x => nodeIds.get(x.split(':')[0]));

const weights = new Map();
for (const group of manifest.weightsManifest) {
  const raw = Buffer.concat(group.paths.map(p => fs.readFileSync(path.join(source, p))));
  let offset = 0;
  for (const w of group.weights) {
    const count = w.shape.reduce((a, b) => a * b, 1);
    const byteLen = count * 4;
    if (w.dtype === 'float32') {
      const data = new Float32Array(count);
      for (let k = 0; k < count; k++) data[k] = raw.readFloatLE(offset + k * 4);
      weights.set(nodeIds.get(w.name), { shape: w.shape.slice(), dtype: 'float32', data });
    } else if (w.dtype === 'int32') {
      const data = new Int32Array(count);
      for (let k = 0; k < count; k++) data[k] = raw.readInt32LE(offset + k * 4);
      weights.set(nodeIds.get(w.name), { shape: w.shape.slice(), dtype: 'int32', data });
    } else {
      throw new Error('Unexpected dtype ' + w.dtype);
    }
    offset += byteLen;
  }
  if (offset !== raw.length) throw new Error('Weight byte length mismatch');
}
if (nodes.length !== 641) throw new Error('Unexpected node count: ' + nodes.length);
const anchorsW = weights.get(1);
if (anchorsW.shape.join(',') !== '1,1917,4') throw new Error('Unexpected anchors shape');

// Build consumer map for nodes[294..597] so we can fold BN / Mul / Add / BiasAdd cleanly into Conv!
const consumers = new Map();
for (let i = 294; i <= 597; i++) {
  for (const inp of getInputs(i)) {
    if (!consumers.has(inp)) consumers.set(inp, []);
    consumers.get(inp).push(i);
  }
}

// Helper: slice 91-class ClassPredictor weights/bias down to the 80 valid COCO classes (dropping background 0 & 10 unused slots)
function sliceClassWeights(wObj) {
  // wObj.shape: [kH, kW, inC, numAnchors * 91]
  const [kH, kW, inC, outC] = wObj.shape;
  const numAnchors = outC / 91;
  if (!Number.isInteger(numAnchors)) throw new Error('Invalid ClassPredictor outC ' + outC);
  const newOutC = numAnchors * CLASS_IDS.length;
  const out = new Float32Array(kH * kW * inC * newOutC);
  const spatialIn = kH * kW * inC;
  for (let p = 0; p < spatialIn; p++) {
    const srcBase = p * outC;
    const dstBase = p * newOutC;
    for (let a = 0; a < numAnchors; a++) {
      for (let c = 0; c < CLASS_IDS.length; c++) {
        out[dstBase + a * CLASS_IDS.length + c] = wObj.data[srcBase + a * 91 + CLASS_IDS[c]];
      }
    }
  }
  return { shape: [kH, kW, inC, newOutC], data: out };
}
function sliceClassBias(bObj) {
  const outC = bObj.data.length;
  const numAnchors = outC / 91;
  const out = new Float32Array(numAnchors * CLASS_IDS.length);
  for (let a = 0; a < numAnchors; a++) {
    for (let c = 0; c < CLASS_IDS.length; c++) {
      out[a * CLASS_IDS.length + c] = bObj.data[a * 91 + CLASS_IDS[c]];
    }
  }
  return out;
}

// Convert TF [kH, kW, inC, outC] -> ONNX Conv [outC, inC, kH, kW]
// or TF Depthwise [kH, kW, C, mult] -> ONNX Depthwise Conv [C*mult, 1, kH, kW]
function transposeConvWeight(wObj, isDepthwise) {
  const [kH, kW, d2, d3] = wObj.shape;
  if (isDepthwise) {
    // [kH, kW, C, mult] -> [C, mult, kH, kW] (for mult=1: [C, 1, kH, kW])
    const out = new Float32Array(wObj.data.length);
    for (let h = 0; h < kH; h++) {
      for (let w = 0; w < kW; w++) {
        for (let c = 0; c < d2; c++) {
          for (let m = 0; m < d3; m++) {
            const src = (((h * kW + w) * d2 + c) * d3) + m;
            const dst = (((c * d3 + m) * kH + h) * kW) + w;
            out[dst] = wObj.data[src];
          }
        }
      }
    }
    return { shape: [d2 * d3, 1, kH, kW], data: out, groups: d2 };
  } else {
    // [kH, kW, inC, outC] -> [outC, inC, kH, kW]
    const out = new Float32Array(wObj.data.length);
    for (let h = 0; h < kH; h++) {
      for (let w = 0; w < kW; w++) {
        for (let ic = 0; ic < d2; ic++) {
          for (let oc = 0; oc < d3; oc++) {
            const src = (((h * kW + w) * d2 + ic) * d3) + oc;
            const dst = (((oc * d2 + ic) * kH + h) * kW) + w;
            out[dst] = wObj.data[src];
          }
        }
      }
    }
    return { shape: [d3, d2, kH, kW], data: out, groups: 1 };
  }
}

// ---- Build ONNX Graph (Static FP16 Conv + Folded BN/Bias, FP32 I/O) ----
const ops = [];
const params = [];

function emit(opType, inputs, output, attrs = {}) {
  const attrBufs = Object.entries(attrs).map(([k, v]) => attr(k, v));
  const node = Buffer.concat([
    series(1, inputs, fieldBytes),
    fieldBytes(2, output),
    fieldBytes(3, output),
    fieldBytes(4, opType),
    series(5, attrBufs, (n, b) => fieldBytes(n, b))
  ]);
  ops.push(node);
  return output;
}

function addFp16(name, dims, f32) {
  let maxAbs = 0;
  for (let i = 0; i < f32.length; i++) {
    const a = Math.abs(f32[i]);
    if (a > maxAbs) maxAbs = a;
  }
  if (maxAbs > 65000) throw new Error(`FP16 overflow risk in ${name}: max=${maxAbs}`);
  params.push(tensorProto(name, dims, 10, toFp16Buffer(f32)));
  return name;
}

function addFp32(name, dims, f32) {
  params.push(tensorProto(name, dims, 1, toFp32Buffer(f32)));
  return name;
}

function addInt64(name, dims, vals) {
  params.push(tensorProto(name, dims, 7, toInt64Buffer(vals)));
  return name;
}

// Shared FP16 scalar constants for Clip(0, 6) [Relu6]
const cZero = addFp16('c_zero', [], [0.0]);
const cSix = addFp16('c_six', [], [6.0]);

// Input Cast: FP32 -> FP16 (only 1 input cast, identical to YOLO11n!)
emit('Cast', ['images'], 'images_fp16', { to: 10 });

const blob = new Map([[292, 'images_fp16']]);
const sizes = new Map([[292, 300]]);
const heads = new Map();
const consumed = new Set();

for (let i = 294; i < 596; i++) {
  if (consumed.has(i)) continue;
  const n = nodes[i];
  const op = n.op;
  if (op === 'Shape' || op === 'StridedSlice' || op === 'Pack' || op === 'Reshape') continue;

  const args = getInputs(i);
  const srcId = blob.has(args[0]) ? args[0] : args[1];
  const x = blob.get(srcId);
  let size = sizes.get(srcId);
  const name = 't' + i;
  const isClass = n.name.includes('/ClassPredictor/');

  if (op === 'Conv2D' || op === 'DepthwiseConv2dNative') {
    const isDepth = op === 'DepthwiseConv2dNative';
    let wRaw = weights.get(args[1]);
    if (isClass) wRaw = sliceClassWeights(wRaw);
    const convW = transposeConvWeight(wRaw, isDepth);
    const outC = convW.shape[0];
    const kStride = convW.shape[1] * convW.shape[2] * convW.shape[3];
    let bias = null;
    let outNodeId = i;
    let headBiasNodeId = null;
    let residualSrcId = null;

    // Inspect immediate single consumer to fold Mul+Add, FusedBatchNorm, BiasAdd, Add, or AddN!
    const nextList = consumers.get(i) || [];
    if (nextList.length === 1) {
      const nextId = nextList[0];
      const nextNode = nodes[nextId];
      const nextArgs = getInputs(nextId);

      if (nextNode.op === 'FusedBatchNorm') {
        // [X, scale, offset, mean, variance]
        const scale = weights.get(nextArgs[1]).data;
        const offset = weights.get(nextArgs[2]).data;
        const mean = weights.get(nextArgs[3]).data;
        const variance = weights.get(nextArgs[4]).data;
        const eps = nextNode.attr.epsilon.f;
        bias = new Float32Array(outC);
        for (let oc = 0; oc < outC; oc++) {
          const factor = scale[oc] / Math.sqrt(variance[oc] + eps);
          const base = oc * kStride;
          for (let k = 0; k < kStride; k++) convW.data[base + k] *= factor;
          bias[oc] = offset[oc] - mean[oc] * factor;
        }
        consumed.add(nextId);
        outNodeId = nextId;
      } else if (nextNode.op === 'Mul') {
        // DepthwiseConv -> Mul(scale) -> Add(bias)
        const scaleArg = nextArgs[0] === i ? nextArgs[1] : nextArgs[0];
        const scale = weights.get(scaleArg).data;
        for (let oc = 0; oc < outC; oc++) {
          const factor = scale[oc];
          const base = oc * kStride;
          for (let k = 0; k < kStride; k++) convW.data[base + k] *= factor;
        }
        consumed.add(nextId);
        outNodeId = nextId;
        const next2List = consumers.get(nextId) || [];
        if (next2List.length === 1 && nodes[next2List[0]].op === 'Add') {
          const addId = next2List[0];
          const addArgs = getInputs(addId);
          const bArg = addArgs[0] === nextId ? addArgs[1] : addArgs[0];
          if (weights.has(bArg)) {
            bias = new Float32Array(weights.get(bArg).data);
            consumed.add(addId);
            outNodeId = addId;
          }
        }
      } else if (nextNode.op === 'BiasAdd') {
        const bArg = nextArgs[0] === i ? nextArgs[1] : nextArgs[0];
        const bObj = weights.get(bArg);
        bias = isClass ? sliceClassBias(bObj) : new Float32Array(bObj.data);
        consumed.add(nextId);
        outNodeId = nextId;
        headBiasNodeId = nextId;
      } else if (nextNode.op === 'Add') {
        const bArg = nextArgs[0] === i ? nextArgs[1] : nextArgs[0];
        if (weights.has(bArg)) {
          bias = new Float32Array(weights.get(bArg).data);
          consumed.add(nextId);
          outNodeId = nextId;
        }
      } else if (nextNode.op === 'AddN') {
        // Pattern: Conv2D -> AddN(Conv2D, residual) -> Add(biasConst, AddN)
        // Associative fold: Conv(X, W, biasConst) + residual
        const otherArg = nextArgs[0] === i ? nextArgs[1] : nextArgs[0];
        const next2List = consumers.get(nextId) || [];
        if (next2List.length === 1 && nodes[next2List[0]].op === 'Add') {
          const addId = next2List[0];
          const addArgs = getInputs(addId);
          const bArg = addArgs[0] === nextId ? addArgs[1] : addArgs[0];
          if (weights.has(bArg)) {
            bias = new Float32Array(weights.get(bArg).data);
            residualSrcId = otherArg;
            consumed.add(nextId);
            consumed.add(addId);
            outNodeId = addId;
          }
        }
      }
    }

    const stride = Number(n.attr.strides.list.i[1]);
    const outSize = Math.ceil(size / stride);
    const pad = Math.max(0, (outSize - 1) * stride + convW.shape[2] - size);
    const pads = [Math.floor(pad / 2), Math.floor(pad / 2), pad - Math.floor(pad / 2), pad - Math.floor(pad / 2)];

    const wName = addFp16('w' + i, convW.shape, convW.data);
    const convInputs = [x, wName];
    if (bias) convInputs.push(addFp16('b' + i, [outC], bias));

    const convOut = residualSrcId !== null ? (name + '_c') : ('t' + outNodeId);
    emit('Conv', convInputs, convOut, {
      group: convW.groups,
      strides: [stride, stride],
      kernel_shape: [convW.shape[2], convW.shape[3]],
      pads
    });

    let finalOut = convOut;
    if (residualSrcId !== null) {
      finalOut = 't' + outNodeId;
      emit('Add', [convOut, blob.get(residualSrcId)], finalOut);
    }

    if (headBiasNodeId !== null) {
      const width = isClass ? CLASS_IDS.length : 4;
      const nhwc = emit('Transpose', [finalOut], finalOut + 'p', { perm: [0, 2, 3, 1] });
      const totalBoxes = outSize * outSize * (outC / width);
      const shapeConst = addInt64(finalOut + 's', [3], [1, totalBoxes, width]);
      heads.set(headBiasNodeId, emit('Reshape', [nhwc, shapeConst], finalOut + 'r'));
    }

    sizes.set(outNodeId, outSize);
    blob.set(outNodeId, finalOut);
  } else if (op === 'Relu6') {
    emit('Clip', [x, cZero, cSix], name);
    sizes.set(i, size);
    blob.set(i, name);
  } else if (op === 'Add' || op === 'AddN') {
    const ys = args.map(a => blob.get(a));
    if (ys.length !== 2 || !ys[0] || !ys[1]) throw new Error('Unexpected Add inputs at ' + i);
    emit('Add', ys, name);
    sizes.set(i, size);
    blob.set(i, name);
  } else {
    throw new Error(`Unhandled op at ${i}: ${op} (${n.name})`);
  }
}

function stackHeads(concatNodeId, outName) {
  const parts = getInputs(concatNodeId).slice(0, -1).map(k => heads.get(getInputs(k)[0]));
  if (parts.some(p => !p)) throw new Error('Missing head for ' + outName);
  return emit('Concat', parts, outName, { axis: 1 });
}

// Stack boxes & logits in FP16, then cast to FP32 before Sigmoid & FP32 anchors Concat!
const boxes16 = stackHeads(596, 'boxes16');
const logits16 = stackHeads(597, 'logits16');
const boxes32 = emit('Cast', [boxes16], 'boxes', { to: 1 });
const logits32 = emit('Cast', [logits16], 'logits', { to: 1 });
const scores32 = emit('Sigmoid', [logits32], 'scores');
const anchorsName = addFp32('anchors', anchorsW.shape, anchorsW.data);
emit('Concat', [boxes32, anchorsName, scores32], 'detections', { axis: 2 });

const outChannels = 8 + CLASS_IDS.length; // 4 box + 4 anchor + 80 scores = 88
const graphProto = Buffer.concat([
  series(1, ops, fieldBytes),
  fieldBytes(2, 'UrbanEyeSSDFull80'),
  series(5, params, fieldBytes),
  fieldBytes(11, valueInfo('images', [1, 3, 300, 300], 1)),
  fieldBytes(12, valueInfo('detections', [1, 1917, outChannels], 1))
]);
// ONNX IR version 7, opset 12
const opsetImport = Buffer.concat([fieldBytes(1, ''), fieldVarint(2, 12)]);
const modelBuf = Buffer.concat([
  fieldVarint(1, 7),
  fieldBytes(2, 'UrbanEye'),
  fieldBytes(7, graphProto),
  fieldBytes(8, opsetImport)
]);

const digest = crypto.createHash('sha1').update(modelBuf).digest('hex');
console.log(`Built FULL 80-class COCO-SSD ONNX: ${modelBuf.length} bytes (${(modelBuf.length / 1048576).toFixed(2)} MiB), ops=${ops.length}, sha1=${digest}`);

// Split into subpackages (each <= 1.02 MB raw -> <= 1.36 MB Base64 < 1.5 MB limit)
const CHUNK_RAW = 1020000;
const HALF_RAW = 510000;
const numSubpkgs = Math.ceil(modelBuf.length / CHUNK_RAW);
console.log(`Subpackages: ${numSubpkgs} (ssd1..ssd${numSubpkgs})`);
if (numSubpkgs > 10) throw new Error('Too many subpackages: ' + numSubpkgs);

// Fail before writing if a changed source no longer matches this release layout.
if (CLASS_IDS.length !== 80 || numSubpkgs !== 9 || modelBuf.length !== 8639632) {
  throw new Error('Unexpected SSD layout. Verify source model before updating the release.');
}

const loaderPaths = [];
for (let i = 0; i < numSubpkgs; i++) {
  const folderName = 'ssd' + (i + 1);
  const folder = path.join(dest, folderName);
  fs.mkdirSync(folder, { recursive: true });
  const block = modelBuf.subarray(i * CHUNK_RAW, Math.min(modelBuf.length, (i + 1) * CHUNK_RAW));
  for (let k = 0; k < 2; k++) {
    const part = block.subarray(k * HALF_RAW, Math.min(block.length, (k + 1) * HALF_RAW));
    if (!part.length) continue;
    const fname = (k === 0 ? 'a' : 'b') + '.js';
    fs.writeFileSync(path.join(folder, fname), `module.exports = '${part.toString('base64')}'\n`, 'ascii');
    loaderPaths.push(`../${folderName}/${fname}`);
  }
  fs.writeFileSync(path.join(folder, 'model.js'), 'Page({})\n', 'utf8');
  fs.writeFileSync(path.join(folder, 'model.json'), '{"navigationBarTitleText":"COCO-SSD"}\n', 'utf8');
  fs.writeFileSync(path.join(folder, 'model.wxml'), `<view>COCO-SSD 80類 · 模型資源 ${i + 1}/${numSubpkgs}</view>\n`, 'utf8');
  fs.writeFileSync(path.join(folder, 'model.wxss'), 'view{padding:32rpx}\n', 'utf8');
}

const meta = { size: modelBuf.length, digest, classes: CLASS_NAMES, ids: CLASS_IDS };
const loaders = loaderPaths.map(p => `  () => require.async('${p}')`).join(',\n');
fs.writeFileSync(
  path.join(dest, 'utils/coco-parts.js'),
  `// Generated by tools/pack-coco.cjs (Full 80 COCO classes, BN-folded static FP16)\nmodule.exports = ${JSON.stringify(meta)}\nmodule.exports.parts = [\n${loaders}\n]\n`,
  'utf8'
);

const appJsonPath = path.join(dest, 'app.json');
const appConfig = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
appConfig.subpackages = [
  ...appConfig.subpackages.filter(p => !p.root.startsWith('ssd')),
  ...Array.from({ length: numSubpkgs }, (_, i) => ({ root: 'ssd' + (i + 1), pages: ['model'] }))
];
fs.writeFileSync(appJsonPath, JSON.stringify(appConfig, null, 2) + '\n', 'utf8');
console.log('Updated utils/coco-parts.js and app.json successfully.');
