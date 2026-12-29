import type { Locale } from "../content.ts";
import type { SceneStatus, StoryboardAuditKind } from "./storyboard-engine.ts";

export interface StoryboardCopy {
  readonly sectionTitle: string;
  readonly sectionSubtitle: string;
  readonly parseFromManuscript: string;
  readonly compileToManuscript: string;
  readonly addScene: string;
  readonly exportJson: string;
  readonly sceneTitleLabel: string;
  readonly chapterLabel: string;
  readonly povLabel: string;
  readonly locationLabel: string;
  readonly timeAnchorLabel: string;
  readonly tensionLabel: string;
  readonly statusLabel: string;
  readonly plantedThreadsLabel: string;
  readonly resolvedThreadsLabel: string;
  readonly synopsisLabel: string;
  readonly bodyLabel: string;
  readonly moveUp: string;
  readonly moveDown: string;
  readonly deleteScene: string;
  readonly emptyScenes: string;
  readonly auditTitle: string;
  readonly auditHealthy: string;
  readonly metricsScenes: string;
  readonly metricsWords: string;
  readonly metricsChapters: string;
  readonly metricsOpenThreads: string;
  readonly statuses: Readonly<Record<SceneStatus, string>>;
  readonly auditKinds: Readonly<Record<StoryboardAuditKind, string>>;
}

const ZH_COPY: StoryboardCopy = {
  sectionTitle: "叙事场景建筑师",
  sectionSubtitle: "按场景拆解中长篇结构，追踪视角、情感张力曲线与伏笔埋设/回收，一键回写完整手稿。",
  parseFromManuscript: "从当前手稿拆解场景",
  compileToManuscript: "合成为完整手稿",
  addScene: "新增场景卡片",
  exportJson: "导出结构 JSON",
  sceneTitleLabel: "场景标题",
  chapterLabel: "所属章节",
  povLabel: "叙事视角 (POV)",
  locationLabel: "场景地点",
  timeAnchorLabel: "时间锚点",
  tensionLabel: "情感张力 (1-5)",
  statusLabel: "完成状态",
  plantedThreadsLabel: "埋设伏笔（逗号分隔）",
  resolvedThreadsLabel: "回收伏笔（逗号分隔）",
  synopsisLabel: "场景提要",
  bodyLabel: "场景正文",
  moveUp: "上移",
  moveDown: "下移",
  deleteScene: "删除",
  emptyScenes: "尚未建立场景卡片。可点击「从当前手稿拆解场景」自动切分，或手动新增卡片。",
  auditTitle: "叙事结构审计",
  auditHealthy: "叙事结构均衡：所有伏笔已闭环，张力节奏与视角分布未见异常。",
  metricsScenes: "场景数",
  metricsWords: "总字数",
  metricsChapters: "章节数",
  metricsOpenThreads: "未回收伏笔",
  statuses: {
    outline: "提纲",
    drafting: "初稿",
    revising: "修改中",
    polished: "定稿",
  },
  auditKinds: {
    dangling_thread: "未回收伏笔",
    orphan_resolution: "孤立回收（未见前文埋设）",
    flat_tension: "张力平直区",
    empty_scene: "空洞场景（缺少正文与提要）",
    pov_imbalance: "视角分布失衡",
    chapter_pacing_outlier: "章节体量失衡",
  },
};

const EN_COPY: StoryboardCopy = {
  sectionTitle: "Manuscript Storyboard & Narrative Architect",
  sectionSubtitle: "Decompose novels and essays into scene cards, track POV, tension arcs, and foreshadowing threads, and compile back to clean prose.",
  parseFromManuscript: "Parse from Manuscript",
  compileToManuscript: "Compile to Manuscript",
  addScene: "Add Scene Card",
  exportJson: "Export Structure JSON",
  sceneTitleLabel: "Scene Title",
  chapterLabel: "Chapter",
  povLabel: "Point of View (POV)",
  locationLabel: "Location",
  timeAnchorLabel: "Time Anchor",
  tensionLabel: "Emotional Tension (1-5)",
  statusLabel: "Status",
  plantedThreadsLabel: "Planted Threads (comma-separated)",
  resolvedThreadsLabel: "Resolved Threads (comma-separated)",
  synopsisLabel: "Scene Synopsis",
  bodyLabel: "Scene Body",
  moveUp: "Move Up",
  moveDown: "Move Down",
  deleteScene: "Delete",
  emptyScenes: "No scene cards yet. Parse directly from your current manuscript or add a new card.",
  auditTitle: "Narrative Structure Audit",
  auditHealthy: "Narrative architecture is balanced: foreshadowing threads close cleanly and tension varies naturally.",
  metricsScenes: "Scenes",
  metricsWords: "Word Units",
  metricsChapters: "Chapters",
  metricsOpenThreads: "Open Threads",
  statuses: {
    outline: "Outline",
    drafting: "Drafting",
    revising: "Revising",
    polished: "Polished",
  },
  auditKinds: {
    dangling_thread: "Unresolved Foreshadowing Thread",
    orphan_resolution: "Orphan Resolution (Never Planted)",
    flat_tension: "Flat Tension Plateau",
    empty_scene: "Empty Scene",
    pov_imbalance: "POV Dominance Imbalance",
    chapter_pacing_outlier: "Chapter Pacing Outlier",
  },
};

export function getStoryboardCopy(locale: Locale): StoryboardCopy {
  return locale === "en" ? EN_COPY : ZH_COPY;
}
