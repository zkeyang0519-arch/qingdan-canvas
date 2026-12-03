$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$choice = [Console]::In.ReadToEnd() | ConvertFrom-Json
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()

function Pick-Folder($parentWindow, $description = '选择要授权给轻单官网任务的项目文件夹') {
  $picker = [Windows.Forms.FolderBrowserDialog]::new()
  try {
    $picker.Description = $description
    $picker.ShowNewFolderButton = $false
    if ($picker.ShowDialog($parentWindow) -eq 'OK') { return $picker.SelectedPath }
  } finally { $picker.Dispose() }
}

function New-WorkspaceChoice($parentWindow, $confirmText) {
  $parentPath = Pick-Folder $parentWindow '选择新工作区的父目录。只有新建的文件夹将获得授权。'
  if (!$parentPath) { return }
  $dialog = [Windows.Forms.Form]::new()
  try {
    $dialog.Text = '新建工作区文件夹'
    $dialog.StartPosition = 'CenterScreen'
    $dialog.TopMost = $true
    $dialog.FormBorderStyle = 'FixedDialog'
    $dialog.MaximizeBox = $false
    $dialog.MinimizeBox = $false
    $dialog.ClientSize = [Drawing.Size]::new(560, 198)
    $dialog.Font = $parentWindow.Font
    $label = [Windows.Forms.Label]::new()
    $label.SetBounds(14, 10, 530, 48)
    $label.AutoEllipsis = $true
    $label.Text = "创建位置：$parentPath`r`n新文件夹名称"
    $field = [Windows.Forms.TextBox]::new()
    $field.SetBounds(14, 62, 530, 27)
    $field.MaxLength = 255
    $warning = [Windows.Forms.Label]::new()
    $warning.SetBounds(14, 99, 530, 34)
    $warning.ForeColor = [Drawing.Color]::DarkRed
    $ok = [Windows.Forms.Button]::new()
    $ok.SetBounds(14, 144, 145, 35)
    $ok.Text = $confirmText
    $ok.Add_Click({
      $name = $field.Text
      if ([string]::IsNullOrWhiteSpace($name) -or $name -ne $name.Trim() -or $name.EndsWith('.') -or $name.IndexOfAny([IO.Path]::GetInvalidFileNameChars()) -ge 0 -or $name -match '^(CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(\.|$)') {
        $warning.Text = '请输入有效的 Windows 文件夹名称。'; return
      }
      if (Test-Path -LiteralPath ([IO.Path]::Combine($parentPath,$name))) {
        $warning.Text = '这里已有同名文件或文件夹，请换一个名称。'; return
      }
      $dialog.DialogResult = 'OK'
    })
    $cancel = [Windows.Forms.Button]::new()
    $cancel.SetBounds(169, 144, 85, 35)
    $cancel.Text = '取消'
    $cancel.DialogResult = 'Cancel'
    $dialog.AcceptButton = $ok
    $dialog.CancelButton = $cancel
    $dialog.Controls.AddRange(@($label,$field,$warning,$ok,$cancel))
    $dialog.ActiveControl = $field
    if ($dialog.ShowDialog($parentWindow) -eq 'OK') {
      return [pscustomobject]@{parent=$parentPath; name=$field.Text}
    }
  } finally { $dialog.Dispose() }
}

