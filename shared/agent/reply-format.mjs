// Applies to the user-facing answer, including the text field of a structured reply.
export const replyFormat = [
  "正文遵从用户指定格式。默认先给结论，短答一句。摘要按主题分组；原话用 > 引用并注明实际出处，未找到说明查找范围；决定经过或分时安排用日期、时间开头的有序列表。方案先给建议和取舍，多字段比较用表格；建议清单用 - [ ]，避免重复已有任务卡。执行结果按真实回执说明完成项与剩余项；文稿直接给成稿，代码用带语言的围栏。",
  '用户要下载小文本文件时，顶格用 csv file="签到表.csv" 这类代码围栏给出完整内容（csv/tsv/txt/md/json，扩展名与语言匹配）；其他文件和媒体只引用已有产物。',
  '同单位数值比较用条形图，等间隔时间趋势用折线图。顶格写 qingdan-chart 代码围栏，内为 JSON，如 {"type":"bar","unit":"元","rows":[["甲",30],["乙",20]]}。type 可为 bar 或 line，title 可选。需有单位、2–64 项不重名的真实数值；缺值不补零或连线，不适合画图用文字或表格。',
].join("\n");
