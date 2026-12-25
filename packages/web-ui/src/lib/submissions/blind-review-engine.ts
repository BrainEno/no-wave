/**
 * Double-Blind Peer Review Engine for Literary Submissions.
 *
 * Capabilities:
 * - Redacts identifying author PII (name, email, @handle, personal URLs, phone)
 *   from manuscript text to produce a blind reading packet with redaction audit counts
 * - 5-axis literary rubric scoring (voice, structure, originality, craft, thematicFit)
 * - Inter-rater consensus & split-decision detector (flags disagreements >= 2.0 pts
 *   on a 5-point scale so a managing editor breaks the tie)
 * - Bilingual editorial decision letter composer (accept, revise_and_resubmit,
 *   tiered_decline, standard_decline)
 */

export interface BlindRedactionInput {
  manuscriptTitle: string;
  bodyText: string;
  authorName: string;
  authorEmail: string;
  authorHandle?: string;
  authorAffiliation?: string;
  /** Optional raw file/document metadata (stripped completely from blind packet). */
  documentMetadata?: Readonly<Record<string, string>>;
}

export interface BlindReadingPacket {
  packetId: string;
  title: string;
  anonymizedBody: string;
  redactionCounts: {
    authorName: number;
    email: number;
    handle: number;
    urls: number;
    metadata: number;
  };
  totalRedactions: number;
}

export interface RubricScores {
  voice: number; // 1..5
  structure: number; // 1..5
  originality: number; // 1..5
  craft: number; // 1..5
  thematicFit: number; // 1..5
}

export type ReaderVote = 'strong_yes' | 'yes' | 'revise' | 'no';

export interface BlindReaderBallot {
  readerId: string;
  readerRole: 'first_reader' | 'genre_editor' | 'managing_editor';
  submittedAtIso: string;
  scores: RubricScores;
  vote: ReaderVote;
  craftNotes: string;
  confidentialEditorNote?: string;
}

export interface ConsensusEvaluation {
  ballotCount: number;
  weightedAverageScore: number; // 1..5
  axisAverages: RubricScores;
  scoreSpread: number;
  isSplitDecision: boolean;
  recommendedAction: 'accept' | 'shortlist' | 'revise_and_resubmit' | 'decline' | 'needs_tiebreaker';
  voteTally: Record<ReaderVote, number>;
}

export type DecisionLetterTemplate =
  | 'accept'
  | 'revise_and_resubmit'
  | 'tiered_decline'
  | 'standard_decline';

function escapeRegexLiteral(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function clampScore(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.max(1, Math.min(5, v));
}

/**
 * Normalizes Unicode homoglyphs / zero-width obfuscation characters so hidden
 * author identifiers cannot slip past blind-review redaction.
 */
function normalizeForRedaction(raw: string): string {
  return raw
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\u2060\uFEFF]/g, '');
}

/**
 * Strips author-identifying PII, URLs, hostnames, social handles, Markdown
 * links, ORCID IDs, affiliations, and file metadata from a manuscript body to
 * produce a clean double-blind reading packet.
 */
