Start-Process msiexec.exe -ArgumentList '/X{795F9101-3A31-5313-82FC-13CFC9E0FE17}' -Verb RunAs -PassThru | Select-Object Id,ProcessName
