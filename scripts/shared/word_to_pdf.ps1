param(
    [Parameter(Mandatory = $true)][string]$InputPath,
    [Parameter(Mandatory = $true)][string]$OutputPdf
)

$ErrorActionPreference = "Stop"
$word = $null
$doc = $null
try {
    $word = New-Object -ComObject Word.Application
    $word.Visible = $false
    $word.DisplayAlerts = 0
    # Open the source read-only; never save any changes to the original.
    $doc = $word.Documents.Open($InputPath, $false, $true, $false)
    # 17 = wdExportFormatPDF
    $doc.ExportAsFixedFormat($OutputPdf, 17)
    $doc.Close()
    $doc = $null
    $word.Quit()
    $word = $null
    if (-not (Test-Path -LiteralPath $OutputPdf) -or (Get-Item -LiteralPath $OutputPdf).Length -lt 1000) {
        throw "Word did not produce a usable PDF."
    }
} catch {
    if ($null -ne $doc) { try { $doc.Close() } catch {} }
    if ($null -ne $word) { try { $word.Quit() } catch {} }
    Write-Error $_.Exception.Message
    exit 1
} finally {
    [GC]::Collect()
    [GC]::WaitForPendingFinalizers()
}
