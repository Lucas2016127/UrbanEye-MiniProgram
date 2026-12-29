const APP_VERSION = 'v4.4.1';

const MODEL_CONFIG = {
  version: 1,
  releaseVersion: 'v41-11cls-480',
  inputSize: 480,
  classNames: [
    'balcony_cage',
    'construction_barrier',
    'hanging_branc',
    'motorcycle',
    'pedestrian_guardrail',
    'protruding_signboard',
    'scaffolding',
    'utility_pole',
    'person',
    'car',
    'bus'
  ],
  labels: {
    // Full 80 COCO categories
    'person': '行人', 'bicycle': '單車', 'car': '汽車', 'motorcycle': '電單車', 'airplane': '飛機',
    'bus': '巴士', 'train': '火車', 'truck': '貨車', 'boat': '船隻', 'traffic light': '交通燈',
    'fire hydrant': '消防栓', 'stop sign': '停車標誌', 'parking meter': '咪錶', 'bench': '長椅', 'bird': '雀鳥',
    'cat': '貓', 'dog': '狗', 'horse': '馬', 'sheep': '羊', 'cow': '牛',
    'elephant': '大象', 'bear': '熊', 'zebra': '斑馬', 'giraffe': '長頸鹿', 'backpack': '背囊',
    'umbrella': '雨傘', 'handbag': '手袋', 'tie': '領帶', 'suitcase': '行李箱', 'frisbee': '飛碟',
    'skis': '滑雪板', 'snowboard': '單板', 'sports ball': '波球', 'kite': '風箏', 'baseball bat': '棒球棍',
    'baseball glove': '棒球手套', 'skateboard': '滑板', 'surfboard': '滑浪板', 'tennis racket': '網球拍', 'bottle': '水樽',
    'wine glass': '酒杯', 'cup': '杯', 'fork': '叉', 'knife': '刀', 'spoon': '匙羹',
    'bowl': '碗', 'banana': '香蕉', 'apple': '蘋果', 'sandwich': '三文治', 'orange': '橙',
    'broccoli': '西蘭花', 'carrot': '紅蘿蔔', 'hot dog': '熱狗', 'pizza': '薄餅', 'donut': '冬甩',
    'cake': '蛋糕', 'chair': '椅子', 'couch': '梳化', 'potted plant': '盆栽', 'bed': '床',
    'dining table': '餐枱', 'toilet': '座廁', 'tv': '電視/螢幕', 'laptop': '手提電腦', 'mouse': '滑鼠',
    'remote': '遙控器', 'keyboard': '鍵盤', 'cell phone': '手機', 'microwave': '微波爐', 'oven': '焗爐',
    'toaster': '多士爐', 'sink': '洗手盆', 'refrigerator': '雪櫃', 'book': '書本', 'clock': '時鐘',
    'vase': '花樽', 'scissors': '較剪', 'teddy bear': '泰迪熊', 'hair drier': '風筒', 'toothbrush': '牙刷',
    // Macau 8 specialized obstacle classes
    balcony_cage: '露台鐵籠',
    construction_barrier: '施工路障',
    hanging_branc: '懸空樹枝',
    pedestrian_guardrail: '行人護欄',
    protruding_signboard: '凸出招牌',
    scaffolding: '棚架',
    utility_pole: '電線桿'
  },
  labelsSc: {
    'person': '行人', 'bicycle': '自行车', 'car': '汽车', 'motorcycle': '摩托车', 'airplane': '飞机',
    'bus': '公交车', 'train': '火车', 'truck': '货车', 'boat': '船只', 'traffic light': '红绿灯',
    'fire hydrant': '消防栓', 'stop sign': '停车标志', 'parking meter': '停车计时器', 'bench': '长椅', 'bird': '鸟',
    'cat': '猫', 'dog': '狗', 'horse': '马', 'sheep': '羊', 'cow': '牛',
    'elephant': '大象', 'bear': '熊', 'zebra': '斑马', 'giraffe': '长颈鹿', 'backpack': '背包',
    'umbrella': '雨伞', 'handbag': '手提包', 'tie': '领带', 'suitcase': '行李箱', 'frisbee': '飞盘',
    'skis': '滑雪板', 'snowboard': '单板', 'sports ball': '球', 'kite': '风筝', 'baseball bat': '棒球棒',
    'baseball glove': '棒球手套', 'skateboard': '滑板', 'surfboard': '冲浪板', 'tennis racket': '网球拍', 'bottle': '瓶子',
    'wine glass': '酒杯', 'cup': '杯子', 'fork': '叉子', 'knife': '刀', 'spoon': '勺子',
    'bowl': '碗', 'banana': '香蕉', 'apple': '苹果', 'sandwich': '三明治', 'orange': '橙子',
    'broccoli': '西兰花', 'carrot': '胡萝卜', 'hot dog': '热狗', 'pizza': '披萨', 'donut': '甜甜圈',
    'cake': '蛋糕', 'chair': '椅子', 'couch': '沙发', 'potted plant': '盆栽', 'bed': '床',
    'dining table': '餐桌', 'toilet': '马桶', 'tv': '电视/屏幕', 'laptop': '笔记本电脑', 'mouse': '鼠标',
    'remote': '遥控器', 'keyboard': '键盘', 'cell phone': '手机', 'microwave': '微波炉', 'oven': '烤箱',
    'toaster': '烤面包机', 'sink': '洗手池', 'refrigerator': '冰箱', 'book': '书本', 'clock': '时钟',
    'vase': '花瓶', 'scissors': '剪刀', 'teddy bear': '泰迪熊', 'hair drier': '吹风机', 'toothbrush': '牙刷',
    balcony_cage: '阳台铁笼',
    construction_barrier: '施工路障',
    hanging_branc: '悬空树枝',
    pedestrian_guardrail: '行人护栏',
    protruding_signboard: '突出招牌',
    scaffolding: '脚手架',
    utility_pole: '电线杆'
  },
  labelsEn: {
    'person': 'Person', 'bicycle': 'Bicycle', 'car': 'Car', 'motorcycle': 'Motorcycle', 'airplane': 'Airplane',
    'bus': 'Bus', 'train': 'Train', 'truck': 'Truck', 'boat': 'Boat', 'traffic light': 'Traffic light',
    'fire hydrant': 'Fire hydrant', 'stop sign': 'Stop sign', 'parking meter': 'Parking meter', 'bench': 'Bench', 'bird': 'Bird',
    'cat': 'Cat', 'dog': 'Dog', 'horse': 'Horse', 'sheep': 'Sheep', 'cow': 'Cow',
    'elephant': 'Elephant', 'bear': 'Bear', 'zebra': 'Zebra', 'giraffe': 'Giraffe', 'backpack': 'Backpack',
    'umbrella': 'Umbrella', 'handbag': 'Handbag', 'tie': 'Tie', 'suitcase': 'Suitcase', 'frisbee': 'Frisbee',
    'skis': 'Skis', 'snowboard': 'Snowboard', 'sports ball': 'Sports ball', 'kite': 'Kite', 'baseball bat': 'Baseball bat',
    'baseball glove': 'Baseball glove', 'skateboard': 'Skateboard', 'surfboard': 'Surfboard', 'tennis racket': 'Tennis racket', 'bottle': 'Bottle',
    'wine glass': 'Wine glass', 'cup': 'Cup', 'fork': 'Fork', 'knife': 'Knife', 'spoon': 'Spoon',
    'bowl': 'Bowl', 'banana': 'Banana', 'apple': 'Apple', 'sandwich': 'Sandwich', 'orange': 'Orange',
    'broccoli': 'Broccoli', 'carrot': 'Carrot', 'hot dog': 'Hot dog', 'pizza': 'Pizza', 'donut': 'Donut',
    'cake': 'Cake', 'chair': 'Chair', 'couch': 'Couch', 'potted plant': 'Potted plant', 'bed': 'Bed',
    'dining table': 'Dining table', 'toilet': 'Toilet', 'tv': 'TV / Monitor', 'laptop': 'Laptop', 'mouse': 'Mouse',
    'remote': 'Remote', 'keyboard': 'Keyboard', 'cell phone': 'Cell phone', 'microwave': 'Microwave', 'oven': 'Oven',
    'toaster': 'Toaster', 'sink': 'Sink', 'refrigerator': 'Refrigerator', 'book': 'Book', 'clock': 'Clock',
    'vase': 'Vase', 'scissors': 'Scissors', 'teddy bear': 'Teddy bear', 'hair drier': 'Hair drier', 'toothbrush': 'Toothbrush',
    balcony_cage: 'Balcony cage',
    construction_barrier: 'Construction barrier',
    hanging_branc: 'Hanging branch',
    pedestrian_guardrail: 'Guardrail',
    protruding_signboard: 'Protruding signboard',
    scaffolding: 'Scaffolding',
    utility_pole: 'Utility pole'
  },
  heights: {
    person: 1.7, bicycle: 1.1, car: 1.5, bus: 3.2, truck: 3.0,
    'fire hydrant': 0.8, 'parking meter': 1.2, bench: 0.8, dog: 0.6, cat: 0.35,
    // Only use size priors for selected objects. Portable and variable-size
    // targets require calibration. Never infer their range from a tabletop.
    chair: 0.9, couch: 0.9, bed: 0.65, 'dining table': 0.75, refrigerator: 1.7,
    balcony_cage: 1.2,
    construction_barrier: 1.0,
    hanging_branc: 0.6,
    motorcycle: 1.2,
    pedestrian_guardrail: 1.1,
    protruding_signboard: 0.6,
    scaffolding: 2.5,
    utility_pole: 2.5
  },
  // COCO classes whose bottom edge can be used as a ground contact point.
  cocoGroundClasses: [
    'person', 'bicycle', 'car', 'motorcycle', 'bus', 'train', 'truck',
    'fire hydrant', 'parking meter', 'bench', 'dog', 'cat', 'horse', 'sheep',
    'cow', 'elephant', 'bear', 'zebra', 'giraffe', 'chair', 'couch', 'bed',
    'dining table', 'toilet', 'refrigerator'
  ],
  priorities: {
    balcony_cage: 1.1,
    construction_barrier: 1.1,
    hanging_branc: 1.2,
    motorcycle: 1.0,
    pedestrian_guardrail: 1.2,
    protruding_signboard: 1.2,
    scaffolding: 1.1,
    utility_pole: 1.0,
    person: 1.15,
    car: 1.05,
    bus: 1.05
  },
  airborneClasses: [
    'traffic light', 'umbrella',
    'hanging_branc',
    'protruding_signboard',
    'balcony_cage'
  ],
  thinDepthClasses: [
    'hanging_branc',
    'protruding_signboard',
    'balcony_cage',
    'scaffolding'
  ],
  preprocess: {
    colorOrder: 'RGB',
    scale: 1 / 255,
    mean: [0, 0, 0],
    std: [1, 1, 1],
    confidenceThreshold: 0.35,
    nmsIouThreshold: 0.45
  }
};

