const { spawnSync } = require('node:child_process')
const { readFileSync, readdirSync } = require('node:fs')
const { dirname, join, relative } = require('node:path')
const { listPackage } = require('@electron/asar')
const { load } = require('js-yaml')

function inspectSignatures(files) {
  const env = { ...process.env }
  delete env.PSModulePath
  const script = `
    $ErrorActionPreference = 'Stop'
    [Console]::InputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $paths = ConvertFrom-Json -InputObject ([Console]::In.ReadToEnd())
    $results = foreach ($path in $paths) {
      $signature = Get-AuthenticodeSignature -LiteralPath $path
      $publisher = ''
      if ($signature.SignerCertificate) {
        $publisher = $signature.SignerCertificate.GetNameInfo('SimpleName', $false)
      }
      [pscustomobject]@{
        Path = $path
        Status = [string]$signature.Status
        Thumbprint = $signature.SignerCertificate.Thumbprint
        Publisher = $publisher
        Timestamped = $null -ne $signature.TimeStamperCertificate
      }
    }
    ConvertTo-Json -InputObject @($results) -Compress
  `
  const result = spawnSync(
    join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', script],
    { env, input: JSON.stringify(files), encoding: 'utf8' }
  )
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`Authenticode inspection failed: ${result.stderr}`)
  const entries = JSON.parse(result.stdout)
  if (
    entries.length !== files.length ||
    entries.some((entry, index) => entry.Path !== files[index])
  ) {
    throw new Error('Incomplete Authenticode inspection')
  }
  return entries
}

module.exports = function verifyWindows({ file, target, packager }) {
  if (target?.name !== 'nsis' || !file.endsWith('.exe') || process.platform !== 'win32') return
  const output = dirname(file)
  const bundles = ['win-unpacked', 'win-arm64-unpacked'].map((name) => join(output, name))
  const apps = bundles.map((dir) => join(dir, 'OpenMail.exe'))
  const files = [file]
  for (const dir of bundles) {
    const appFiles = listPackage(join(dir, 'resources/app.asar'))
    if (appFiles.some((name) => /[\\/]mac-contacts-native[\\/]/.test(name))) {
      throw new Error(`${dir}: unexpected macOS Contacts module in Windows app.asar`)
    }
    for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && /\.(exe|dll|node)$/i.test(entry.name)) {
        files.push(join(entry.parentPath, entry.name))
      }
    }
    if (!files.includes(join(dir, 'OpenMail.exe'))) {
      throw new Error(`Missing OpenMail.exe in ${dir}`)
    }
  }
  const required = Boolean(
    packager.forceCodeSigning || process.env.WIN_CSC_LINK || process.env.WIN_CSC_THUMBPRINT
  )
  const [installer, ...binaries] = inspectSignatures(files)
  const unsigned = []
  for (const entry of [installer, ...binaries]) {
    const label = relative(output, entry.Path)
    if (entry.Status === 'NotSigned' && !required) {
      unsigned.push(label)
      continue
    }
    if (entry.Status !== 'Valid') throw new Error(`${label}: Authenticode status ${entry.Status}`)
    if (required && apps.includes(entry.Path) && entry.Thumbprint !== installer.Thumbprint) {
      throw new Error(`${label}: publisher certificate differs from the installer`)
    }
    if (required && (entry === installer || apps.includes(entry.Path)) && !entry.Timestamped) {
      throw new Error(`${label}: missing signing timestamp`)
    }
  }
  if (required) {
    for (const dir of bundles) {
      const update = load(readFileSync(join(dir, 'resources/app-update.yml'), 'utf8'))
      if (!installer.Publisher || ![update.publisherName].flat().includes(installer.Publisher)) {
        throw new Error(`${dir}: app-update.yml does not identify the installer publisher`)
      }
    }
  }
  console.log(`Authenticode: ${files.length - unsigned.length} valid, ${unsigned.length} unsigned`)
  if (unsigned.length) console.log(`Local test build: ${unsigned.join(', ')}`)
  else console.log(`Installer publisher: ${installer.Publisher}`)
}