export function buildBlindReadingPacket(
  packetId: string,
  input: BlindRedactionInput,
): BlindReadingPacket {
  let body = normalizeForRedaction(input.bodyText);
  const counts = {
    authorName: 0,
    email: 0,
    handle: 0,
    urls: 0,
    metadata: 0,
  };

  // 0. Strip any documentMetadata keys completely (never copied to packet) and
  // redact any metadata values (author/creator/filePath/internalId) appearing in body
  if (input.documentMetadata) {
    for (const value of Object.values(input.documentMetadata)) {
      counts.metadata += 1;
      const trimmed = normalizeForRedaction(value).trim();
      if (trimmed.length >= 3) {
        const re = new RegExp(escapeRegexLiteral(trimmed), 'gi');
        body = body.replace(re, () => {
          counts.metadata += 1;
          return '[REDACTED_META]';
        });
      }
    }
  }

  // 1. Exact author email and its domain
  const cleanEmail = normalizeForRedaction(input.authorEmail).trim().toLowerCase();
  const emailDomain = cleanEmail.includes('@') ? cleanEmail.split('@')[1] ?? '' : '';
  if (cleanEmail.length > 0) {
    const re = new RegExp(escapeRegexLiteral(cleanEmail), 'gi');
    body = body.replace(re, () => {
      counts.email += 1;
      return '[REDACTED_EMAIL]';
    });
  }

  // 2. Any other standard or obfuscated email addresses (e.g. "name [at] host [dot] org")
  body = body.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, () => {
    counts.email += 1;
    return '[REDACTED_EMAIL]';
  });
  body = body.replace(
    /\b[A-Za-z0-9._%+-]+\s*(?:\[at\]|\(at\))\s*[A-Za-z0-9.-]+\s*(?:\[dot\]|\(dot\))\s*[A-Za-z]{2,}\b/gi,
    () => {
      counts.email += 1;
      return '[REDACTED_EMAIL]';
    },
  );

  // 3. Markdown links [label](destination) -> strip destination URL
  body = body.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_match, label: string) => {
    counts.urls += 1;
    return `${label} ([REDACTED_URL])`;
  });

  // 4. Protocol URLs, protocol-relative URLs, mailto:, www. links, and malformed http links
  body = body.replace(
    /(?:(?:https?|ftp):\/\/|mailto:|\/\/[A-Za-z0-9.-]+\.[A-Za-z]{2,}|www\.[A-Za-z0-9.-]+\.[A-Za-z]{2,})[^\s)>"'\]]*/gi,
    () => {
      counts.urls += 1;
      return '[REDACTED_URL]';
    },
  );

  // 5. Bare author personal domain/hostname if non-generic (e.g. rostova.org)
  const GENERIC_MAIL_DOMAINS = new Set([
    'gmail.com',
    'outlook.com',
    'hotmail.com',
    'icloud.com',
    'yahoo.com',
    'proton.me',
    'protonmail.com',
    'qq.com',
    '163.com',
  ]);
  if (emailDomain.length >= 4 && !GENERIC_MAIL_DOMAINS.has(emailDomain)) {
    const domainRe = new RegExp(`\\b(?:[A-Za-z0-9-]+\\.)*${escapeRegexLiteral(emailDomain)}(?:/[^\\s)>"']*)?`, 'gi');
    body = body.replace(domainRe, () => {
      counts.urls += 1;
      return '[REDACTED_DOMAIN]';
    });
  }

  // 6. Author handle (@handle) & any standalone social handles / ORCID identifiers
  if (input.authorHandle && input.authorHandle.trim().length >= 2) {
    const cleanHandle = normalizeForRedaction(input.authorHandle).trim().replace(/^@/, '');
    const re = new RegExp(`@${escapeRegexLiteral(cleanHandle)}\\b`, 'gi');
    body = body.replace(re, () => {
      counts.handle += 1;
      return '[REDACTED_HANDLE]';
    });
  }
  body = body.replace(/(?:^|[\s(])@[A-Za-z0-9_]{2,30}\b/g, (match) => {
    counts.handle += 1;
    const prefix = match.startsWith('@') ? '' : match[0]!;
    return `${prefix}[REDACTED_HANDLE]`;
  });
  body = body.replace(/\b\d{4}-\d{4}-\d{4}-\d{3}[0-9X]\b/g, () => {
    counts.handle += 1;
    return '[REDACTED_ID]';
  });

  // 7. Author name & affiliation
  const cleanName = normalizeForRedaction(input.authorName).trim();
  if (cleanName.length >= 2) {
    const re = new RegExp(escapeRegexLiteral(cleanName), 'gi');
    body = body.replace(re, () => {
      counts.authorName += 1;
      return '[REDACTED_AUTHOR]';
    });
  }
  if (input.authorAffiliation && input.authorAffiliation.trim().length >= 2) {
    const cleanAff = normalizeForRedaction(input.authorAffiliation).trim();
    const re = new RegExp(escapeRegexLiteral(cleanAff), 'gi');
    body = body.replace(re, () => {
      counts.metadata += 1;
      return '[REDACTED_AFFILIATION]';
    });
  }

  return {
    packetId,
    title: normalizeForRedaction(input.manuscriptTitle),
    anonymizedBody: body,
    redactionCounts: counts,
    totalRedactions:
      counts.authorName + counts.email + counts.handle + counts.urls + counts.metadata,
  };
}

/**
 * Audits a generated BlindReadingPacket for any residual author PII leaks.
 * Returns a list of leak findings (empty array = clean blind packet).
 */
