import type { CraftLocale } from "./storage.ts";

export type DiagnosticSeverity = "high" | "medium" | "low";

export type DiagnosticCategory =
  | "lexical_echo"
  | "cadence_monotony"
  | "marathon_sentence"
  | "opener_repeat"
  | "translationese"
  | "de_chain"
  | "filter_word"
  | "weak_adverb"
  | "passive_voice"
  | "cliche"
  | "narration_wall";

export interface ProseDiagnosticsCopy {
  readonly reportTitle: string;
  readonly summaryHeading: string;
  readonly metricsHeading: string;
  readonly findingsHeading: string;
  readonly echoesHeading: string;
  readonly paragraphsHeading: string;
  readonly noFindings: string;
  readonly noEchoes: string;
  readonly craftScoreLabel: string;
  readonly rhythmScoreLabel: string;
  readonly freshnessScoreLabel: string;
  readonly economyScoreLabel: string;
  readonly dialogueScoreLabel: string;
  readonly wordCountLabel: string;
  readonly sentenceCountLabel: string;
  readonly avgSentenceLengthLabel: string;
  readonly dialogueRatioLabel: string;
  readonly lengthVarianceLabel: string;
  readonly severityLabels: Record<DiagnosticSeverity, string>;
  readonly categoryLabels: Record<DiagnosticCategory, string>;
  readonly pacingLabels: Record<"staccato" | "balanced" | "expansive" | "dense", string>;
  readonly ruleMessages: {
    readonly lexicalEcho: (term: string, distance: number) => string;
    readonly lexicalEchoAdvice: string;
    readonly cadenceMonotony: (count: number, minLen: number, maxLen: number) => string;
    readonly cadenceMonotonyAdvice: string;
    readonly marathonSentence: (length: number) => string;
    readonly marathonSentenceAdvice: string;
    readonly openerRepeat: (opener: string, count: number) => string;
    readonly openerRepeatAdvice: string;
    readonly translationese: (phrase: string) => string;
    readonly deChain: (count: number) => string;
    readonly deChainAdvice: string;
    readonly filterWord: (word: string) => string;
    readonly filterWordAdvice: string;
    readonly weakAdverb: (word: string) => string;
    readonly weakAdverbAdvice: string;
    readonly passiveVoice: (phrase: string) => string;
    readonly passiveVoiceAdvice: string;
    readonly cliche: (phrase: string) => string;
    readonly clicheAdvice: string;
    readonly narrationWall: (words: number) => string;
    readonly narrationWallAdvice: string;
  };
}