const CAMERA_PRESETS = [
  { key: 'default', name: '通用預設（60°）', horizontalFovDeg: 60 },
  { key: 'iphone14', name: 'iPhone 14（65°）', horizontalFovDeg: 65 },
  { key: 'galaxyS23', name: 'Galaxy S23（68°）', horizontalFovDeg: 68 },
  { key: 'iphoneSE', name: 'iPhone SE（63°）', horizontalFovDeg: 63 },
  { key: 'custom', name: '手動校準值', horizontalFovDeg: 60 }
];

const LANGUAGES = [
  { key: 'yue-HK', name: '廣東話' },
  { key: 'zh-CN', name: '普通話' },
  { key: 'en-US', name: 'English' }
];

const ALGORITHM_MODES = [
  {
    key: 'full_fusion',
    name: '完整融合演算法（TTC + 路徑 + 防抖融合）',
    short: '完整融合',
    summary: '啟用：卡爾曼平滑、多幀融合（穩態高信度 ≥80% 緊急目標設單幀快速通道）、智能防抖、身高頭高、行進路徑、TTC 與動態距離'
  },
  {
    key: 'standard',
    name: '標準多幀演算法（追蹤平滑 + 多幀防抖 + 身高頭高）',
    short: '標準多幀',
    summary: '啟用：同類追蹤、卡爾曼平滑、多幀確認（穩態高信度 ≥80% 緊急目標設單幀快速通道）、基礎防抖與身高頭高（關閉 TTC、路徑與融合）'
  },
  {
    key: 'baseline',
    name: '基線單幀演算法（無平滑 · 無追蹤 · 固定門檻）',
    short: '基線單幀',
    summary: '僅單幀原始距離與固定 1.2m/2.5m 門檻（關閉追蹤、距離平滑、防抖與身高估算）'
  }
];

