# Nova Clipping: send the Studio to the Oracle Cloud VM and start it there.
# Run deploy-oracle.bat (double-click). Optional: drag your private .key file onto it.
param([string]$KeyPath = "")
$ErrorActionPreference = "Stop"
$VmIp   = "129.225.74.22"
$VmUser = "ubuntu"
$Here   = Split-Path -Parent $MyInvocation.MyCommand.Path
$Log    = Join-Path $Here "deploy-oracle.log"
"=== $(Get-Date) deploy to $VmIp" | Out-File $Log -Encoding utf8
function Say($m) { Write-Host $m; $m | Out-File $Log -Append -Encoding utf8 }
trap { Say "ERROR: $_"; break }

# 1. Find the SSH private key (the .key file Oracle gave you).
$saved = Join-Path $Here "deploy\oracle-key-path.txt"
if (-not $KeyPath -and (Test-Path $saved)) { $KeyPath = (Get-Content $saved -Raw).Trim() }
if (-not $KeyPath -or -not (Test-Path $KeyPath)) {
  $dirs = @("$HOME\Downloads", "$HOME\.ssh", "$HOME\Desktop", "$HOME\Documents", "D:\", "D:\Files")
  $cands = foreach ($d in $dirs) {
    if (Test-Path $d) { Get-ChildItem $d -File -ErrorAction SilentlyContinue |
      Where-Object { ($_.Extension -eq ".key" -or $_.Name -like "ssh-key*" -or $_.Name -like "id_*") -and $_.Extension -ne ".pub" -and $_.Length -lt 10000 } }
  }
  $cands = $cands | Where-Object { (Get-Content $_.FullName -TotalCount 1 -ErrorAction SilentlyContinue) -match "PRIVATE KEY" } |
    Sort-Object LastWriteTime -Descending
  if (-not $cands) { Say "ERROR: no SSH private key found. Drag your .key file onto deploy-oracle.bat."; exit 1 }
  $KeyPath = $cands[0].FullName
}
Say "Using key: $KeyPath"
$KeyPath | Out-File $saved -Encoding ascii

# Windows ssh refuses keys other users can read: use a private copy.
$Key = Join-Path $env:TEMP ("nova_oci_{0}.key" -f [guid]::NewGuid().ToString("N"))
Copy-Item $KeyPath $Key -Force
icacls $Key /inheritance:r /grant:r "$($env:USERNAME):(R,D)" | Out-Null
$Ssh = @("-i", $Key, "-o", "StrictHostKeyChecking=accept-new", "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=8", "-o", "ConnectionAttempts=1", "-o", "IdentitiesOnly=yes", "-o", "PreferredAuthentications=publickey", "-o", "NumberOfPasswordPrompts=0")

# ssh writes notices to stderr; don't treat them as failures.
$ErrorActionPreference = "Continue"
try {
  # 2. Check the connection. This step used to hang forever: ConnectTimeout only covers the TCP connect,
  #    not the SSH handshake, and ssh also waited on the console's stdin. So: test the port first, then run
  #    ssh as a separate process (-n = no stdin) with a hard 45 second limit.
  Say "Connecting to $VmUser@$VmIp ..."
  $port = $null
  try { $port = Test-NetConnection -ComputerName $VmIp -Port 22 -WarningAction SilentlyContinue -InformationLevel Quiet } catch { }
  if (-not $port) {
    Say "ERROR: $VmIp port 22 is not reachable. The VM may be stopped, its public IP may have changed, or your network blocks SSH."
    Say "       Check the instance in the Oracle Cloud console (Running? same public IP?) and try again."
    exit 1
  }
  $errFile = Join-Path $env:TEMP "nova-ssh-check.err"
  $outFile = Join-Path $env:TEMP "nova-ssh-check.out"
  $sshArgs = @("-n", "-v") + $Ssh + @("$VmUser@$VmIp", "echo connected: `$(uname -m)")
  $proc = Start-Process -FilePath "ssh" -ArgumentList ($sshArgs | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }) -NoNewWindow -PassThru `
    -RedirectStandardOutput $outFile -RedirectStandardError $errFile
  if (-not $proc.WaitForExit(45000)) {
    try { $proc.Kill() } catch { }
    Say "ERROR: ssh did not finish within 45 seconds (stuck in the handshake). Last ssh output:"
    if (Test-Path $errFile) { Get-Content $errFile -Tail 15 | ForEach-Object { Say "  $_" } }
    Say "       Usually the VM is overloaded or not fully started. Reboot it from the Oracle console and retry."
    exit 1
  }
  if (Test-Path $outFile) { Get-Content $outFile | ForEach-Object { Say $_ } }
  if ($proc.ExitCode -ne 0) {
    if (Test-Path $errFile) { Get-Content $errFile -Tail 12 | ForEach-Object { Say "  $_" } }
    Say "ERROR: could not log in to the VM (check the key and that port 22 is open)."
    exit 1
  }
  Remove-Item $errFile, $outFile -Force -ErrorAction SilentlyContinue

  # 3. Pack the Studio (no videos, caches or node_modules).
  $Tgz = Join-Path $env:TEMP "nova-studio.tgz"
  Say "Packing the Studio..."
  Push-Location $Here
  tar.exe -czf $Tgz --exclude=./output --exclude=./uploads --exclude=./.cache --exclude=./.git `
    --exclude=node_modules --exclude=__pycache__ --exclude=./deploy-oracle.log `
    --exclude=./deploy/oracle-key-path.txt --exclude=./deploy/studio-login.txt --exclude=./deploy/website-login.txt --exclude=./deploy/engine-secret.txt --exclude=./osrender/target .
  Pop-Location
  Say ("Package: {0:N1} MB" -f ((Get-Item $Tgz).Length / 1MB))
  # The Nova Clipping website goes next to it (videos and node_modules stay here).
  # In the GitHub repo the website sits next to the studio; on older setups it's a sibling folder.
  $Web = Join-Path (Split-Path -Parent $Here) "website"
  if (-not (Test-Path $Web)) { $Web = Join-Path (Split-Path -Parent $Here) "NovaClipping  Website" }
  $Secret = Join-Path $Here "deploy\engine-secret.txt"
  if (Test-Path $Secret) {
    $SecretCopy = Join-Path $env:TEMP "nova-engine-secret.txt"
    Copy-Item $Secret $SecretCopy -Force
  }
  $WebTgz = Join-Path $env:TEMP "nova-website.tgz"
  $Data = Join-Path $Web "data\nova.json"
  $Up = @($Tgz, (Join-Path $Here "deploy\oracle-setup.sh"))
  if (Test-Path $Web) {
    Say "Packing the website..."
    Push-Location $Web
    tar.exe -czf $WebTgz --exclude=./node_modules --exclude=./.next --exclude=./data --exclude=./storage `
      --exclude=./inbox --exclude=./.env.local --exclude=*.log .
    Pop-Location
    $Up += $WebTgz
    if ($SecretCopy) { $Up += $SecretCopy }
    if (Test-Path $Data) {
      $DataCopy = Join-Path $env:TEMP "nova-data.json"
      Copy-Item $Data $DataCopy -Force
      $Up += $DataCopy
    }
  }

  # 4. Upload and run the setup on the VM.
  Say "Uploading..."
  & scp @Ssh @Up "${VmUser}@${VmIp}:~/" 2>&1 | Tee-Object -FilePath $Log -Append
  if ($LASTEXITCODE -ne 0) { Say "ERROR: upload failed."; exit 1 }
  Say "Installing on the VM (first time: 15-30 minutes)..."
  & ssh @Ssh "$VmUser@$VmIp" "sed -i 's/\r$//' ~/oracle-setup.sh && bash ~/oracle-setup.sh" 2>&1 | Tee-Object -FilePath $Log -Append
  if ($LASTEXITCODE -ne 0) { Say "ERROR: setup on the VM failed. See deploy-oracle.log."; exit 1 }
  & ssh -n @Ssh "$VmUser@$VmIp" "cat ~/novaclipping/deploy/studio-login.txt" 2>&1 | Tee-Object -FilePath (Join-Path $Here "deploy\studio-login.txt")
  & ssh -n @Ssh "$VmUser@$VmIp" "cat ~/novaclipping/deploy/website-login.txt" 2>&1 | Out-File (Join-Path $Here "deploy\website-login.txt") -Encoding utf8
  Say "DONE. Website: https://novaclipping.netlify.app (login in deploy\website-login.txt)"
  Say "      Studio:  https://studio.129-225-74-22.sslip.io/#app (login in deploy\studio-login.txt)"
}
finally {
  Remove-Item $Key -Force -ErrorAction SilentlyContinue
  Remove-Item (Join-Path $env:TEMP "nova-studio.tgz") -Force -ErrorAction SilentlyContinue
  Remove-Item (Join-Path $env:TEMP "nova-website.tgz") -Force -ErrorAction SilentlyContinue
  Remove-Item (Join-Path $env:TEMP "nova-data.json") -Force -ErrorAction SilentlyContinue
  Remove-Item (Join-Path $env:TEMP "nova-engine-secret.txt") -Force -ErrorAction SilentlyContinue
}
