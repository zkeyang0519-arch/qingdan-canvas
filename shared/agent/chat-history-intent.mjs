export function requestsChatHistory(text = "") {
  if (
    /(?:开发|实现|设计|修复|测试|添加|新增).{0,18}(?:聊天|会话|历史).{0,12}(?:功能|接口|页面|按钮|组件|API)|(?:how to|implement|build|fix).{0,30}(?:chat history|conversation search)/iu.test(
      text,
    )
  )
    return false;
  const places =
    /(?:聊天|会话|对话|消息记录|chat history|past (?:chats|conversations)|previous (?:chats|conversations))/iu;
  const lookup =
    /(?:查|搜|找|翻|回顾|回看|回忆|回溯|核对|引用|总结|梳理|对比|比较|读取|检索|提到|说过|聊过|历史|上次|之前|以前|此前|昨天|上周|其他|其它|别的|过去|哪[个些]|search|find|look up|recall|summari[sz]e|review|read|what did)/iu;
  const prior = /(?:以前|上次|之前|此前|当时|先前|上周|昨天|过去)/u;
  const discussion =
    /我们(?:说|聊|谈|讨论|决定|约定)|(?:说|聊|谈|商量|讨论|约定|决定)(?:过|的)|怎么定的|为什么.{0,4}(?:改|定|选|决定)|怎么说的|如何决定|达成的共识/u;
  return (
    (places.test(text) && lookup.test(text)) ||
    (prior.test(text) && discussion.test(text))
  );
}