const THRESHOLDS = {
  DISTANCE_EMERGENCY_METERS: 1.2,
  DISTANCE_WARNING_METERS: 2.5,
  DISTANCE_AMBIENT_METERS: 4.0,
  MIN_REPORTED_DISTANCE_CONFIDENCE: 0.3,
  NEAR_DISTANCE_CONFIDENCE: 0.45,
  AREA_EXPANSION_EMERGENCY_RATE: 0.45,
  TRACK_TIMEOUT_MS: 1500,
  GROUND_ERROR_WINDOW_MS: 1000,
  GROUND_ERROR_SIGMA_MULTIPLIER: 2,
  GROUND_MAX_DISTANCE_ERROR_METERS: 0.5,
  GROUND_MAX_DISTANCE_ERROR_RATIO: 0.2,
  MIN_PITCH_ERROR_SAMPLES: 3,
  ORIENTATION_WATCHDOG_INVALID_MS: 2000,
  ORIENTATION_WATCHDOG_LIMIT_DEG: 60,
  ORIENTATION_WATCHDOG_RECOVERY_DEG: 50,
  LOCAL_PROMPT_COOLDOWN_MS: 1400,
  DYNAMIC_ALERT_COOLDOWN_MS: 2200,
  EMERGENCY_ALERT_COOLDOWN_MS: 2200,
  EMERGENCY_VIBRATE_COOLDOWN_MS: 1800,
  KIMI_COOLDOWN_MS: 2000,
  CONFIRM_FRAMES_STABLE: 2,
  CONFIRM_FRAMES_SHAKY: 3,
  FAST_TRACK_EMERGENCY_SCORE: 0.8,
  MIN_COMPOSITE_CONFIDENCE: 0.42,
  SHAKE_WINDOW_MS: 800,
  SHAKE_MODERATE_SPEED_DEG: 35,
  SHAKE_SEVERE_SPEED_DEG: 75,
  SHAKE_MODERATE_STD_DEG: 4.0,
  SHAKE_SEVERE_STD_DEG: 8.5,
  HEAD_CLEARANCE_MARGIN_METERS: 0.12,
  HEAD_OVERHEAD_SAFE_BUFFER_METERS: 0.15,
  CHEST_HEIGHT_RATIO: 0.68,
  DEFAULT_WALKING_SPEED_MPS: 1.1,
  TTC_EMERGENCY_SECONDS: 2.0,
  TTC_WARNING_SECONDS: 3.5,
  PATH_CORRIDOR_HALF_WIDTH_METERS: 0.55,
  PATH_EDGE_HALF_WIDTH_METERS: 1.05,
  FUSION_COAST_MAX_FRAMES: 1,
  FUSION_COAST_MAX_MS: 380,
  FUSION_CROSS_CLASS_IOU: 0.45,
  PERF_MIN_INTERVAL_MS: 100,
  PERF_MAX_INTERVAL_MS: 600,
  PERF_HAZARD_CEILING_MS: 150,
  PERF_HIGH_MAX_MS: 90,
  PERF_BALANCED_MAX_MS: 220,
  OCCLUSION_MAX_STD_LUMA: 11,
  OCCLUSION_MAX_EDGE: 5.5,
  LOW_LIGHT_MEAN_LUMA: 42,
  LOW_LIGHT_DARK_PIXEL_LUMA: 28,
  LOW_LIGHT_DARK_RATIO: 0.78,
  FRAME_QUALITY_CONFIRM_FRAMES: 3,
  COLD_START_INFERENCE_LIMIT_MS: 4000,
  COLD_START_HARD_LIMIT_MS: 4500,
  COLD_START_WATCHDOG_MS: 4800,
  STEADY_INFERENCE_LIMIT_MS: 1500,
  STEADY_WATCHDOG_MS: 2500,
  HEAD_SCAN_TIMEOUT_MS: 350,
  MOTION_SENSOR_STALL_MS: 3000,
  MOTION_SENSOR_RECONNECT_COOLDOWN_MS: 3000,
  MOTION_SENSOR_GIVE_UP_MS: 8000,
  TRIAL_SETTLE_WINDOW_MS: 5000,
  KIMI_PHOTO_TIMEOUT_MS: 8000
};

