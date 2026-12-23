$doc='C:\Users\wangw\WorkBuddy\WBS工作台\WBS工作台-用户使用说明书.docx'
$pdf='C:\Users\wangw\WorkBuddy\WBS工作台\WBS工作台-用户使用说明书.pdf'
try {
  $w=New-Object -ComObject Word.Application
  $w.Visible=$false
  $w.DisplayAlerts=0
  $d=$w.Documents.Open($doc,$false,$true)
  $pages=$d.ComputeStatistics(2)
  $d.ExportAsFixedFormat($pdf,17)
  $d.Close($false)
  $w.Quit()
  [System.Runtime.InteropServices.Marshal]::ReleaseComObject($w)|Out-Null
  Write-Output "PAGES=$pages"
  Write-Output ("PDF_EXISTS=" + (Test-Path $pdf))
} catch {
  Write-Output ("ERROR: " + $_.Exception.Message)
}
