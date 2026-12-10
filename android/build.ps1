param(
    [string] $SdkRoot = $env:ANDROID_HOME,
    [string] $PlatformJar,
    [string] $BuildTools,
    [string] $ScratchDirectory = [System.IO.Path]::GetTempPath(),
    [Parameter(Mandatory)] [string] $SigningKeystore,
    [Parameter(Mandatory)] [string] $OutputApk
)

$ErrorActionPreference = 'Stop'
if (!$PlatformJar) { $PlatformJar = Join-Path $SdkRoot 'platforms/android-35/android.jar' }
if (!$BuildTools) { $BuildTools = Join-Path $SdkRoot 'build-tools/35.0.0' }
$PlatformJar = (Resolve-Path -LiteralPath $PlatformJar).Path
$BuildTools = (Resolve-Path -LiteralPath $BuildTools).Path
$SigningKeystore = (Resolve-Path -LiteralPath $SigningKeystore).Path
$OutputApk = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($OutputApk)
$AppSource = $PSScriptRoot
$BuildDirectory = Join-Path (Resolve-Path -LiteralPath $ScratchDirectory).Path ('examlink-android-' + [Guid]::NewGuid().ToString('N'))

function Invoke-BuildTool([string] $Executable, [string[]] $Arguments) {
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable exited with code $LASTEXITCODE" }
}

New-Item -ItemType Directory -Path $BuildDirectory | Out-Null
try {
    $Generated = Join-Path $BuildDirectory 'generated'
    $Classes = Join-Path $BuildDirectory 'classes'
    $Dex = Join-Path $BuildDirectory 'dex'
    New-Item -ItemType Directory -Path $Generated,$Classes,$Dex | Out-Null
    $Resources = Join-Path $BuildDirectory 'resources.zip'
    $Unsigned = Join-Path $BuildDirectory 'unsigned.apk'
    $Aligned = Join-Path $BuildDirectory 'aligned.apk'
    $Aapt = Join-Path $BuildTools 'aapt2.exe'

    Invoke-BuildTool $Aapt @('compile', '--dir', (Join-Path $AppSource 'res'), '-o', $Resources)
    Invoke-BuildTool $Aapt @('link', '--manifest', (Join-Path $AppSource 'AndroidManifest.xml'), '-I', $PlatformJar, '--java', $Generated, '-o', $Unsigned, $Resources)
    $JavaSources = (Get-ChildItem (Join-Path $AppSource 'src'),$Generated -Recurse -File -Filter '*.java').FullName
    Invoke-BuildTool 'javac.exe' (@('--release','8','-encoding','UTF-8','-classpath',$PlatformJar,'-d',$Classes) + $JavaSources)
    $JavaClasses = (Get-ChildItem -LiteralPath $Classes -Recurse -File -Filter '*.class').FullName
    Invoke-BuildTool (Join-Path $BuildTools 'd8.bat') (@('--lib',$PlatformJar,'--min-api','29','--output',$Dex) + $JavaClasses)
    Invoke-BuildTool 'jar.exe' @('uf', $Unsigned, '-C', $Dex, 'classes.dex')
    Invoke-BuildTool (Join-Path $BuildTools 'zipalign.exe') @('-f','4',$Unsigned,$Aligned)

    $SigningOptions = @('sign','--v4-signing-enabled','false','--ks',$SigningKeystore)
    if ($env:EXAMLINK_APK_STORE_PASSWORD) { $SigningOptions += @('--ks-pass','env:EXAMLINK_APK_STORE_PASSWORD') }
    Invoke-BuildTool (Join-Path $BuildTools 'apksigner.bat') ($SigningOptions + @('--out',$OutputApk,$Aligned))
    Invoke-BuildTool (Join-Path $BuildTools 'apksigner.bat') @('verify','--verbose','--print-certs',$OutputApk)
} finally {
    $ResolvedBuild = (Resolve-Path -LiteralPath $BuildDirectory).Path
    if ($ResolvedBuild -eq $BuildDirectory -and ([System.IO.Path]::GetFileName($ResolvedBuild) -match '^examlink-android-[0-9a-f]{32}$')) {
        Remove-Item -LiteralPath $ResolvedBuild -Recurse -Force
    }
}