const ZH_COPY: ProseDiagnosticsCopy = {
  reportTitle: "文体节奏与文学修辞诊断报告",
  summaryHeading: "综合评分",
  metricsHeading: "文稿统计",
  findingsHeading: "修辞与节奏问题清单",
  echoesHeading: "近距词汇回声",
  paragraphsHeading: "段落节奏分布",
  noFindings: "未检测到显著的文体或节奏问题，整体行文干净。",
  noEchoes: "未检测到明显的近距重复实词。",
  craftScoreLabel: "综合文体健康度",
  rhythmScoreLabel: "句式节奏变化",
  freshnessScoreLabel: "词汇新鲜度",
  economyScoreLabel: "行文精炼度",
  dialogueScoreLabel: "对话与叙述平衡",
  wordCountLabel: "总字词数",
  sentenceCountLabel: "总句数",
  avgSentenceLengthLabel: "平均句长",
  dialogueRatioLabel: "对话占比",
  lengthVarianceLabel: "句长离散度 (CV)",
  severityLabels: {
    high: "高优先",
    medium: "中优先",
    low: "轻度提示",
  },
  categoryLabels: {
    lexical_echo: "词汇回声",
    cadence_monotony: "节奏单调",
    marathon_sentence: "超长拖沓句",
    opener_repeat: "句首重复",
    translationese: "翻译腔 / 虚化结构",
    de_chain: "连环“的”字链",
    filter_word: "感官过滤词",
    weak_adverb: "弱副词修饰",
    passive_voice: "被动语态堆叠",
    cliche: "陈词滥调",
    narration_wall: "长段叙述墙",
  },
  pacingLabels: {
    staccato: "急促短句",
    balanced: "均衡流畅",
    expansive: "舒展长句",
    dense: "高密度长段",
  },
  ruleMessages: {
    lexicalEcho: (term, distance) =>
      `“${term}”在相距仅 ${distance} 字词内重复出现，形成非刻意回声。`,
    lexicalEchoAdvice: "若非刻意复沓修辞，建议替换为具象动词或删去其中一处。",
    cadenceMonotony: (count, minLen, maxLen) =>
      `连续 ${count} 个句子长度集中在 ${minLen}–${maxLen} 字词区间，节奏趋于平缓单调。`,
    cadenceMonotonyAdvice: "可打断其中一句为短促停顿句，或合并相邻两句以拉开呼吸感。",
    marathonSentence: (length) => `单句长达 ${length} 字词，阅读呼吸负担较重。`,
    marathonSentenceAdvice: "检查是否堆叠了过多从句与修饰语，尝试在动作转折点切分。",
    openerRepeat: (opener, count) =>
      `连续 ${count} 句均以“${opener}”起首，易造成机械排比感。`,
    openerRepeatAdvice: "可调整主语位置、改用动作或意象切入，打破同构起首。",
    translationese: (phrase) => `检测到偏翻译腔或公文虚化表达“${phrase}”。`,
    deChain: (count) => `单句内连续出现 ${count} 次“的”字定语链，质感偏臃肿。`,
    deChainAdvice: "将部分定语拆为独立短句或改写为动词短语，提升汉语骨力。",
    filterWord: (word) => `使用感官过滤词“${word}”，在读者与场景间增加了一层隔膜。`,
    filterWordAdvice: "尝试直接呈现被看见、听见或触碰的具象细节，而非声明“他看到”。",
    weakAdverb: (word) => `副词“${word}”可能正在替代更精准的强动词。`,
    weakAdverbAdvice: "考虑用自带力度与态度的动词替换“动词 + 副词”组合。",
    passiveVoice: (phrase) => `被动语态“${phrase}”削弱了动作主体感。`,
    passiveVoiceAdvice: "若非刻意制造疏离或宿命感，建议还原施事主语为主动句。",
    cliche: (phrase) => `检测到常见套语“${phrase}”，可能稀释独创画面感。`,
    clicheAdvice: "改用属于该人物与当下处境的陌生化细节替代熟语。",
    narrationWall: (words) => `连续无对话叙述段达 ${words} 字词，页面视觉呼吸偏紧。`,
    narrationWallAdvice: "可在情绪或视角转折处分段，或穿插动作节拍/对话切分节奏。",
  },
};