$form = [Windows.Forms.Form]::new()
$form.Text = '轻单 · 授权官网任务使用工作区'
$form.StartPosition = 'CenterScreen'
$form.TopMost = $true
$form.Size = [Drawing.Size]::new(800, 490)
$form.MinimumSize = [Drawing.Size]::new(600, 345)
$form.Font = [Drawing.Font]::new('Microsoft YaHei UI', 10)
$selected = [Collections.Generic.List[object]]::new()
try {
  if ($choice.mode -eq 'create') {
    $newChoice = New-WorkspaceChoice $form '新建并授权'
    if ($newChoice) { $selected.Add($newChoice) }
  } elseif ($choice.mode -eq 'folder') {
    $picked = Pick-Folder $form
    if ($picked -and [Windows.Forms.MessageBox]::Show($form, "允许轻单官网任务使用此目录？`r`n`r`n$picked", $form.Text, 'OKCancel', 'Question') -eq 'OK') {
      $selected.Add(@{path=$picked})
    }
  } else {
    $heading = [Windows.Forms.Label]::new()
    $heading.Dock = 'Top'
    $heading.Height = 54
    $heading.Padding = [Windows.Forms.Padding]::new(12,12,8,4)
    $heading.Text = if (@($choice.projects).Count) { '勾选允许轻单官网任务使用的 Codex 项目目录。' } else { '尚无可选的 Codex 项目。可以浏览电脑，选择项目文件夹。' }
    $list = [Windows.Forms.ListView]::new()
    $list.Dock = 'Fill'
    $list.View = 'Details'
    $list.CheckBoxes = $true
    $list.FullRowSelect = $true
    [void]$list.Columns.Add('项目',240)
    [void]$list.Columns.Add('工作区目录',510)
    foreach ($project in $choice.projects) {
      $item = [Windows.Forms.ListViewItem]::new([string]$project.name)
      [void]$item.SubItems.Add([string]$project.path)
      $item.Tag = $project
      [void]$list.Items.Add($item)
    }
    $buttons = [Windows.Forms.FlowLayoutPanel]::new()
    $buttons.Dock = 'Bottom'
    $buttons.Height = 56
    $buttons.Padding = [Windows.Forms.Padding]::new(8)
    $browse = [Windows.Forms.Button]::new()
    $browse.AutoSize = $true
    $browse.Text = '浏览电脑文件夹…'
    $browse.Add_Click({
      $picked = Pick-Folder $form
      if (!$picked) { return }
      foreach ($item in $list.Items) {
        if ($item.Tag.path -eq $picked) { $item.Checked=$true; $item.EnsureVisible(); return }
      }
      $item = [Windows.Forms.ListViewItem]::new([IO.Path]::GetFileName($picked))
      [void]$item.SubItems.Add($picked)
      $item.Tag = [pscustomobject]@{path=$picked; name=$item.Text}
      [void]$list.Items.Add($item)
      $item.Checked = $true
      $item.EnsureVisible()
    })
    $newButton = [Windows.Forms.Button]::new()
    $newButton.AutoSize = $true
    $newButton.Text = '新建文件夹…'
    $newButton.Add_Click({
      $draft = New-WorkspaceChoice $form '加入待授权列表'
      if (!$draft) { return }
      $target = [IO.Path]::Combine($draft.parent,$draft.name)
      foreach ($existing in $list.Items) {
        if ($existing.SubItems[1].Text -eq $target) { $existing.Tag = $draft; $existing.Text = $draft.name + '（待新建）'; $existing.Checked = $true; $existing.EnsureVisible(); return }
      }
      $item = [Windows.Forms.ListViewItem]::new($draft.name + '（待新建）')
      [void]$item.SubItems.Add($target)
      $item.Tag = $draft
      [void]$list.Items.Add($item)
      $item.Checked = $true
      $item.EnsureVisible()
    })
    $confirm = [Windows.Forms.Button]::new()
    $confirm.Text = '授权勾选目录'
    $confirm.AutoSize = $true
    $confirm.DialogResult = 'OK'
    $cancel = [Windows.Forms.Button]::new()
    $cancel.Text = '取消'
    $cancel.DialogResult = 'Cancel'
    $form.CancelButton = $cancel
    $buttons.Controls.AddRange(@($browse,$newButton,$confirm,$cancel))
    $form.Controls.AddRange(@($list,$heading,$buttons))
    if ($form.ShowDialog() -eq 'OK') {
      foreach ($item in $list.CheckedItems) { $selected.Add($item.Tag) }
    }
  }
  [Console]::Write((ConvertTo-Json -InputObject $selected.ToArray() -Depth 3 -Compress))
} finally { $form.Dispose() }