const LOCAL_AUDIO_PROMPTS = {
  obstacleAhead: '/assets/audio/obstacle-ahead.mp3',
  headHeightObstacle: '/assets/audio/head-height-obstacle.mp3',
  distanceUncertain: '/assets/audio/distance-uncertain.mp3',
  engineSwitching: '/assets/audio/engine-switching.mp3',
  detectionPaused: '/assets/audio/detection-paused.mp3',
  emergencyStop: '/assets/audio/emergency-stop.mp3',
  approaching: '/assets/audio/obstacle-approaching.mp3'
};

const DYNAMIC_AUDIO_PHRASES = {
  level_stop: '/assets/audio/phrases/level_stop.mp3',
  level_slow: '/assets/audio/phrases/level_slow.mp3',
  level_notice: '/assets/audio/phrases/level_notice.mp3',
  dir_center: '/assets/audio/phrases/dir_center.mp3',
  dir_left: '/assets/audio/phrases/dir_left.mp3',
  dir_right: '/assets/audio/phrases/dir_right.mp3',
  zone_head: '/assets/audio/phrases/zone_head.mp3',
  zone_overhead: '/assets/audio/phrases/zone_overhead.mp3',
  obj_balcony_cage: '/assets/audio/phrases/obj_balcony_cage.mp3',
  obj_construction_barrier: '/assets/audio/phrases/obj_construction_barrier.mp3',
  obj_hanging_branc: '/assets/audio/phrases/obj_hanging_branc.mp3',
  obj_motorcycle: '/assets/audio/phrases/obj_motorcycle.mp3',
  obj_pedestrian_guardrail: '/assets/audio/phrases/obj_pedestrian_guardrail.mp3',
  obj_protruding_signboard: '/assets/audio/phrases/obj_protruding_signboard.mp3',
  obj_scaffolding: '/assets/audio/phrases/obj_scaffolding.mp3',
  obj_utility_pole: '/assets/audio/phrases/obj_utility_pole.mp3',
  dist_1: '/assets/audio/phrases/dist_1.mp3',
  dist_2: '/assets/audio/phrases/dist_2.mp3',
  dist_3: '/assets/audio/phrases/dist_3.mp3',
  dist_4: '/assets/audio/phrases/dist_4.mp3',
  dist_unknown: '/assets/audio/phrases/dist_unknown.mp3',
  approach: '/assets/audio/phrases/approach.mp3',
  state_start: '/assets/audio/phrases/state_start.mp3',
  state_none: '/assets/audio/phrases/state_none.mp3',
  state_shaky: '/assets/audio/phrases/state_shaky.mp3',
  state_low_light: '/assets/audio/phrases/state_low_light.mp3',
  state_occluded: '/assets/audio/phrases/state_occluded.mp3',
  ttc_soon: '/assets/audio/phrases/ttc_soon.mp3'
};

// Use the same filename convention for all three offline voice sets.
for (const name of require('./coco-parts').classes) {
  const key = 'obj_' + name.replace(/ /g, '_');
  DYNAMIC_AUDIO_PHRASES[key] = '/assets/audio/phrases/' + key + '.mp3';
}

function getClassLabel(className, language = 'yue-HK') {
  if (language === 'en-US') return MODEL_CONFIG.labelsEn[className] || className;
  if (language === 'zh-CN') return MODEL_CONFIG.labelsSc[className] || className;
  return MODEL_CONFIG.labels[className] || className;
}

module.exports = {
  APP_VERSION,
  MODEL_CONFIG,
  CAMERA_PRESETS,
  LANGUAGES,
  ALGORITHM_MODES,
  THRESHOLDS,
  LOCAL_AUDIO_PROMPTS,
  DYNAMIC_AUDIO_PHRASES,
  getClassLabel
};
