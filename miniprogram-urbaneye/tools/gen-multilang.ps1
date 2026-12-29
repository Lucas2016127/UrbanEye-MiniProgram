# Generates Mandarin (zh-CN) and English (en-US) phrase clips for subpackage pack5.
param([double]$Rate = 1.18)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$raw = Join-Path $root 'tools/.phrase-raw-ml'
$data = Get-Content (Join-Path $root 'tools/phrases-multilang.json') -Raw -Encoding UTF8 | ConvertFrom-Json

Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.SpeechSynthesis.SpeechSynthesizer, Windows.Media.SpeechSynthesis, ContentType = WindowsRuntime]
$null = [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime]
$asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($op, [Type]$type) { $task = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $task.Wait(); $task.Result }

$voices = [Windows.Media.SpeechSynthesis.SpeechSynthesizer]::AllVoices
$voiceMap = @{
  'zh-CN' = ($voices | Where-Object { $_.Language -match '^zh-CN' } | Select-Object -First 1)
  'en-US' = ($voices | Where-Object { $_.Language -match '^en-' } | Select-Object -First 1)
}
if (-not $voiceMap['zh-CN']) { $voiceMap['zh-CN'] = $voices | Where-Object { $_.DisplayName -match 'Hanhan' } | Select-Object -First 1 }
if (-not $voiceMap['en-US']) { $voiceMap['en-US'] = $voices | Where-Object { $_.DisplayName -match 'Tracy' } | Select-Object -First 1 }

foreach ($lang in @('zh-CN', 'en-US')) {
  $langDir = Join-Path $raw $lang
  New-Item -ItemType Directory -Force $langDir | Out-Null
  $synth = New-Object Windows.Media.SpeechSynthesis.SpeechSynthesizer
  $synth.Voice = $voiceMap[$lang]
  $synth.Options.SpeakingRate = $Rate
  Write-Output ("=== {0} ({1}) ===" -f $lang, $synth.Voice.DisplayName)
  foreach ($entry in $data.$lang.PSObject.Properties) {
    $stream = Await ($synth.SynthesizeTextToStreamAsync($entry.Value)) ([Windows.Media.SpeechSynthesis.SpeechSynthesisStream])
    $reader = New-Object Windows.Storage.Streams.DataReader($stream.GetInputStreamAt(0))
    $size = [uint32]$stream.Size
    $null = Await ($reader.LoadAsync($size)) ([uint32])
    $bytes = New-Object byte[] $size
    $reader.ReadBytes($bytes)
    [IO.File]::WriteAllBytes((Join-Path $langDir ($entry.Name + '.wav')), $bytes)
  }
}
Write-Output 'Done raw synthesis.'
