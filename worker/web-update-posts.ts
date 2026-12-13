// Newest first. Keep the id when correcting copy or redeploying the same release.
// See docs/web-updates.md for levels, examples and the pre-release checklist.
export interface WebUpdate {
  id: string;
  publishedAt: string;
  level: "major" | "regular" | "dot" | "history";
  agent?: boolean;
  target?: "deadline" | "assistant" | "done" | "handoff" | "multiHandoff";
  label: string;
  title: string;
  summary: string;
  description: string;
}

type Post = WebUpdate & {
  withAssistant?: Pick<
    WebUpdate,
    "title" | "summary" | "description" | "target"
  >;
};

const directoryFixes =
  "首页可以滚到最后一张画布了，返回时会记住原来的位置。触屏上点到待办右侧的空白处，只会显示操作按钮，不会误删。";

export const webUpdatePosts: Post[] = [
  {
    id: "web-20261213-workflow",
    publishedAt: "2026-12-13T15:43:00+08:00",
    level: "dot",
    label: "操作优化",
    title: "返回首页，接着上次的位置浏览",
    summary: "首页记住浏览位置，触屏操作防误删",
    description: directoryFixes,
    withAssistant: {
      title: "选中多条待办，一起交给助手",
      summary: "多选交给助手、首页位置记忆和误触修复",
      description:
        "在「排列」里按住 Shift 逐条点选，右键其中一条，选择「交给助手」。发送前可核对所有选中的待办。切换到画布时，鼠标停在原位也不会误开助手。" +
        directoryFixes,
      target: "multiHandoff",
    },
  },
  {
    id: "web-20261211-deadline",
    publishedAt: "2026-12-11T10:24:14+08:00",
    level: "history",
    target: "deadline",
    label: "清单优化",
    title: "快到期的待办，一眼就能看见",
    summary: "截止前 24 小时，清单会亮起倒计时",
    description:
      "在「排列」的清单里，距离截止不足 24 小时的待办会亮起浅金色波纹。看右侧圆环，就知道还剩多久。",
  },
  {
    id: "web-20261210-replies",
    publishedAt: "2026-12-10T18:13:06+08:00",
    level: "history",
    agent: true,
    target: "assistant",
    label: "重点更新",
    title: "收到提醒，直接回复就好",
    summary: "提醒和对话现在在同一个窗口",
    description:
      "打开轻单助手，就能在提醒下方补充进度、接着追问。提醒和回复留在一起，下次打开还能接着聊。",
  },
  {
    id: "web-20261209-drag",
    publishedAt: "2026-12-09T11:03:10+08:00",
    level: "history",
    target: "done",
    label: "新增操作",
    title: "拖到右边，就完成了",
    summary: "拖动待办到「已完成」栏",
    description:
      "在排列视图里，按住一条未完成的待办，拖到「已完成」栏再松开。原来的勾选方式也可以继续用。",
  },
  {
    id: "web-20261207-handoff",
    publishedAt: "2026-12-07T22:16:53+08:00",
    level: "history",
    agent: true,
    target: "handoff",
    label: "助手技巧",
    title: "把一条待办交给助手",
    summary: "右键待办，直接交给轻单助手",
    description:
      "在清单里右键点击一条待办，选择「交给助手」。助手会带上这一条的内容，你只需补充要求。",
  },
];