const EN_COPY: ProseDiagnosticsCopy = {
  reportTitle: "Prose Rhythm & Literary Craft Diagnostics",
  summaryHeading: "Craft Scores",
  metricsHeading: "Manuscript Metrics",
  findingsHeading: "Stylistic & Rhythm Findings",
  echoesHeading: "Proximity Lexical Echoes",
  paragraphsHeading: "Paragraph Pacing Profile",
  noFindings: "No notable prose or cadence issues detected.",
  noEchoes: "No distracting proximity lexical echoes detected.",
  craftScoreLabel: "Overall Craft Health",
  rhythmScoreLabel: "Sentence Rhythm Variety",
  freshnessScoreLabel: "Lexical Freshness",
  economyScoreLabel: "Prose Economy",
  dialogueScoreLabel: "Dialogue / Narration Balance",
  wordCountLabel: "Total Words",
  sentenceCountLabel: "Total Sentences",
  avgSentenceLengthLabel: "Average Sentence Length",
  dialogueRatioLabel: "Dialogue Share",
  lengthVarianceLabel: "Sentence Length CV",
  severityLabels: {
    high: "High",
    medium: "Medium",
    low: "Low",
  },
  categoryLabels: {
    lexical_echo: "Lexical Echo",
    cadence_monotony: "Cadence Monotony",
    marathon_sentence: "Marathon Sentence",
    opener_repeat: "Repeated Opener",
    translationese: "Translationese / Padding",
    de_chain: "Modifier Chain",
    filter_word: "Filter Word",
    weak_adverb: "Weak Adverb",
    passive_voice: "Passive Voice",
    cliche: "Cliché",
    narration_wall: "Dense Narration Wall",
  },
  pacingLabels: {
    staccato: "Staccato",
    balanced: "Balanced",
    expansive: "Expansive",
    dense: "Dense Wall",
  },
  ruleMessages: {
    lexicalEcho: (term, distance) =>
      `"${term}" repeats within ${distance} words, creating an unintended echo.`,
    lexicalEchoAdvice: "Unless intentional repetition, replace one instance with a sharper verb or cut it.",
    cadenceMonotony: (count, minLen, maxLen) =>
      `${count} consecutive sentences cluster between ${minLen} and ${maxLen} words, flattening rhythm.`,
    cadenceMonotonyAdvice: "Break one sentence into a crisp beat or combine two to vary cadence.",
    marathonSentence: (length) => `Single sentence spans ${length} words, straining breath and clarity.`,
    marathonSentenceAdvice: "Audit stacked clauses and split at a natural dramatic turn.",
    openerRepeat: (opener, count) =>
      `${count} consecutive sentences start with "${opener}", creating mechanical cadence.`,
    openerRepeatAdvice: "Vary syntax by leading with an action, image, or subordinate clause.",
    translationese: (phrase) => `Detected padded or translationese construction "${phrase}".`,
    deChain: (count) => `${count} stacked "的" modifiers in one sentence weigh down the syntax.`,
    deChainAdvice: "Convert stacked modifiers into active verbs or shorter coordinate clauses.",
    filterWord: (word) => `Filter word "${word}" distances the reader from immediate sensory experience.`,
    filterWordAdvice: "Render the sensory detail directly instead of announcing the perception.",
    weakAdverb: (word) => `Adverb "${word}" may be propping up a generic verb.`,
    weakAdverbAdvice: "Swap the verb + adverb pair for a single precise, resonant verb.",
    passiveVoice: (phrase) => `Passive construction "${phrase}" softens agency and momentum.`,
    passiveVoiceAdvice: "Prefer an active subject unless detachment or inevitability is intended.",
    cliche: (phrase) => `Familiar cliché "${phrase}" dulls original imagery.`,
    clicheAdvice: "Replace with a concrete detail anchored in this character's specific world.",
    narrationWall: (words) => `Unbroken narration paragraph runs ${words} words without visual breath.`,
    narrationWallAdvice: "Split on a beat shift or weave in dialogue/action to open white space.",
  },
};

export function getProseDiagnosticsCopy(locale: CraftLocale): ProseDiagnosticsCopy {
  return locale === "en" ? EN_COPY : ZH_COPY;
}

export interface TranslationesePattern {
  readonly pattern: RegExp;
  readonly suggestionZh: string;
  readonly suggestionEn: string;
  readonly severity: DiagnosticSeverity;
}

export const CJK_TRANSLATIONESE_PATTERNS: readonly TranslationesePattern[] = [
  {
    pattern: /进行了(?:一次|一番)?/g,
    suggestionZh: "直接用核心动词替代“进行了+名词化动词”（如将“进行了讨论”改为“讨论了”）。",
    suggestionEn: "Replace nominalized '进行了 + noun' with a direct verb.",
    severity: "medium",
  },
  {
    pattern: /做出了(?:一个|一种)?/g,
    suggestionZh: "去掉“做出了”，直接使用实义动词（如“决定”“回应”）。",
    suggestionEn: "Drop '做出了' and use the direct action verb.",
    severity: "medium",
  },
  {
    pattern: /在[^，。！？\n]{1,12}的背景下/g,
    suggestionZh: "偏公文/论文过渡语，文学叙述中可直接用具体环境画面带出背景。",
    suggestionEn: "Show the setting concretely instead of 'under the background of'.",
    severity: "medium",
  },
  {
    pattern: /有着一种/g,
    suggestionZh: "“有着一种”偏欧化虚浮，可简化为“带着”“透出”或直接描写质感。",
    suggestionEn: "Tighten '有着一种' into a direct sensory verb.",
    severity: "low",
  },
  {
    pattern: /不得不说/g,
    suggestionZh: "元叙述口头禅，通常可直接删去，让后面的判断自己站立。",
    suggestionEn: "Cut meta-commentary '不得不说' and let the statement stand alone.",
    severity: "low",
  },
  {
    pattern: /显而易见/g,
    suggestionZh: "避免替读者下结论，用细节让它“显而易见”。",
    suggestionEn: "Avoid telling the reader it is obvious; show the evidence.",
    severity: "low",
  },
  {
    pattern: /突然之间/g,
    suggestionZh: "“突然之间”常预告惊奇却削弱冲击，直接写出发生的动作更有力。",
    suggestionEn: "Cut 'suddenly'—let the abrupt action land directly.",
    severity: "low",
  },
  {
    pattern: /不由得|情不自禁地/g,
    suggestionZh: "生理反应或情绪动作本身已含不由自主，可直接写动作细节。",
    suggestionEn: "Let the involuntary physical gesture speak without the qualifier.",
    severity: "low",
  },
  {
    pattern: /当[^，。！？\n]{2,18}的时候/g,
    suggestionZh: "高频“当……的时候”易显翻译腔，可精简为“……时”或直接并列分句。",
    suggestionEn: "Trim repeated '当…的时候' into tighter temporal phrasing.",
    severity: "low",
  },
];

