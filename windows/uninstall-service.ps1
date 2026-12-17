#Requires -RunAsAdministrator
# Removes the auto-start task. Your library data (the "data" folder) is NOT deleted.
$TaskName = 'PUSD Library Manager'
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Write-Host "PUSD Library Manager server removed. Data folder left in place."
