import type { Locale } from "@/lib/content.ts";
import type { NotificationCategory } from "@/lib/notifications/notification-grouping.ts";

/**
 * Centralized bilingual UI copy for Round 7 social graph, online chat,
 * nested comments, and notification grouping components.
 */

export function getSocialChatCommentsCopy(locale: Locale) {
  const isEn = locale === "en";
  return {
    interactionsTabs: {
      mutuals: isEn ? "Mutual follows" : "互相关注",
      following: isEn ? "Following" : "我关注的人",
      followers: isEn ? "Followers" : "关注我的人",
      comments: isEn ? "My comments" : "我写的评论",
      toolbarAria: isEn ? "Social filters" : "互动与关系筛选",
      tablistAria: isEn ? "Relationship views" : "关系视图",
      searchCommentsSr: isEn ? "Search my comments" : "搜索我的评论或作品标题",
      searchAuthorsSr: isEn ? "Search authors" : "搜索作者昵称、@用户名或简介",
      searchCommentsPlaceholder: isEn
        ? "Filter comments by text or work title…"
        : "按评论内容或作品标题筛选…",
      searchAuthorsPlaceholder: isEn
        ? "Search by name, @handle, or bio…"
        : "按昵称、@用户名或简介搜索…",
      sortLabel: isEn ? "Sort" : "排序",
      sortRecent: isEn ? "Default order" : "默认顺序",
      sortFollowers: isEn ? "Most followers" : "按关注者数",
      sortName: isEn ? "Name A–Z" : "按昵称",
      mutualsEmptyTitle: isEn ? "No mutual follows yet" : "还没有互相关注的读者或作者",
      mutualsEmptyBody: isEn
        ? "When you and another reader follow each other, they appear here for quick messaging."
        : "当你与某位作者或读者彼此关注后，对方会出现在这里，方便直接发私信交流。",
      mutualsNoMatch: isEn ? "No matching mutual follows." : "没有符合搜索条件的互关好友。",
      followingNoMatch: isEn ? "No matching accounts." : "没有符合搜索条件的关注对象。",
      followersNoMatch: isEn ? "No matching followers." : "没有符合搜索条件的关注者。",
      commentsNoMatch: isEn ? "No matching comments." : "没有符合搜索条件的评论。",
    },
    socialStats: {
      overviewAria: isEn ? "Social overview" : "互动数据概览",
      mutuals: isEn ? "Mutuals" : "互相关注",
      following: isEn ? "Following" : "正在关注",
      followers: isEn ? "Followers" : "关注者",
      reciprocity: isEn ? "Reciprocity" : "互关率",
      comments: isEn ? "Comments" : "我的评论",
    },
    followBackBanner: {
      regionAria: isEn ? "Readers waiting for a follow back" : "等待回关的读者",
      pendingHeadline: (count: number) =>
        isEn
          ? `${count} follower${count === 1 ? "" : "s"} not followed back yet`
          : `有 ${count} 位关注了你的读者尚未回关`,
      subtitle: isEn
        ? "Follow back to unlock mutual status and direct-message shortcuts."
        : "回关即可建立互关关系，方便在收件箱与主页快速发私信。",
      reciprocityBadge: (pct: number) =>
        isEn ? `Reciprocity ${pct}%` : `互关率 ${pct}%`,
      followBackAction: isEn ? "Follow back" : "回关",
    },
    socialBadges: {
      mutualFollow: isEn ? "Mutual follow" : "互相关注",
      mutualShort: isEn ? "Mutual" : "互相关注",
      followsYou: isEn ? "Follows you" : "关注了你",
      directMessage: isEn ? "Direct message" : "发私信",
      messageShort: isEn ? "Message" : "发私信",
      profileStats: (followers: number, following: number) =>
        isEn
          ? `${followers} followers · ${following} following`
          : `${followers} 位关注者 · 关注 ${following} 人`,
    },
    chatInbox: {
      all: isEn ? "All" : "全部对话",
      unread: isEn ? "Unread" : "未读",
      mutual: isEn ? "Mutuals" : "互关好友",
      toolbarAria: isEn ? "Inbox filters" : "收件箱筛选",
      tablistAria: isEn ? "Conversation filter" : "会话分类",
      refresh: isEn ? "Refresh" : "刷新",
      searchSr: isEn ? "Search conversations" : "搜索会话或消息内容",
      searchPlaceholder: isEn
        ? "Search by reader, @handle, or message…"
        : "按作者昵称、@用户名或消息关键词搜索…",
      sortLabel: isEn ? "Sort" : "排序",
      sortRecent: isEn ? "Most recent" : "最近活跃",
      sortUnreadFirst: isEn ? "Unread first" : "未读优先",
      youPrefix: isEn ? "You: " : "我：",
    },
    chatThread: {
      unreadDivider: (count: number) =>
        isEn
          ? `${count} new message${count === 1 ? "" : "s"}`
          : `以下为 ${count} 条新消息`,
      quotedMessageFallback: isEn ? "Quoted message" : "引用消息",
      replyAction: isEn ? "Reply" : "回复",
      replyingTo: (name: string) =>
        isEn ? `Replying to ${name}` : `正在回复 ${name}`,
      cancelReplyAria: isEn ? "Cancel reply" : "取消回复",
      cancel: isEn ? "Cancel" : "取消",
      sendShortcutHint: isEn ? "Cmd/Ctrl + Enter to send" : "Cmd/Ctrl + Enter 发送",
      draftRestoredTag: isEn ? "Draft restored" : "已恢复本地草稿",
      exportDone: isEn ? "Exported (.md)" : "已导出 (.md)",
      exportAction: isEn ? "Export transcript" : "导出对话 (.md)",
      searchRegionAria: isEn ? "Search in thread" : "会话内搜索",
      searchPlaceholder: isEn ? "Search in conversation…" : "搜索本会话内的消息…",
      searchInputAria: isEn ? "Search messages" : "搜索会话消息",
      zeroMatches: isEn ? "0 matches" : "无匹配",
      prevMatchAria: isEn ? "Previous match" : "上一条匹配",
      nextMatchAria: isEn ? "Next match" : "下一条匹配",
      clearSearch: isEn ? "Clear" : "清除",
    },
    comments: {
      all: isEn ? "All" : "全部评论",
      author: isEn ? "Author's notes" : "作者回复",
      mine: isEn ? "Mine" : "我的评论",
      controlsAria: isEn ? "Comment controls" : "评论筛选与排序",
      totalComments: (count: number) =>
        isEn ? `${count} comments` : `共 ${count} 条评论`,
      filterGroupAria: isEn ? "Filter comments" : "筛选评论",
      sortLabel: isEn ? "Sort" : "排序",
      sortNewest: isEn ? "Newest" : "最新优先",
      sortOldest: isEn ? "Oldest" : "最早优先",
      sortMostReplies: isEn ? "Most discussed" : "回复最多",
      expandAll: isEn ? "Expand all" : "展开全部",
      collapseReplies: isEn ? "Collapse replies" : "收起回复",
      reply: isEn ? "Reply" : "回复",
      edit: isEn ? "Edit" : "修改",
      remove: isEn ? "Remove" : "撤回",
      removing: isEn ? "Removing…" : "撤回中…",
      confirmRemove: isEn ? "Confirm remove" : "确认撤回",
      cancel: isEn ? "Cancel" : "取消",
      copied: isEn ? "Link copied" : "已复制链接",
      copyLink: isEn ? "Copy link" : "复制链接",
      showReplies: (count: number) =>
        isEn
          ? `Show ${count} ${count === 1 ? "reply" : "replies"}`
          : `展开 ${count} 条回复`,
      hideReplies: (count: number) =>
        isEn
          ? `Hide ${count} ${count === 1 ? "reply" : "replies"}`
          : `收起 ${count} 条回复`,
      replyingTo: (name: string) =>
        isEn ? `Replying to ${name}` : `回复 ${name}`,
      replyPlaceholder: isEn ? "Write a thoughtful reply…" : "写下你的回复…",
      replyShortcut: isEn ? "Cmd/Ctrl + Enter" : "Cmd/Ctrl + Enter 发送",
      posting: isEn ? "Posting…" : "发送中…",
      postReply: isEn ? "Post reply" : "发送回复",
      summaryAria: isEn ? "Discussion summary" : "讨论概览",
      participants: (count: number) =>
        isEn
          ? `${count} participant${count === 1 ? "" : "s"}`
          : `${count} 位读者参与`,
      nestedReplies: (count: number) =>
        isEn
          ? `${count} repl${count === 1 ? "y" : "ies"}`
          : `${count} 条嵌套回复`,
      authorRepliedBadge: isEn ? "Author replied" : "作者已参与讨论",
      jumpToAuthorReply: isEn ? "Jump to author's reply" : "直达作者回复",
      mostActiveThread: isEn ? "Most active thread" : "最热讨论楼",
    },
    notifications: {
      tablistAria: isEn ? "Notification categories" : "通知分类",
      categoryTab: (category: NotificationCategory): string => {
        if (isEn) {
          switch (category) {
            case "all":
              return "All";
            case "comment":
              return "Comments";
            case "follow":
              return "Follows";
            case "message":
              return "Messages";
            default:
              return "System";
          }
        }
        switch (category) {
          case "all":
            return "全部";
          case "comment":
            return "评论";
          case "follow":
            return "关注";
          case "message":
            return "私信";
          default:
            return "系统";
        }
      },
      clusterCategory: (category: NotificationCategory): string => {
        if (isEn) {
          if (category === "comment") return "Comments";
          if (category === "follow") return "Follows";
          if (category === "message") return "Messages";
          return "System";
        }
        if (category === "comment") return "评论动态";
        if (category === "follow") return "关注动态";
        if (category === "message") return "私信动态";
        return "系统通知";
      },
      clusterUpdates: (count: number) =>
        isEn ? `${count} updates` : `${count} 条合并动态`,
      clusterUnread: (unread: number) =>
        isEn ? ` (${unread} unread)` : `（${unread} 条未读）`,
      collapse: isEn ? "Collapse" : "收起",
      expand: isEn ? "Expand" : "展开",
    },
  } as const;
}
