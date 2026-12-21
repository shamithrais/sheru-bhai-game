# Voice-over generator for Sheru Bhai: Bhaukaal Nagar.
# Synthesizes every dialogue line (and choice reply) with Windows SAPI voices,
# one character voice/pitch/rate per speaker, then encodes MP3 (64k mono) plus
# a duration manifest that src/ui/dialogue.js reads for typewriter sync.
#
# Clip keys must match dialogue.js exactly:
#   line i of dialogue <id>          -> <id>__<i>.mp3
#   reply j to a choice on line i    -> <id>__<i>r<j>.mp3
# Gabbar (the goat) gets no clip on purpose: subtitle-only bleats.
#
# Usage (from the game root):  powershell -File tools\gen-vo.ps1 [-Force]
param([switch]$Force)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech

$root = Split-Path $PSScriptRoot -Parent
$dataPath = Join-Path $root 'src\data\dialogues.json'
$outDir = Join-Path $root 'public\audio\vo'
New-Item -ItemType Directory -Path $outDir -Force | Out-Null

$data = Get-Content $dataPath -Raw -Encoding UTF8 | ConvertFrom-Json

# speaker -> voice, pitch (semitone-ish %), rate (-10..10 in SSML relative)
$cast = @{
  'Sheru'          = @{ voice = 'Microsoft David Desktop'; pitch = '+0%';  rate = '+10%' }
  'Chintu'         = @{ voice = 'Microsoft Zira Desktop';  pitch = '+45%'; rate = '+35%' }
  'Mummy ji'       = @{ voice = 'Microsoft Zira Desktop';  pitch = '-10%'; rate = '+5%' }
  'Chor'           = @{ voice = 'Microsoft David Desktop'; pitch = '-15%'; rate = '+25%' }
  'Tiger Tandon'   = @{ voice = 'Microsoft David Desktop'; pitch = '-30%'; rate = '-15%' }
  'Bunty Builder'  = @{ voice = 'Microsoft David Desktop'; pitch = '+5%';  rate = '+15%' }
  'Pappu Pandit'   = @{ voice = 'Microsoft David Desktop'; pitch = '+18%'; rate = '-20%' }
  'Gabbar'         = $null  # goat: no voice clip
}
$def = @{ voice = 'Microsoft David Desktop'; pitch = '+0%'; rate = '+5%' }

function Esc([string]$t) {
  return ($t -replace '&', '&amp;' -replace '<', '&lt;' -replace '>', '&gt;' -replace '"', '&quot;')
}

$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
$installed = @($synth.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name })
Write-Host "installed voices: $($installed -join ', ')"

$manifest = [ordered]@{}
$count = 0
$made = 0
$skipped = 0

function Speak-Line([string]$key, $speaker, [string]$text) {
  $script:count++
  $mp3 = Join-Path $outDir "$key.mp3"
  if (-not $text) { return }
  $c = $script:cast[$speaker]
  if ($null -eq $c) {
    if ($speaker -eq 'Gabbar') { $script:skipped++; return }
    $c = $script:def
  }
  $voice = $c.voice
  if ($installed -notcontains $voice) { $voice = $installed[0] }
  if ((Test-Path $mp3) -and -not $Force) {
    # keep manifest complete even for pre-existing clips
    $dur = & ffprobe -v error -show_entries format=duration -of csv=p=0 $mp3 2>$null
    if ($dur) { $script:manifest[$key] = [math]::Round([double]$dur, 2) }
    $script:skipped++
    return
  }
  $wav = Join-Path $outDir "$key.wav"
  $ssml = '<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="en-US">' +
          '<voice name="' + (Esc $voice) + '">' +
          '<prosody pitch="' + $c.pitch + '" rate="' + $c.rate + '">' + (Esc $text) + '</prosody>' +
          '</voice></speak>'
  $synth.SetOutputToWaveFile($wav)
  $synth.SpeakSsml($ssml)
  $synth.SetOutputToNull()
  & ffmpeg -y -v error -i $wav -codec:a libmp3lame -b:a 64k -ac 1 -ar 22050 $mp3 | Out-Null
  Remove-Item $wav -Force -ErrorAction SilentlyContinue
  $dur = & ffprobe -v error -show_entries format=duration -of csv=p=0 $mp3 2>$null
  if ($dur) { $manifest[$key] = [math]::Round([double]$dur, 2) }
  $script:made++
  Write-Host "  $key [$speaker] ${dur}s"
}

foreach ($prop in $data.PSObject.Properties) {
  $id = $prop.Name
  $lines = @($prop.Value)
  for ($i = 0; $i -lt $lines.Count; $i++) {
    $line = $lines[$i]
    Speak-Line "${id}__${i}" $line.speaker $line.text
    if ($line.choice) {
      for ($j = 0; $j -lt @($line.choice).Count; $j++) {
        $reply = @($line.choice)[$j].reply
        if ($reply) {
          $spk = $reply.speaker; if (-not $spk) { $spk = $line.speaker }
          Speak-Line "${id}__${i}r${j}" $spk $reply.text
        }
      }
    }
  }
}

$manifest | ConvertTo-Json | Set-Content (Join-Path $outDir 'manifest.json') -Encoding UTF8
Write-Host "VO done: $made made, $skipped skipped (of $count lines), manifest=$($manifest.Count) clips"