export const EN_FILTER_WORDS = new Set([
  "saw",
  "see",
  "seeing",
  "heard",
  "hear",
  "hearing",
  "felt",
  "feel",
  "feeling",
  "noticed",
  "notice",
  "realized",
  "realize",
  "wondered",
  "wonder",
  "seemed",
  "seem",
  "appeared",
  "watched",
  "knew",
]);

export const EN_ADVERB_WHITELIST = new Set([
  "only",
  "early",
  "daily",
  "weekly",
  "monthly",
  "yearly",
  "family",
  "reply",
  "apply",
  "supply",
  "belly",
  "jelly",
  "rally",
  "alley",
  "lily",
  "holy",
  "ugly",
  "lonely",
  "lovely",
  "friendly",
  "likely",
  "elderly",
  "chilly",
  "silly",
  "ghostly",
  "costly",
  "deadly",
  "lively",
  "orderly",
  "timely",
  "fly",
  "sly",
  "ply",
  "rely",
  "july",
  "italy",
  "emily",
  "billy",
  "molly",
  "holly",
  "sally",
  "kelly",
]);

export const EN_CLICHES: readonly string[] = [
  "at the end of the day",
  "in the nick of time",
  "dead of night",
  "piercing blue eyes",
  "let out a breath she didn't know she was holding",
  "let out a breath he didn't know he was holding",
  "a shiver down his spine",
  "a shiver down her spine",
  "heart skipped a beat",
  "silence was deafening",
  "time stood still",
  "cold as ice",
  "white as a sheet",
  "dark and stormy night",
];

export const EN_STOP_WORDS = new Set([
  "the", "and", "that", "have", "for", "not", "with", "you", "this", "but",
  "his", "from", "they", "were", "been", "their", "would", "there", "what",
  "about", "which", "when", "make", "like", "time", "just", "know", "take",
  "into", "your", "some", "could", "them", "other", "than", "then", "look",
  "only", "come", "over", "think", "also", "back", "after", "work", "first",
  "well", "even", "want", "because", "these", "give", "most", "she", "her",
  "him", "was", "are", "had", "has", "did", "does", "were", "will", "can",
  "said", "says", "asked", "told", "very", "much", "more", "down", "here",
  "where", "while", "still", "through", "before", "under", "again", "still",
]);

export const CJK_STOP_WORDS = new Set([
  "我们", "你们", "他们", "她们", "它们", "自己", "什么", "怎么", "为什么",
  "因为", "所以", "但是", "然而", "而且", "并且", "或者", "如果", "虽然",
  "已经", "正在", "没有", "不是", "可以", "应该", "需要", "开始", "时候",
  "地方", "东西", "事情", "问题", "这样", "那样", "这里", "那里", "这些",
  "那些", "一个", "一种", "一些", "一切", "所有", "这个", "那个", "只是",
  "还是", "就是", "都是", "也是", "似乎", "好像", "一样", "一直", "一起",
  "一下", "一点", "起来", "下去", "出来", "进来", "过来", "过去", "知道",
  "觉得", "看着", "说道", "问道", "回答", "声音", "眼睛", "心里",
]);
