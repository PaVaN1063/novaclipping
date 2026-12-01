import { NextResponse } from 'next/server';
import { badRequest, currentUser, unauthorized } from '@/lib/auth';
import { engineUrl, newHelperKey, rescuable } from '@/lib/helper';
import { readDb, updateDb } from '@/lib/store';

export const dynamic = 'force-dynamic';

// Status of your PC helper (never its key).
export async function GET() {
  if (!(await currentUser())) return unauthorized();
  const db = await readDb();
  const h = db.helper;
  const now = Date.now();
  return NextResponse.json({
    ok: true,
    set: !!h.tokenHash,
    createdAt: h.createdAt,
    lastSeenAt: h.lastSeenAt,
    online: !!h.lastSeenAt && now - Date.parse(h.lastSeenAt) < 3 * 60_000,
    lastError: h.lastError,
    done: h.done,
    waiting: db.jobs.filter((j) => rescuable(j, now)).length,
    downloading: db.jobs.filter((j) => j.helper?.state === 'downloading').map((j) => j.sourceTitle || (j.source.kind === 'url' ? j.source.url : '')),
  });
}

// action "new": a fresh key, returned once inside the script you save on your PC.
// action "revoke": the old script stops working.
export async function POST(req: Request) {
  if (!(await currentUser())) return unauthorized();
  const b = (await req.json().catch(() => null)) as { action?: string } | null;
  if (b?.action === 'revoke') {
    await updateDb((d) => { d.helper.tokenHash = null; d.helper.lastSeenAt = null; });
    return NextResponse.json({ ok: true });
  }
  if (b?.action !== 'new') return badRequest('Unknown action.');
  const key = await newHelperKey();
  return NextResponse.json({ ok: true, fileName: 'NovaHelper.ps1', script: script(engineUrl(), key) });
}

function script(url: string, key: string) {
  return `# Nova Clipping - PC helper
# Downloads YouTube videos that YouTube blocks on your VM, using your home
# internet, and sends them to your VM to clip. Keep this window open.
# This file holds your helper key: keep it private. To stop it working,
# click "Turn off" on the Settings page (or make a new one).
$ErrorActionPreference = 'Stop'
$Engine = '${url}'
$Key = '${key}'
$Dir = Join-Path $env:LOCALAPPDATA 'NovaHelper'
$Ytdlp = Join-Path $Dir 'yt-dlp.exe'
$Work = Join-Path $Dir 'work'
New-Item -ItemType Directory -Force -Path $Dir, $Work | Out-Null
$Host.UI.RawUI.WindowTitle = 'Nova Clipping - PC helper'
$H = @{ Authorization = "Bearer $Key" }

function Say($t) { Write-Host ("[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $t) }

$Ffmpeg = Join-Path $Dir 'ffmpeg.exe'
$Deno = Join-Path $Dir 'deno.exe'
$env:PATH = "$Dir;$env:PATH"   # yt-dlp finds deno (YouTube's player code) here
$ProgressPreference = 'SilentlyContinue'

function Get-Zipped($url, $exe, $what) {
  Say "First run: getting $what..."
  $zip = Join-Path $Dir 'tmp.zip'; $tmp = Join-Path $Dir 'tmp'
  Invoke-WebRequest $url -OutFile $zip -UseBasicParsing
  Expand-Archive $zip -DestinationPath $tmp -Force
  Get-ChildItem $tmp -Recurse -Filter $exe | Select-Object -First 1 | Copy-Item -Destination (Join-Path $Dir $exe) -Force
  Remove-Item $zip, $tmp -Recurse -Force -ErrorAction SilentlyContinue
}

function Get-Tools {
  if (-not (Test-Path $Ytdlp)) {
    Say 'First run: getting yt-dlp (the downloader)...'
    Invoke-WebRequest 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe' -OutFile $Ytdlp -UseBasicParsing
  } else {
    try { & $Ytdlp -U 2>&1 | Out-Null } catch {}
  }
  if (-not (Test-Path $Ffmpeg)) { Get-Zipped 'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip' 'ffmpeg.exe' 'ffmpeg (joins video + sound, ~100 MB)' }
  if (-not (Test-Path $Deno)) { Get-Zipped 'https://github.com/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip' 'deno.exe' 'deno (YouTube needs it for HD)' }
}

Get-Tools
Say "Helper running. Checking $Engine every minute for videos YouTube blocked on the VM."
$lastUpdate = Get-Date
while ($true) {
  try {
    if (((Get-Date) - $lastUpdate).TotalHours -ge 12) { Get-Tools; $lastUpdate = Get-Date }
    $r = Invoke-RestMethod -Uri "$Engine/api/helper/next" -Headers $H -TimeoutSec 30
    if ($r.job) {
      $job = $r.job
      Say ("Downloading: " + $(if ($job.title) { $job.title } else { $job.url }))
      Get-ChildItem $Work -File -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
      $out = Join-Path $Work "$($job.jobId).%(ext)s"
      # Best quality up to 1080p, joined into one mp4.
      & $Ytdlp --no-playlist --ffmpeg-location $Ffmpeg -f 'bv*[height<=1080][ext=mp4]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]/b' --merge-output-format mp4 -o $out $job.url
      $file = Get-ChildItem $Work -File | Where-Object { $_.BaseName -eq $job.jobId -and $_.Extension -match '^\\.(mp4|mkv|webm|mov)$' } | Select-Object -First 1
      if ($LASTEXITCODE -ne 0 -or -not $file) {
        Say 'Download failed on this PC too.'
        Invoke-RestMethod -Method Post -Uri "$Engine/api/helper/fail" -Headers $H -ContentType 'application/json' -Body (@{ job = $job.jobId; error = "yt-dlp exit $LASTEXITCODE on your PC" } | ConvertTo-Json) | Out-Null
        continue
      }
      Say ("Sending {0:N0} MB to the VM..." -f ($file.Length / 1MB))
      $name = [uri]::EscapeDataString($file.Name)
      & curl.exe --fail-with-body -sS -X PUT -H "Authorization: Bearer $Key" -H 'Content-Type: application/octet-stream' -T $file.FullName "$Engine/api/helper/upload?job=$($job.jobId)&name=$name"
      if ($LASTEXITCODE -ne 0) {
        Say 'Sending failed; it will be tried again later.'
        Invoke-RestMethod -Method Post -Uri "$Engine/api/helper/fail" -Headers $H -ContentType 'application/json' -Body (@{ job = $job.jobId; error = "Upload from your PC failed (curl $LASTEXITCODE)" } | ConvertTo-Json) | Out-Null
      } else {
        Say 'Done - the VM is clipping it now.'
      }
      Remove-Item $file.FullName -Force -ErrorAction SilentlyContinue
      continue
    }
  } catch {
    Say ("Problem: " + $_.Exception.Message)
    if ($_.Exception.Message -match '401') { Say 'This helper key was turned off. Download a new helper from Settings.'; break }
  }
  Start-Sleep -Seconds 60
}
Read-Host 'Press Enter to close'
`;
}
