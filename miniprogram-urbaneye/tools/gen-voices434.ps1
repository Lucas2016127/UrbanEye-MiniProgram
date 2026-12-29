[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
# Generate offline object names and core phrases using Windows desktop SAPI voices.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$raw = Join-Path $root '../tmp/voice434'
$labels = & node -e "const u=process.argv[1],c=require(u+'/constants').MODEL_CONFIG;console.log(JSON.stringify({classes:require(u+'/coco-parts').classes,yue:c.labels,zh:c.labelsSc,en:c.labelsEn}))" (Join-Path $root 'miniprogram/utils')
if ($LASTEXITCODE) {throw 'Cannot read class labels'}
$labels = $labels | ConvertFrom-Json
$phrases = Get-Content (Join-Path $PSScriptRoot 'phrases-multilang.json') -Raw -Encoding UTF8 | ConvertFrom-Json
Add-Type -AssemblyName System.Speech
$voices = @{'yue-HK'='Microsoft Tracy Desktop'; 'zh-CN'='Microsoft Hanhan Desktop'; 'en-US'='Microsoft Zira Desktop'}
foreach ($lang in $voices.Keys) {
    $dir = Join-Path $raw $lang
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
    try {
        $synth.SelectVoice($voices[$lang])
        $list = @{}
        foreach ($item in $phrases.$lang.PSObject.Properties) { $list[$item.Name] = $item.Value }
        $code = $lang.Split('-')[0]
        foreach ($name in $labels.classes) {
            $key = 'obj_' + $name.Replace(' ','_')
            $word = $labels.$code.$name
            if ($name -eq 'tv') { $word = @{'yue'='電視';'zh'='电视';'en'='Television'}[$code] }
            if (!$word) { throw "Missing $name" }
            $list[$key] = $word
        }
        foreach ($key in $list.Keys) {
            $synth.Rate = if ($key -like 'obj_*') { 4 } else { 3 }
            $synth.SetOutputToWaveFile((Join-Path $dir ($key+'.wav')))
            $synth.Speak($list[$key])
            $synth.SetOutputToNull()
        }
        Write-Output "$lang $($synth.Voice.Name) $($list.Count)"
    } finally { $synth.Dispose() }
}