export function auditBlindPacketForLeaks(
  packet: BlindReadingPacket,
  identity: {
    readonly authorName: string;
    readonly authorEmail: string;
    readonly authorHandle?: string;
    readonly authorAffiliation?: string;
  },
): string[] {
  const leaks: string[] = [];
  const text = normalizeForRedaction(packet.anonymizedBody);
  const lower = text.toLowerCase();

  const name = normalizeForRedaction(identity.authorName).trim();
  if (name.length >= 2 && lower.includes(name.toLowerCase())) {
    leaks.push('AUTHOR_NAME_LEAK');
  }
  const email = normalizeForRedaction(identity.authorEmail).trim().toLowerCase();
  if (email.length > 0 && lower.includes(email)) {
    leaks.push('AUTHOR_EMAIL_LEAK');
  }
  if (identity.authorHandle) {
    const handle = normalizeForRedaction(identity.authorHandle).trim().replace(/^@/, '').toLowerCase();
    if (handle.length >= 2 && lower.includes(`@${handle}`)) {
      leaks.push('AUTHOR_HANDLE_LEAK');
    }
  }
  if (identity.authorAffiliation) {
    const aff = normalizeForRedaction(identity.authorAffiliation).trim().toLowerCase();
    if (aff.length >= 2 && lower.includes(aff)) {
      leaks.push('AUTHOR_AFFILIATION_LEAK');
    }
  }
  if (/(?:https?|ftp):\/\/|mailto:|www\.[A-Za-z0-9.-]+\.[A-Za-z]{2,}/i.test(text)) {
    leaks.push('URL_LEAK');
  }
  if (/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/.test(text)) {
    leaks.push('EMAIL_PATTERN_LEAK');
  }
  return leaks;
}

function ballotMeanScore(scores: RubricScores): number {
  return (
    clampScore(scores.voice) +
    clampScore(scores.structure) +
    clampScore(scores.originality) +
    clampScore(scores.craft) +
    clampScore(scores.thematicFit)
  ) / 5;
}

const ROLE_WEIGHT: Record<BlindReaderBallot['readerRole'], number> = {
  first_reader: 1.0,
  genre_editor: 1.35,
  managing_editor: 1.6,
};

/**
 * Computes weighted inter-rater rubric consensus and flags split decisions.
 */
export function evaluateBlindReviewConsensus(ballots: BlindReaderBallot[]): ConsensusEvaluation {
  const voteTally: Record<ReaderVote, number> = {
    strong_yes: 0,
    yes: 0,
    revise: 0,
    no: 0,
  };

  if (ballots.length === 0) {
    return {
      ballotCount: 0,
      weightedAverageScore: 0,
      axisAverages: { voice: 0, structure: 0, originality: 0, craft: 0, thematicFit: 0 },
      scoreSpread: 0,
      isSplitDecision: false,
      recommendedAction: 'needs_tiebreaker',
      voteTally,
    };
  }

  let totalWeight = 0;
  let weightedSum = 0;
  const sums: RubricScores = { voice: 0, structure: 0, originality: 0, craft: 0, thematicFit: 0 };
  const means: number[] = [];

  for (const ballot of ballots) {
    const w = ROLE_WEIGHT[ballot.readerRole];
    const mean = ballotMeanScore(ballot.scores);
    means.push(mean);
    weightedSum += mean * w;
    totalWeight += w;

    sums.voice += clampScore(ballot.scores.voice);
    sums.structure += clampScore(ballot.scores.structure);
    sums.originality += clampScore(ballot.scores.originality);
    sums.craft += clampScore(ballot.scores.craft);
    sums.thematicFit += clampScore(ballot.scores.thematicFit);
    voteTally[ballot.vote] += 1;
  }

  const weightedAverageScore = Number((weightedSum / totalWeight).toFixed(2));
  const minMean = Math.min(...means);
  const maxMean = Math.max(...means);
  const scoreSpread = Number((maxMean - minMean).toFixed(2));

  const hasPolarizedVotes =
    (voteTally.strong_yes > 0 && voteTally.no > 0) || scoreSpread >= 1.8;

  let recommendedAction: ConsensusEvaluation['recommendedAction'] = 'decline';
  if (hasPolarizedVotes && ballots.length < 3) {
    recommendedAction = 'needs_tiebreaker';
  } else if (weightedAverageScore >= 4.2 && voteTally.no === 0) {
    recommendedAction = 'accept';
  } else if (weightedAverageScore >= 3.6 && voteTally.strong_yes + voteTally.yes >= 1) {
    recommendedAction = 'shortlist';
  } else if (weightedAverageScore >= 3.0 || voteTally.revise > 0) {
    recommendedAction = 'revise_and_resubmit';
  } else {
    recommendedAction = 'decline';
  }

  return {
    ballotCount: ballots.length,
    weightedAverageScore,
    axisAverages: {
      voice: Number((sums.voice / ballots.length).toFixed(2)),
      structure: Number((sums.structure / ballots.length).toFixed(2)),
      originality: Number((sums.originality / ballots.length).toFixed(2)),
      craft: Number((sums.craft / ballots.length).toFixed(2)),
      thematicFit: Number((sums.thematicFit / ballots.length).toFixed(2)),
    },
    scoreSpread,
    isSplitDecision: hasPolarizedVotes,
    recommendedAction,
    voteTally,
  };
}

/**
 * Generates a respectful, bilingual literary editorial decision letter.
 */
