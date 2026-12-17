; 内置评价库安装选项（任务 019）
;
; 安装向导在“选择安装目录”之后增加一个复选框，默认勾选；
; customInstall 把用户选择写入 %APPDATA%\scu-course-tool\builtin-ratings.json，
; 应用首次启动读取该标记决定是否自动导入内置评价库。

!include "nsDialogs.nsh"
!include "LogicLib.nsh"

Var BuiltinRatingsCheckbox
Var BuiltinRatingsChoice

Function BuiltinRatingsPageCreate
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ${NSD_CreateCheckbox} 0 0u 100% 12u "安装后自动导入内置评价库（推荐）"
  Pop $BuiltinRatingsCheckbox
  ${NSD_Check} $BuiltinRatingsCheckbox
  StrCpy $BuiltinRatingsChoice "1"

  nsDialogs::Show
FunctionEnd

Function BuiltinRatingsPageLeave
  ${NSD_GetState} $BuiltinRatingsCheckbox $0
  StrCpy $BuiltinRatingsChoice $0
FunctionEnd

!macro customPageAfterChangeDir
  Page custom BuiltinRatingsPageCreate BuiltinRatingsPageLeave
!macroend

!macro customInstall
  ${If} $BuiltinRatingsChoice == ""
    StrCpy $BuiltinRatingsChoice "1"
  ${EndIf}
  CreateDirectory "$APPDATA\scu-course-tool"
  FileOpen $0 "$APPDATA\scu-course-tool\builtin-ratings.json" w
  ${If} $BuiltinRatingsChoice == "0"
    FileWrite $0 '{"autoImport":false}'
  ${Else}
    FileWrite $0 '{"autoImport":true}'
  ${EndIf}
  FileClose $0
!macroend