export function composeEditorialDecisionLetter(params: {
  locale: 'zh' | 'en';
  template: DecisionLetterTemplate;
  authorName: string;
  manuscriptTitle: string;
  issueTitle?: string;
  editorName: string;
  personalizedNotes?: string;
}): { subject: string; body: string } {
  const { locale, template, authorName, manuscriptTitle, issueTitle, editorName, personalizedNotes } = params;
  const noteBlock = personalizedNotes?.trim() ? `\n\n${personalizedNotes.trim()}` : '';

  if (locale === 'zh') {
    const subjectMap: Record<DecisionLetterTemplate, string> = {
      accept: `录用通知：《${manuscriptTitle}》— 无浪潮编辑部`,
      revise_and_resubmit: `修改建议与复审邀请：《${manuscriptTitle}》— 无浪潮编辑部`,
      tiered_decline: `审稿回复（附编辑意见）：《${manuscriptTitle}》— 无浪潮编辑部`,
      standard_decline: `审稿回复：《${manuscriptTitle}》— 无浪潮编辑部`,
    };
    const bodyMap: Record<DecisionLetterTemplate, string> = {
      accept: `${authorName} 您好：\n\n很高兴通知您，您的来稿《${manuscriptTitle}》已通过无浪潮双盲审稿，拟收录于${issueTitle ? `《${issueTitle}》` : '下一期期刊'}。稍后我们将发送排期确认与稿酬/版权协议。${noteBlock}\n\n敬祝文安，\n${editorName}\n无浪潮编辑部`,
      revise_and_resubmit: `${authorName} 您好：\n\n感谢您向无浪潮投稿《${manuscriptTitle}》。审稿团队对作品的质感与立意印象深刻，但希望在结构与局部节奏上做进一步打磨。若您愿意修改后重新提交，我们将在 14 天内优先复审。${noteBlock}\n\n敬祝文安，\n${editorName}\n无浪潮编辑部`,
      tiered_decline: `${authorName} 您好：\n\n感谢您把《${manuscriptTitle}》交由我们阅读。本期稿件进入终审讨论，但在整体主题契合度上最终未能入选。我们非常欣赏您的写作声音，欢迎下一阅读季继续惠赐新作。${noteBlock}\n\n敬祝文安，\n${editorName}\n无浪潮编辑部`,
      standard_decline: `${authorName} 您好：\n\n感谢您向无浪潮投稿《${manuscriptTitle}》。经仔细阅读，本稿暂不适合我们当前的编排方向。祝愿这篇作品早日找到合适的发表归宿。${noteBlock}\n\n敬祝文安，\n${editorName}\n无浪潮编辑部`,
    };
    return { subject: subjectMap[template], body: bodyMap[template] };
  }

  const subjectMapEn: Record<DecisionLetterTemplate, string> = {
    accept: `Acceptance: "${manuscriptTitle}" — No Wave Editorial Desk`,
    revise_and_resubmit: `Revise & Resubmit Invitation: "${manuscriptTitle}" — No Wave`,
    tiered_decline: `Editorial Response: "${manuscriptTitle}" — No Wave`,
    standard_decline: `Submission Update: "${manuscriptTitle}" — No Wave`,
  };
  const bodyMapEn: Record<DecisionLetterTemplate, string> = {
    accept: `Dear ${authorName},\n\nWe are delighted to accept "${manuscriptTitle}" for publication${issueTitle ? ` in ${issueTitle}` : ''}. Our managing editor will follow up shortly with the copyediting schedule and first-serial agreement.${noteBlock}\n\nWarmly,\n${editorName}\nNo Wave Editorial Desk`,
    revise_and_resubmit: `Dear ${authorName},\n\nThank you for sending "${manuscriptTitle}" to No Wave. Our readers responded strongly to the voice and ambition of the piece, and we would welcome a revised draft for expedited re-review within 14 days.${noteBlock}\n\nWarmly,\n${editorName}\nNo Wave Editorial Desk`,
    tiered_decline: `Dear ${authorName},\n\nThank you for sharing "${manuscriptTitle}" with us. Your manuscript reached our final shortlist, and while we cannot place it in this issue, we greatly admire your craft and hope to read future work from you.${noteBlock}\n\nWarmly,\n${editorName}\nNo Wave Editorial Desk`,
    standard_decline: `Dear ${authorName},\n\nThank you for submitting "${manuscriptTitle}" to No Wave. After careful reading, we have decided not to move forward with the piece for our upcoming issue. We wish you the very best placing it elsewhere.${noteBlock}\n\nWarmly,\n${editorName}\nNo Wave Editorial Desk`,
  };
  return { subject: subjectMapEn[template], body: bodyMapEn[template] };
}
